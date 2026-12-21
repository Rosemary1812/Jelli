use super::*;

fn setup() -> (tempfile::TempDir, Workspace, String, String) {
    let dir = tempfile::tempdir().unwrap();
    let mut w = Workspace::new(dir.path());
    w.set_channel_enabled(true).unwrap();
    let first = w.main.clone();
    let m = w.member_mut(&first).unwrap();
    m.settings.kernel = "pi".into();
    m.settings.name = "Mira".into();
    let mut second = Member::new(m.settings.clone());
    second.settings.name = "Kai".into();
    let other = second.id.clone();
    w.insert_agent(second).unwrap();
    (dir, w, first, other)
}
fn post(w: &mut Workspace, agent: &str, title: &str) -> String {
    let p = w
        .task_ask(agent, &json!({"question":title,"channel":true}))
        .unwrap();
    w.sequence += 1;
    text(&p, "approval_id")
}
fn begin(w: &mut Workspace, aid: &str) -> Input {
    let q = w
        .member_mut(aid)
        .unwrap()
        .queue
        .iter_mut()
        .find(|q| q.status == "queued")
        .unwrap();
    q.status = "sending".into();
    q.clone()
}
fn speak(w: &mut Workspace, path: &Path) -> Input {
    w.channel_send(path, &json!({"text":"用户的原话","visible_seq":w.sequence}))
        .unwrap();
    w.sequence += 1;
    begin(w, COORDINATOR)
}
#[test]
fn targeted_decisions_share_single_chat_status_and_survive_restart() {
    let (dir, mut w, a, b) = setup();
    let q1 = post(&mut w, &a, "封面");
    let q2 = post(&mut w, &b, "演示");
    let q3 = post(&mut w, &a, "开场");
    let input = speak(&mut w, dir.path());
    let plan = json!({"actions":[{"kind":"answer","question_id":q1,"text":"采用方案甲"},{"kind":"answer","question_id":q2,"text":"先试播"}]});
    w.channel_commit(dir.path(), &plan).unwrap();
    assert!(w.channel_commit(dir.path(), &plan).is_err());
    assert_eq!(w.members[&a].queue.len(), 1);
    assert!(!w.members[&a].queue[0].text.contains("先试播"));
    assert!(w.members[&b].queue[0].text.contains("先试播"));
    w.finish(
        COORDINATOR,
        &input,
        "不会出现在频道的工具总结",
        "review",
        "",
    );
    let mut restored: Workspace =
        serde_json::from_str(&serde_json::to_string(&w).unwrap()).unwrap();
    restored.recover();
    assert_eq!(restored.channel_pending(), 1);
    assert_eq!(restored.view(&a).unwrap().agents.len(), 2);
    let feed = restored.channel_read().unwrap();
    assert_eq!(feed["messages"].as_array().unwrap().len(), 4);
    assert_eq!(
        feed["messages"][3]["deliveries"].as_array().unwrap().len(),
        2
    );
    restored
        .answer_approval(&a, &json!({"id":q3,"answer":"从故事开始"}), true)
        .unwrap();
    assert_eq!(restored.channel_pending(), 0);
    assert_eq!(
        restored.channel_read().unwrap()["messages"][2]["answer"],
        "从故事开始"
    );
}

#[test]
fn cannot_answer_sensitive_private_late_or_already_handled_questions() {
    let (dir, mut w, a, b) = setup();
    let q = post(&mut w, &a, "公开");
    let sensitive = w
        .task_ask(
            &a,
            &json!({"question":"敏感","channel":true,"sensitive":true}),
        )
        .unwrap();
    assert_eq!(sensitive["channel"], false);
    let private = w.task_ask(&b, &json!({"question":"内部"})).unwrap();
    speak(&mut w, dir.path());
    let late = post(&mut w, &b, "后来");
    let context = w.channel_context(dir.path()).unwrap();
    assert_eq!(context["pending"].as_array().unwrap().len(), 1);
    assert!(!context.to_string().contains("敏感"));
    assert!(!context.to_string().contains("内部"));
    w.answer_approval(&a, &json!({"id":q,"answer":"先处理了"}), true)
        .unwrap();
    for qid in [
        text(&sensitive, "approval_id"),
        text(&private, "approval_id"),
        late,
        q,
    ] {
        assert!(
            w.channel_commit(
                dir.path(),
                &json!({"actions":[{"kind":"answer","question_id":qid,"text":"不应接受"}]})
            )
            .is_err()
        );
    }
    assert_eq!(w.members[&a].queue.len(), 1);
    assert!(w.members[&b].queue.is_empty());
}

#[test]
fn ask_is_public_but_consultations_rejoin_privately_once() {
    let (dir, mut w, a, b) = setup();
    let q = post(&mut w, &a, "选什么？");
    let input = speak(&mut w, dir.path());
    w.channel_commit(
        dir.path(),
        &json!({"actions":[{"kind":"ask","question_id":q,"text":"依据？"}]}),
    )
    .unwrap();
    w.finish(COORDINATOR, &input, "", "review", "");
    let work = begin(&mut w, &a);
    w.finish(&a, &work, "比较结果", "review", "");
    assert_eq!(w.channel_read().unwrap()["messages"][2]["text"], "比较结果");
    assert_eq!(w.channel_pending(), 1);
    w.sequence += 1;
    let input = speak(&mut w, dir.path());
    w.channel_commit(dir.path(),&json!({"actions":[{"kind":"consult","target_id":a,"text":"现状？"},{"kind":"consult","target_id":b,"text":"依据？"}]})).unwrap();
    w.finish(COORDINATOR, &input, "", "review", "");
    let first = begin(&mut w, &b);
    w.finish(&b, &first, "内部资料B", "review", "");
    assert!(w.members[COORDINATOR].queue.is_empty());
    let second = begin(&mut w, &a);
    w.finish(&a, &second, "内部资料A", "review", "");
    assert_eq!(w.members[COORDINATOR].queue.len(), 1);
    begin(&mut w, COORDINATOR);
    assert_eq!(
        w.channel_context(dir.path()).unwrap()["consultations"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert!(!w.channel_read().unwrap().to_string().contains("内部资料"));
}

#[test]
fn revision_or_target_change_rejects_stale_instructions() {
    let (dir, mut w, a, b) = setup();
    let task = w
        .assign(
            &a,
            &json!({"target_id":b,"goal":"测试","title":"样本"}),
            false,
            true,
            dir.path(),
        )
        .unwrap();
    let tid = text(&task, "id");
    speak(&mut w, dir.path());
    let plan = json!({"actions":[{"kind":"message","task_id":tid,"target_id":a,"text":"调整"}]});
    assert!(w.channel_commit(dir.path(), &plan).is_err());
    w.tasks[0].revision += 1;
    assert!(
        w.channel_commit(
            dir.path(),
            &json!({"actions":[{"kind":"message","task_id":tid,"text":"调整"}]})
        )
        .is_err()
    );
    assert_eq!(w.members[&tid].queue.len(), 1);
}

#[test]
fn old_turn_cannot_replace_revised_task_and_superseded_consultation_releases_wait() {
    let (dir, mut w, a, b) = setup();
    let task = w
        .assign(
            &a,
            &json!({"target_id":b,"goal":"原计划","title":"样本"}),
            false,
            true,
            dir.path(),
        )
        .unwrap();
    let tid = text(&task, "id");
    let first = begin(&mut w, &tid);
    w.finish(&tid, &first, "完成初稿", "review", "");
    w.tasks[0].status = "waiting".into();
    let turn = speak(&mut w, dir.path());
    w.channel_commit(
        dir.path(),
        &json!({"actions":[
            {"kind":"message","task_id":tid,"text":"继续修改"},
            {"kind":"consult","task_id":tid,"text":"还需要什么材料？"}
        ]}),
    )
    .unwrap();
    w.finish(COORDINATOR, &turn, "", "review", "");
    let old = begin(&mut w, &tid);
    w.assign(
        &a,
        &json!({"id":tid,"goal":"改成完全不同的方案"}),
        true,
        true,
        dir.path(),
    )
    .unwrap();
    w.reconcile_consultations();
    w.finish(&tid, &old, "旧的结果", "review", "");
    assert_eq!(w.tasks[0].status, "queued");
    assert!(w.tasks[0].result.is_empty());
    assert!(!w.channel.turns.keys().any(|k| k.starts_with("wait:")));
}

#[test]
fn pending_decisions_outlive_recent_history_and_target_only_selected_workers() {
    let (dir, mut w, a, _) = setup();
    let settings = w.members[&a].settings.clone();
    let mut workers = Vec::new();
    let mut actions = Vec::new();
    for i in 0..100 {
        let mut worker = Member::new(settings.clone());
        worker.settings.name = format!("成员{i}");
        workers.push(worker.id.clone());
        w.insert_agent(worker).unwrap();
        let qid = post(&mut w, &workers[i], &format!("问题{i}"));
        if i % 2 == 0 {
            actions.push(json!({"kind":"answer","question_id":qid,"text":format!("选择{i}")}));
        }
    }
    speak(&mut w, dir.path());
    let context = w.channel_context(dir.path()).unwrap();
    assert_eq!(context["pending"].as_array().unwrap().len(), 100);
    assert_eq!(context["recent"].as_array().unwrap().len(), 32);
    w.channel_commit(dir.path(), &json!({"actions":actions})).unwrap();
    assert_eq!(w.channel_pending(), 50);
    for (i, agent) in workers.iter().enumerate() {
        let queue = &w.members[agent].queue;
        if i % 2 == 0 {
            assert_eq!(queue.len(), 1);
            assert!(queue[0].text.contains(&format!("选择{i}")));
        } else {
            assert!(queue.is_empty());
        }
    }
}

#[test]
fn legacy_channel_history_is_preserved_but_requires_opt_in() {
    let (dir, mut w, a, _) = setup();
    let question = post(&mut w, &a, "旧请示");
    w.channel_send(dir.path(), &json!({"text":"旧消息"})).unwrap();
    let mut legacy = json!(w);
    legacy.as_object_mut().unwrap().remove("channel_enabled");
    let mut restored: Workspace = serde_json::from_value(legacy).unwrap();
    restored.recover();
    assert!(!restored.channel_enabled);
    assert!(restored.channel_read().is_err());
    assert!(restored.channel_send(dir.path(), &json!({"text":"新消息"})).is_err());
    restored.set_channel_enabled(true).unwrap();
    let feed = restored.channel_read().unwrap();
    assert_eq!(feed["messages"][0]["question_id"], question);
    assert_eq!(feed["busy"], true);
    assert!(restored.set_channel_enabled(false).is_err());
}
