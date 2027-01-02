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
    for (i, answer) in ["表格", "一张折线图", "/tmp/example"]
        .into_iter()
        .enumerate()
    {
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
        assert!(
            !a.messages
                .iter()
                .any(|m| m.related_agent_id == "user" && exchange::private(m))
        );
        drop(db);
        let ack = flush(&app, &bot);
        assert!(!ack.iter().any(|(_, x)| x["text"] == "本轮已完成。"));
        assert!(
            app.edit(|w| w.chat(
                &main,
                id(),
                "过期回答".into(),
                format!("question:{}", aid["approval_id"].as_str().unwrap()),
                String::new(),
                model::SendMode::Steer
            ))
            .is_err()
        );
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

#[test]
fn all_question_options_are_reachable_and_progress_does_not_collapse_details() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let options: Vec<_> = (1..=23).map(|i| format!("水温表{i}")).collect();
    app.edit(|w| w.task_ask(&main, &json!({"question":"选哪一项？","options":options})))
        .unwrap();
    let details = expand(&app, &bot, 6);
    let body = &details
        .iter()
        .find(|(m, _)| m == "editMessageText")
        .unwrap()
        .1["text"];
    assert!(!body.as_str().unwrap().contains("水温表1"));
    let more = stop_button(&details, "更多选项");
    app.edit(|w| {
        let mut b = w.telegram.take().unwrap();
        b.progress(w, &main);
        w.telegram = Some(b);
        Ok(())
    })
    .unwrap();
    let refresh = stop_button(&flush(&app, &bot), "刷新进度");
    receive(&app, &bot, callback(7, 0, &refresh));
    assert!(
        !flush(&app, &bot)
            .iter()
            .any(|(m, _)| m == "editMessageText")
    );
    receive(&app, &bot, click(8, &more));
    let next = stop_button(&flush(&app, &bot), "更多选项");
    receive(&app, &bot, click(9, &next));
    let last = stop_button(&flush(&app, &bot), "23. 水温表23");
    receive(&app, &bot, click(10, &last));
    let db = app.db.lock().unwrap();
    assert_eq!(db.state.members[&main].approvals[0].answer, "水温表23");
}

#[test]
fn interrupted_task_cannot_be_restarted_by_an_old_quoted_answer() {
    let (dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let (tid, qid) = app
        .edit(|w| {
            let t = w.assign(
                &main,
                &json!({"title":"检查数据","goal":"只读示例"}),
                false,
                true,
                dir.path(),
            )?;
            let tid = text(&t, "id");
            let m = w.member_mut(&tid)?;
            m.queue[0].status = "sending".into();
            m.status = "running".into();
            let mid = m.queue[0].id.clone();
            let task = w.tasks.iter_mut().find(|t| t.id == tid).unwrap();
            task.turn = mid;
            task.status = "running".into();
            let ask = w.task_ask(
                &tid,
                &json!({"question":"导出格式？","options":["CSV"],"sensitive":true}),
            )?;
            Ok((tid, text(&ask, "approval_id")))
        })
        .unwrap();
    let details = expand(&app, &bot, 6);
    let choice = stop_button(&details, "1. CSV");
    app.edit(|w| {
        w.recover();
        Ok(())
    })
    .unwrap();
    receive(&app, &bot, click(7, &choice));
    assert!(
        app.edit(|w| w.chat(
            &main,
            id(),
            "CSV".into(),
            format!("question:{qid}"),
            String::new(),
            model::SendMode::Steer
        ))
        .is_err()
    );
    let db = app.db.lock().unwrap();
    assert_eq!(
        db.state.tasks.iter().find(|t| t.id == tid).unwrap().status,
        "unknown"
    );
    assert_eq!(db.state.members[&tid].approvals[0].status, "expired");
    assert!(db.state.members[&tid].queue.is_empty());
}

#[test]
fn telegram_stop_revokes_same_turn_approvals_before_signalling_engine() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let (previous, current) = app
        .edit(|w| {
            let old = w.task_ask(&main, &json!({"question":"前一次提问"}))?;
            let m = w.member_mut(&main)?;
            m.enqueue(
                "B".into(),
                "测试".into(),
                "测试".into(),
                "user",
                String::new(),
                None,
            );
            m.delivery("B", "sending");
            m.status = "running".into();
            let current = w.task_ask(&main, &json!({"question":"本轮提问"}))?;
            Ok((text(&old, "approval_id"), text(&current, "approval_id")))
        })
        .unwrap();
    let rx = install(&app, &main, vec![request("run", &["accept", "decline"])]);
    let events = flush(&app, &bot);
    let stop = stop_button(&events, "停止本轮");
    receive(&app, &bot, callback(7, 0, &stop));
    assert!(matches!(rx.try_recv(),Ok(runtime::Control::Stop(mid)) if mid=="B"));
    assert!(
        app.decide_approval(&main, &json!({"id":"run","decision":"accept"}), |_| Ok(()))
            .is_err()
    );
    assert!(
        app.edit(|w| w.task_ask(&main, &json!({"question":"迟到的提问"})))
            .is_err()
    );
    assert!(rx.try_recv().is_err());
    let db = app.db.lock().unwrap();
    let m = &db.state.members[&main];
    assert_eq!(m.status, "stopping");
    let status = |key: &str| {
        m.approvals
            .iter()
            .find(|p| p.id == key)
            .unwrap()
            .status
            .as_str()
    };
    assert_eq!(status("run"), "expired");
    assert_eq!(status(&previous), "pending");
    assert_eq!(status(&current), "expired");
}

#[test]
fn disabling_telegram_revokes_callbacks_and_keeps_desktop_approvals_and_pairing() {
    let (dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let rx = install(&app, &main, vec![request("first", &["accept", "decline"])]);
    let key = stop_button(&expand(&app, &bot, 6), "允许一次");
    app.telegram_api("telegram_set_enabled", &json!({"enabled":false}))
        .unwrap();
    assert_eq!(app.telegram_status()["state"], "off");
    for op in [
        "telegram_connect",
        "telegram_pair",
        "telegram_resume",
        "telegram_disconnect",
    ] {
        assert!(
            app.telegram_api(op, &json!({}))
                .unwrap_err()
                .contains("实验性功能")
        );
    }
    receive(&app, &bot, click(7, &key));
    receive(&app, &bot, msg(8, 0, "ignored"));
    app.edit(|w| {
        w.member_mut(&main)?
            .approvals
            .push(request("second", &["decline"]));
        Ok(())
    })
    .unwrap();
    assert!(rx.try_recv().is_err());
    {
        let db = app.db.lock().unwrap();
        let a = &db.state.members[&main];
        assert!(a.queue.is_empty());
        assert_eq!(a.approvals.len(), 2);
        assert!(a.approvals.iter().all(|p| p.status == "pending"));
        let b = db.state.telegram.as_ref().unwrap();
        assert_ne!(b.generation, "gen");
        assert!(b.pending.is_empty() && b.cards.is_empty() && b.controls.is_empty());
    }
    assert!(flush(&app, &bot).is_empty());
    drop(app);
    let reopened = open(&dir);
    restore(&reopened);
    let db = reopened.db.lock().unwrap();
    assert!(!db.state.telegram_enabled);
    let b = db.state.telegram.as_ref().unwrap();
    assert_eq!(b.bot_id, 95);
    assert!(b.owner.is_some() && b.topics.contains_key(&main));
    assert!(b.pending.is_empty() && b.cards.is_empty());
    assert!(reopened.telegram.live.lock().unwrap().generation.is_empty());
}

#[test]
fn reply_to_new_card_in_the_resume_second_is_not_disabled_backlog() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let boundary = seconds() + 1;
    app.edit(|w| {
        let topic = w.telegram.as_mut().unwrap().topics.get_mut(&main).unwrap();
        topic.since = boundary;
        topic.first_message = None;
        w.task_ask(&main, &json!({"question":"选什么？"}))
    })
    .unwrap();
    let details = expand(&app, &bot, 6);
    let title = &details
        .iter()
        .find(|(k, _)| k == "editMessageText")
        .unwrap()
        .1["text"];
    let mut reply = msg(7, 0, "表格");
    reply["message"]["date"] = json!(boundary + 3);
    reply["message"]["reply_to_message"] = json!({
        "message_id":501, "date":boundary-1, "from":{"is_bot":true,"id":95}, "text":title
    });
    receive(&app, &bot, reply);
    assert_eq!(
        app.db.lock().unwrap().state.members[&main].approvals[0].answer,
        "表格"
    );
}
