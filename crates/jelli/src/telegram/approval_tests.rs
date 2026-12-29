use super::*;

fn request(key: &str, options: &[&str]) -> Approval {
    Approval {
        id:key.into(),
        method:"confirm".into(),
        detail:"item/commandExecution/requestApproval\n{\"command\":\"cat water.csv\",\"reason\":\"核对平均水温\",\"cwd\":\"/tmp/example\"}".into(),
        options: options.iter().map(|s| (*s).into()).collect(),
        status:"pending".into(),
        ..Default::default()
    }
}

fn click(uid: i64, key: &str) -> Value {
    let mut update = callback(uid, 0, key);
    let msg = &mut update["callback_query"]["message"];
    msg["from"] = json!({"id":95,"is_bot":true});
    msg["message_id"] = json!(501);
    update
}

fn install(app: &App, aid: &str, queue: Vec<Approval>) -> mpsc::Receiver<runtime::Control> {
    let (tx, rx) = mpsc::channel();
    app.controls.lock().unwrap().insert(aid.into(), tx);
    app.edit(|w| {
        let member = w.member_mut(aid)?;
        member.status = "running".into();
        member.approvals.extend(queue);
        Ok(())
    })
    .unwrap();
    rx
}

fn expand(app: &App, bot: &Fake, uid: i64) -> Vec<(String, Value)> {
    let notices = flush(app, bot);
    assert!(!format!("{notices:?}").contains("water.csv"));
    let key = stop_button(&notices, "查看详情");
    assert!(key.len() <= 64);
    assert!(
        notices
            .iter()
            .any(|(method, x)| method == "sendMessage" && x["protect_content"] == true)
    );
    receive(app, bot, click(uid, &key));
    let details = flush(app, bot);
    assert!(
        details
            .iter()
            .any(|(method, x)| method == "editMessageText" && x["message_id"] == 501)
    );
    details
}

#[test]
fn exact_message_owner_session_and_offered_decisions_only() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let rx = install(
        &app,
        &main,
        vec![
            request("first", &["accept", "acceptForSession", "decline"]),
            request("second", &["cancel"]),
        ],
    );
    let events = expand(&app, &bot, 6);
    let details = format!("{events:?}");
    assert!(
        details.contains("核对平均水温")
            && details.contains("/tmp/example")
            && details.contains("1 / 2")
    );
    let session = stop_button(&events, "本会话允许");
    let once = stop_button(&events, "允许一次");
    let deny = stop_button(&events, "拒绝");
    for (i, spoof) in ["user", "id", "topic", "bot", "data"]
        .into_iter()
        .enumerate()
    {
        let mut update = click(7 + i as i64, &session);
        let cb = &mut update["callback_query"];
        match spoof {
            "user" => {
                cb["from"]["id"] = json!(101);
                cb["message"]["chat"]["id"] = json!(101);
            }
            "id" => cb["message"]["message_id"] = json!(502),
            "topic" => cb["message"]["message_thread_id"] = json!(42),
            "bot" => cb["message"]["from"]["id"] = json!(94),
            _ => cb["data"] = json!("a:acceptForSession"),
        }
        receive(&app, &bot, update);
        assert!(rx.try_recv().is_err());
    }
    receive(&app, &bot, click(12, &session));
    receive(&app, &bot, click(12, &session));
    receive(&app, &bot, click(13, &once));
    receive(&app, &bot, click(14, &deny));
    assert!(
        matches!(rx.try_recv(),Ok(runtime::Control::Approval(id,v)) if id=="first" && v=="acceptForSession")
    );
    assert!(rx.try_recv().is_err());
    assert!(
        app.decide_approval(&main, &json!({"id":"first","decision":"decline"}), |_| Ok(
            ()
        ))
        .is_err()
    );
    let next = expand(&app, &bot, 15);
    let content = format!("{next:?}");
    assert!(content.contains("2 / 2") && content.contains("此请求无法批准"));
    assert!(!content.contains("允许一次") && !content.contains("本会话允许"));
    receive(&app, &bot, click(16, &stop_button(&next, "取消")));
    assert!(
        matches!(rx.try_recv(),Ok(runtime::Control::Approval(id,v)) if id=="second" && v=="decline")
    );
    let ack = flush(&app, &bot);
    assert!(ack.iter().any(|(m, x)| m == "editMessageText"
        && x["text"] == "已取消"
        && x["reply_markup"]["inline_keyboard"] == json!([])));
}

#[test]
fn desktop_wins_and_status_replaces_stale_or_deleted_cards() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let rx = install(&app, &main, vec![request("one", &[])]);
    let old = stop_button(&expand(&app, &bot, 6), "允许一次");
    receive(&app, &bot, msg(7, 0, "/status"));
    let events = expand(&app, &bot, 8);
    let new = stop_button(&events, "允许一次");
    assert_ne!(old, new);
    receive(&app, &bot, click(9, &old));
    assert!(rx.try_recv().is_err());
    app.decide_approval(&main, &json!({"id":"one","decision":"decline"}), |_| Ok(()))
        .unwrap();
    receive(&app, &bot, click(10, &new));
    let events = flush(&app, &bot);
    assert!(
        events
            .iter()
            .any(|(m, v)| m == "editMessageText" && v["text"] == "已拒绝")
    );
    assert!(matches!(rx.try_recv(),Ok(runtime::Control::Approval(_,v)) if v=="decline"));
    assert!(rx.try_recv().is_err());
}

#[test]
fn task_question_requires_quoted_reply_or_the_exact_option() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    for (i, answer) in ["表格", "一张折线图"].into_iter().enumerate() {
        let uid = 10 + i as i64 * 10;
        let aid = app.edit(|w| w.task_ask(&main,&json!({"question":"怎么展示水温？","options":["表格","清单"],"sensitive":true}))).unwrap();
        let details = expand(&app, &bot, uid);
        let button = stop_button(&details, "1. 表格");
        let title = details
            .iter()
            .find(|(k, _)| k == "editMessageText")
            .unwrap()
            .1["text"]
            .clone();
        receive(&app, &bot, msg(uid + 1, 0, "同意"));
        let mut response = msg(uid + 2, 0, answer);
        response["message"]["reply_to_message"] =
            json!({"message_id":501,"date":seconds(),"from":{"is_bot":true,"id":95},"text":title});
        if i == 0 {
            receive(&app, &bot, click(uid + 2, &button));
        } else {
            receive(&app, &bot, response.clone());
        }
        let n = app.db.lock().unwrap().state.members[&main].queue.len();
        response["update_id"] = json!(uid + 3);
        receive(&app, &bot, response);
        let db = app.db.lock().unwrap();
        let a = &db.state.members[&main];
        let p = a
            .approvals
            .iter()
            .find(|p| aid["approval_id"] == p.id)
            .unwrap();
        assert_eq!(
            (&*p.status, &*p.answer, &*p.answered_by),
            ("answered", answer, "user")
        );
        assert_eq!(n, a.queue.len());
        assert!(a.messages.iter().any(|m| m.role == "user"
            && m.reply_to == format!("question:{}", p.id)
            && m.text == answer));
        drop(db);
        flush(&app, &bot);
    }
}

#[test]
fn paginated_network_request_preserves_scope_and_never_approves_a_partial_page() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let mut p = request("long", &["acceptForSession", "cancel"]);
    p.detail = format!(
        "item/commandExecution/requestApproval\n{}",
        json!({"networkApprovalContext":{"host":"example.org","protocol":"https"},"environmentId":"local","reason":"🐟".repeat(1900)})
    );
    let rx = install(&app, &main, vec![p]);
    let events = expand(&app, &bot, 6);
    let first = &events
        .iter()
        .find(|(k, _)| k == "editMessageText")
        .unwrap()
        .1;
    assert!(first["text"].as_str().unwrap().encode_utf16().count() < 4096);
    assert!(
        first["text"]
            .as_str()
            .unwrap()
            .contains("https://example.org")
    );
    assert!(!first.to_string().contains("允许一次") && !first.to_string().contains("本会话允许"));
    receive(&app, &bot, click(7, &stop_button(&events, "下一页")));
    let last = flush(&app, &bot);
    let allow = stop_button(&last, "本会话允许访问此主机");
    assert!(!format!("{last:?}").contains("允许一次"));
    receive(&app, &bot, click(8, &allow));
    assert!(matches!(rx.try_recv(),Ok(runtime::Control::Approval(_,v)) if v=="acceptForSession"));
}

#[test]
fn child_approvals_follow_owner_and_revoke_on_session_change() {
    let (dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let task = app
        .edit(|w| {
            let item = w.assign(
                &main,
                &json!({"title":"检查水温","goal":"内部要求"}),
                false,
                false,
                dir.path(),
            )?;
            let tid = text(&item, "id");
            w.tasks.iter_mut().find(|t| t.id == tid).unwrap().status = "running".into();
            Ok(tid)
        })
        .unwrap();
    let mut p = request("child", &[]);
    p.task_id = task.clone();
    let rx = install(&app, &task, vec![p]);
    let first = expand(&app, &bot, 6);
    assert!(format!("{first:?}").contains("检查水温"));
    let allow = stop_button(&first, "允许一次");
    app.edit(|w| {
        w.member_mut(&main)?.session = id();
        Ok(())
    })
    .unwrap();
    receive(&app, &bot, click(7, &allow));
    assert!(rx.try_recv().is_err());
    assert_eq!(
        app.db.lock().unwrap().state.members[&task].approvals[0].status,
        "pending"
    );
}

#[test]
fn questions_do_not_block_approvals_or_consume_commands_and_closed_replies() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    app.edit(|w| w.task_ask(&main, &json!({"question":"要表格吗？","sensitive":true})))
        .unwrap();
    let first = expand(&app, &bot, 6);
    let title = first
        .iter()
        .find(|(k, _)| k == "editMessageText")
        .unwrap()
        .1["text"]
        .clone();
    assert!(title.as_str().unwrap().contains("敏感操作"));
    let reply = |uid: i64, text: &str, quoted: Value| {
        let mut m = msg(uid, 0, text);
        m["message"]["reply_to_message"] =
            json!({"message_id":501,"date":seconds(),"from":{"is_bot":true,"id":95},"text":quoted});
        receive(&app, &bot, m);
    };
    reply(7, "/recent", title);
    assert_eq!(
        app.db.lock().unwrap().state.members[&main].approvals[0].status,
        "pending"
    );
    let _rx = install(&app, &main, vec![request("urgent", &[])]);
    let events = flush(&app, &bot);
    assert!(
        events
            .iter()
            .any(|(m, x)| m == "sendMessage" && text(x, "text").contains("需要你确认"))
    );
    receive(&app, &bot, msg(8, 0, "/status"));
    let events = flush(&app, &bot);
    let closed = events
        .iter()
        .find(|(m, x)| m == "editMessageText" && text(x, "text").starts_with("任务请示"))
        .unwrap();
    reply(9, "旧的答案", closed.1["text"].clone());
    let db = app.db.lock().unwrap();
    assert!(db.state.members[&main].queue.is_empty());
    assert!(
        db.state.members[&main]
            .approvals
            .iter()
            .all(|p| p.status == "pending")
    );
}
