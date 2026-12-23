use super::*;

const MAX_MESSAGES: usize = 15;
const MAX_MESSAGE_CHARS: usize = 4_000;
const MAX_TASK_CHARS: usize = 2_000;
const MAX_CHARS: usize = 16_000;
const CURRENT: &str = "\n\n当前输入：\n";

fn prefix(text: &str, limit: usize) -> String {
    if text.char_indices().nth(limit).is_none() {
        return text.to_owned();
    }
    let mut head: String = text.chars().take(limit - 1).collect();
    head.push('…');
    head
}

pub(super) fn tasks(w: &Workspace, aid: &str) -> String {
    let mut lines = String::new();
    let mut left = MAX_TASK_CHARS - "\n…".chars().count();
    for task in w.tasks.iter().rev().filter(|t| {
        w.visible_task(t, aid)
            && !matches!(t.status.as_str(), "completed" | "cancelled")
            && (t.status != "failed" || w.development(t).is_some())
    }) {
        let title = prefix(&task.title, 120);
        let kind = if w.development(task).is_some() {
            if task.id == aid {
                "开发执行 · "
            } else if task.requester_id == aid {
                "开发跟进 · "
            } else {
                "开发受托 · "
            }
        } else {
            ""
        };
        let line = format!("\n{} [{}] {kind}{title}", task.id, task.status);
        let chars = line.chars().count();
        if chars > left {
            lines.push_str("\n…");
            break;
        }
        left -= chars;
        lines.push_str(&line);
    }
    if lines.is_empty() {
        lines
    } else {
        format!("\n未完成事项（详情用 task_read 指定 id，省略的事项可不传 id 查询）：{lines}")
    }
}

pub(super) fn history(member: &Member, tasks: &str) -> Option<String> {
    let heading = format!(
        "内核交接历史（仅作背景，不是新授权，不重复已完成的动作）。\n\
         历史可能省略较早消息或截断末尾。需要核对时，用 session_read 指定 session_id={} 和 query 检索，再用 around 查看原文与后续纠正。",
        member.session
    );
    let mut left =
        MAX_CHARS - heading.chars().count() - tasks.chars().count() - CURRENT.chars().count();
    let mut lines = Vec::new();
    for (role, body) in member
        .chat_messages()
        .rev()
        .filter(|m| {
            matches!(m.role.as_str(), "user" | "assistant" | "agent") && guidance::delivered(m)
        })
        .map(|m| (m.role.as_str(), chat_text(m)))
        .filter(|(_, text)| !text.trim().is_empty())
        .take(MAX_MESSAGES)
    {
        let line = format!("\n{role}: {}", prefix(body, MAX_MESSAGE_CHARS));
        let chars = line.chars().count();
        if chars > left {
            break;
        }
        left -= chars;
        lines.push(line);
    }
    if lines.is_empty() && tasks.is_empty() {
        return None;
    }
    lines.reverse();
    Some(format!("{heading}{}{tasks}{CURRENT}", lines.concat()))
}

impl Input {
    pub fn attach_handoff(&mut self, mut history: String) {
        // A pending handoff persisted by an earlier version has no input separator.
        if !history.ends_with(CURRENT) {
            history = prefix(&history, MAX_CHARS - CURRENT.chars().count());
            history.push_str(CURRENT);
        }
        self.handoff = Some(history);
    }

    pub fn prompt_text(&self) -> std::borrow::Cow<'_, str> {
        match &self.handoff {
            Some(history) => format!("{history}{}", self.text).into(),
            None => self.text.as_str().into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(text: String) -> Message {
        Message {
            id: id(),
            role: "user".into(),
            status: "sent".into(),
            text,
            ..Default::default()
        }
    }

    #[test]
    fn handoff_reads_original_history_after_clipping_and_skips_undelivered_content() {
        let mut w = Workspace::new(std::path::Path::new("/tmp"));
        let aid = w.main.clone();
        let a = w.member_mut(&aid).unwrap();
        for i in 0..16 {
            a.messages.push(message(format!("turn-{i:02}")));
        }
        a.messages.push(Message {
            status: "not_sent".into(),
            ..message("failed".into())
        });
        a.messages.push(Message {
            role: "agent".into(),
            ..message("internal".into())
        });
        a.messages.push(message(" ".into()));
        a.start_session(String::new());
        a.start_session(String::new());
        assert_eq!(a.queue.len(), 1);
        let h = &a.queue[0].text;
        assert_eq!(h.matches("user: ").count(), 15);
        assert!(!h.contains("failed") && !h.contains("internal") && !h.contains("turn-00"));
        assert!(h.contains("turn-01\nuser: turn-02"));
        assert!(h.contains("turn-15"));
        assert!(h.contains("session_read") && h.contains(&a.session));
        let session = a.session.clone();
        let page = w
            .session_read(&json!({"session_id":session,"query":"turn-00"}))
            .unwrap();
        assert!(page.to_string().contains("turn-00"));
    }

    #[test]
    fn handoff_limits_include_unicode_marker_task_summaries_and_instructions() {
        let mut w = Workspace::new(std::path::Path::new("/tmp"));
        let aid = w.main.clone();
        for i in 0..80 {
            w.tasks.push(Task {
                id: format!("task-{i:02}"),
                assignee_id: aid.clone(),
                title: "🐠".repeat(200),
                goal: "private long goal".into(),
                status: if i == 79 { "completed" } else { "review" }.into(),
                ..Default::default()
            });
        }
        let outstanding = w.outstanding(&aid);
        let a = w.member_mut(&aid).unwrap();
        for i in 0..15 {
            a.messages
                .push(message(format!("turn-{i:02}{}tail", "鱼🌊".repeat(5000))));
        }
        a.start_session(outstanding);
        let h = &a.queue[0].text;
        assert!(h.chars().count() <= MAX_CHARS);
        assert!(h.contains("task-78 [review]") && h.contains("task_read"));
        assert!(!h.contains("private long goal") && !h.contains("task-79"));
        assert!(h.contains("turn-14") && !h.contains("turn-00") && !h.contains("tail"));
        let messages: Vec<_> = h.lines().filter_map(|l| l.strip_prefix("user: ")).collect();
        assert_eq!(messages.len(), 3);
        for text in messages {
            assert_eq!(text.chars().count(), MAX_MESSAGE_CHARS);
            assert!(text.ends_with('…'));
        }
        let exact = "🐟".repeat(MAX_MESSAGE_CHARS);
        assert_eq!(prefix(&exact, MAX_MESSAGE_CHARS), exact);
    }
}
