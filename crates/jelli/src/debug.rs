// Only structural metadata goes into this process-local ring. Do not capture
// message bodies, tool arguments, file names, error strings or model output.
use super::*;
use std::{collections::VecDeque, time::Instant};

const LIMIT: usize = 500;
const LEASE: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Trace {
    last_read: Option<Instant>,
    next: u64,
    events: VecDeque<Value>,
}

impl Trace {
    pub fn enabled(&mut self) -> bool {
        if self.last_read.is_some_and(|t| t.elapsed() >= LEASE) {
            self.events.clear();
            self.last_read = None;
        }
        self.last_read.is_some()
    }

    pub fn pending(&mut self) -> Self {
        self.enabled();
        Self {
            last_read: self.last_read,
            next: self.next,
            events: VecDeque::new(),
        }
    }

    // The caller holds the database lock from pending() through commit().
    // Publish only once the workspace transaction has committed.
    pub fn commit(&mut self, mut pending: Trace) {
        if !self.enabled() {
            return;
        }
        self.next = pending.next;
        let excess = (self.events.len() + pending.events.len()).saturating_sub(LIMIT);
        self.events.drain(..excess);
        self.events.append(&mut pending.events);
    }

    pub fn command(&mut self, action: &str) -> Result<Value, String> {
        let active = self.enabled();
        match action {
            "read" if !active => (),
            "read" | "enable" => self.last_read = Some(Instant::now()),
            "disable" => {
                self.last_read = None;
                self.events.clear();
            }
            "clear" => self.events.clear(),
            _ => return Err("未知调试操作".into()),
        }
        Ok(json!({"enabled": self.last_read.is_some(),"events":self.events}))
    }

    pub fn push(
        &mut self,
        kind: &str,
        from: &str,
        to: &str,
        task: &str,
        status: &str,
        detail: &str,
    ) {
        if !self.enabled() {
            return;
        }
        self.next += 1;
        if self.events.len() == LIMIT {
            self.events.pop_front();
        }
        self.events.push_back(json!({
            "id":self.next, "at":format!("{:.3}", jiff::Timestamp::now()),
            "kind":kind, "from":from,"to":to,"taskId":task,"status":status,"detail":detail
        }));
    }

    pub fn message(&mut self, agent: &str, m: &Message, new: bool) {
        let (from, to, label) = match m.role.as_str() {
            "user" => ("", agent, "用户输入"),
            "assistant" => (agent, "", "助手回复"),
            // A source-side link is created already sent. It is a UI marker,
            // not a second delivery going in the opposite direction.
            "agent" if new && m.status == "sent" => return,
            "agent" => (m.related_agent_id.as_str(), agent, "助手消息"),
            _ => ("", agent, "系统消息"),
        };
        self.push("message", from, to, &m.related_task_id, &m.status, label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn abandoned_trace_expires_even_during_writes() {
        let mut trace = Trace::default();
        for action in ["read", "enable"] {
            trace.command("enable").unwrap();
            trace.push("tool", "A", "", "", "started", "task_start");
            trace.last_read = Some(Instant::now() - LEASE);
            if action == "enable" {
                trace.push("tool", "B", "", "", "started", "task_start");
                assert!(trace.events.is_empty());
            }
            let view = trace.command(action).unwrap();
            assert_eq!(view["enabled"], action == "enable");
            assert_eq!(view["events"], json!([]));
        }
    }

    #[test]
    fn opt_in_bounded_and_erased() {
        let mut trace = Trace::default();
        let mut m = Message {
            role: "agent".into(),
            related_agent_id: "A".into(),
            related_task_id: "T".into(),
            text: "SECRET".into(),
            status: "sent".into(),
            ..Default::default()
        };
        trace.message("B", &m, false);
        trace.command("enable").unwrap();
        trace.message("A", &m, true);
        assert!(trace.events.is_empty());
        m.status = "queued".into();
        for _ in 0..=LIMIT {
            let mut pending = trace.pending();
            pending.message("B", &m, true);
            trace.commit(pending);
        }
        assert_eq!(trace.events.len(), LIMIT);
        let first = &trace.events[0];
        assert_eq!(first["id"], 2);
        assert_eq!(first["from"], "A");
        assert_eq!(first["to"], "B");
        assert_eq!(first["taskId"], "T");
        assert!(
            !trace
                .command("read")
                .unwrap()
                .to_string()
                .contains("SECRET")
        );
        trace.command("clear").unwrap();
        assert!(trace.events.is_empty());
        trace.message("B", &m, false);
        assert_eq!(trace.events[0]["id"], LIMIT + 2);
        assert_eq!(
            trace.command("disable").unwrap(),
            json!({"enabled":false,"events":[]})
        );
        assert!(trace.command("unknown").is_err());
    }
}
