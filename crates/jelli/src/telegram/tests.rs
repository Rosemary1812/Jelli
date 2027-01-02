use super::*;
use std::sync::atomic::{AtomicI64, Ordering};
use tempfile::TempDir;

#[derive(Default)]
struct Fake {
    sent: Mutex<Vec<(String, Value)>>,
    next: AtomicI64,
    image: Mutex<Vec<u8>>,
    configured: std::sync::atomic::AtomicBool,
    fail_once: Mutex<Option<ApiError>>,
}
impl Fake {
    fn drain(&self) -> Vec<(String, Value)> {
        std::mem::take(&mut *self.sent.lock().unwrap())
    }
}
impl Bot for Fake {
    fn call(&self, method: &str, args: Value) -> Result<Value, ApiError> {
        if let Some(error) = self.fail_once.lock().unwrap().take() {
            return Err(error);
        }
        self.sent
            .lock()
            .unwrap()
            .push((method.into(), args.clone()));
        Ok(match method {
            "createForumTopic" => {
                json!({"message_thread_id":10+self.next.fetch_add(1,Ordering::SeqCst)})
            }
            "getFile" => json!({"file_path":"photos/test.png"}),
            "getMe" => {
                let configured = self.configured.load(Ordering::SeqCst);
                json!({"id":95,"username":"test_bot","has_topics_enabled":configured,
                       "allows_users_to_create_topics":false,"has_topic_sidebar":configured})
            }
            "setMySettings" => {
                self.configured.store(true, Ordering::SeqCst);
                json!(true)
            }
            "getWebhookInfo" => json!({"url":""}),
            "sendMessage" if args["reply_markup"].to_string().contains("刷新进度") => {
                json!({"message_id":707,"date":seconds()})
            }
            "sendMessage" => json!({"message_id":501,"date":seconds()}),
            _ => json!(true),
        })
    }
    fn download(&self, path: &str) -> Result<Vec<u8>, ApiError> {
        assert_eq!(path, "photos/test.png");
        Ok(self.image.lock().unwrap().clone())
    }
    fn upload(
        &self,
        method: &str,
        data: Value,
        _: &str,
        _: &str,
        bytes: Vec<u8>,
    ) -> Result<Value, ApiError> {
        assert_eq!(bytes, *self.image.lock().unwrap());
        self.call(method, data)
    }
}

fn open(dir: &TempDir) -> App {
    let root = dir.path().to_owned();
    let conn = Connection::open(database_path(&root)).unwrap();
    let state = storage::open(&conn, &root).unwrap();
    App {
        db: Arc::new(Mutex::new(Database {
            conn,
            state,
            trace: Default::default(),
        })),
        telegram: Default::default(),
        root,
        scheduler: mpsc::sync_channel(1).0,
        changes: Default::default(),
        catalogs: Default::default(),
        installs: Default::default(),
        address: Default::default(),
        tokens: Default::default(),
        workspace_approvals: Default::default(),
        controls: Default::default(),
        connections: Default::default(),
    }
}

const OWNER: i64 = 5_000_000_009;

fn msg(uid: i64, thread: i64, body: &str) -> Value {
    let mut value = json!({"update_id":uid,"message":{"date":seconds(),"from":{"id":OWNER,"is_bot":false},"chat":{"type":"private","id":OWNER},"text":body}});
    if thread != 0 {
        value["message"]["message_thread_id"] = json!(thread)
    }
    value
}
fn callback(uid: i64, thread: i64, value: &str) -> Value {
    let m = msg(uid, thread, "");
    json!({"update_id":uid,"callback_query":{"id":"cb","data":value,"message":m["message"],"from":m["message"]["from"]}})
}
fn receive(app: &App, bot: &Fake, v: Value) {
    inbox::receive(app, "gen", bot, &v).unwrap()
}
fn flush(app: &App, bot: &Fake) -> Vec<(String, Value)> {
    for _ in 0..80 {
        if !outbox::deliver(app, "gen", bot).unwrap() {
            return bot.drain();
        }
    }
    panic!("outgoing loop did not settle")
}
fn fixture() -> (TempDir, App, Fake, String) {
    let dir = tempfile::tempdir().unwrap();
    let app = open(&dir);
    let main = app
        .edit(|w| {
            let aid = w.main.clone();
            let a = w.member_mut(&aid)?;
            a.settings.name = "小满".into();
            a.settings.kernel = "custom".into();
            a.permission = model::Permission::Full;
            w.telegram_enabled = true;
            w.telegram = Some(Bridge {
                generation: "gen".into(),
                bot_id: 95,
                username: "test_bot".into(),
                ..Default::default()
            });
            Ok(aid)
        })
        .unwrap();
    *app.telegram.live.lock().unwrap() = Live {
        generation: "gen".into(),
        code: "abc".into(),
        expires: seconds() + 60,
        ..Default::default()
    };
    (dir, app, Fake::default(), main)
}
fn pair(app: &App, bot: &Fake) {
    receive(app, bot, msg(5, 0, "/start abc"));
    assert_eq!(app.telegram_status()["state"], "paired");
    assert_eq!(app.telegram_status()["code"], "");
    flush(app, bot);
}

#[test]
fn one_time_private_pairing_and_revocation() {
    let (_dir, app, bot, main) = fixture();
    assert_eq!(configure(&bot).unwrap(), (95, "test_bot".into()));
    assert!(
        bot.drain()
            .iter()
            .any(|(m, v)| m == "setMySettings" && v["has_topics_enabled"] == true)
    );
    let mut group = msg(1, 0, "/start abc");
    group["message"]["chat"]["type"] = json!("supergroup");
    receive(&app, &bot, group);
    receive(&app, &bot, msg(2, 0, "/start wrong"));
    app.telegram.live.lock().unwrap().expires = 0;
    receive(&app, &bot, msg(3, 0, "abc"));
    assert_eq!(app.telegram_status()["state"], "pairing");
    app.telegram.live.lock().unwrap().expires = seconds() + 60;
    pair(&app, &bot);
    let mut other = msg(6, 0, "/start abc");
    other["message"]["from"]["id"] = json!(7);
    other["message"]["chat"]["id"] = json!(7);
    other["message"]["photo"] = json!([{"file_id":"file"}]);
    receive(&app, &bot, other);
    receive(&app, &bot, msg(7, 555, "unknown topic"));
    assert!(flush(&app, &bot).is_empty());
    assert!(
        app.api("telegram_status", &json!({}), Some(&main), None)
            .is_err()
    );
    receive(&app, &bot, msg(8, 0, "pending mobile"));
    app.edit(|w| {
        w.member_mut(&main)?.enqueue(
            "local".into(),
            "desktop".into(),
            "desktop".into(),
            "user",
            String::new(),
            None,
        );
        Ok(())
    })
    .unwrap();
    app.telegram_api("telegram_disconnect", &json!({})).unwrap();
    receive(&app, &bot, msg(9, 0, "revoked"));
    let db = app.db.lock().unwrap();
    let queue = &db.state.members[&main].queue;
    assert_eq!(queue.len(), 1);
    assert_eq!(queue[0].id, "local");
}

#[test]
fn topic_routes_by_identity_and_pauses_after_session_switch() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let second = app
        .edit(|w| {
            let m = Member::new(w.members[&main].settings.clone());
            let id = m.id.clone();
            w.members.insert(id.clone(), m);
            Ok(id)
        })
        .unwrap();
    let events = flush(&app, &bot);
    assert!(
        events
            .iter()
            .any(|(m, v)| m == "sendMessage" && v["message_thread_id"] == 10)
    );
    receive(&app, &bot, msg(6, 10, "for second"));
    receive(&app, &bot, msg(7, 0, "for main"));
    app.edit(|w| {
        assert_eq!(w.members[&second].queue[0].text, "for second");
        let q = &w.members[&main].queue[0];
        assert_eq!(q.text, "for main");
        assert_eq!(q.permission_cap, None);
        w.member_mut(&second)?.start_session(String::new());
        Ok(())
    })
    .unwrap();
    receive(&app, &bot, msg(8, 10, "stale"));
    let db = app.db.lock().unwrap();
    let second_session = db.state.members[&second].session.clone();
    assert_eq!(db.state.members[&second].messages.len(), 1);
    assert!(db.state.telegram.as_ref().unwrap().topics[&second].paused);
    drop(db);
    assert!(
        app.telegram_api(
            "telegram_resume",
            &json!({"agentId":second,"sessionId":"stale"})
        )
        .is_err()
    );
    app.telegram_api(
        "telegram_resume",
        &json!({"agentId":second,"sessionId":second_session}),
    )
    .unwrap();
    let mut current = msg(9, 10, "after confirmation");
    current["message"]["date"] = json!(seconds() + 2);
    receive(&app, &bot, current);
    assert_eq!(
        app.db.lock().unwrap().state.members[&second].messages.len(),
        2
    );
}

#[test]
fn ordinary_messages_share_desktop_admission_and_guidance_permissions() {
    use model::Permission::{Ask, Auto, Full};
    for mode in [Ask, Auto, Full] {
        let (_dir, app, bot, main) = fixture();
        app.edit(|w| {
            w.member_mut(&main)?.permission = mode;
            Ok(())
        })
        .unwrap();
        pair(&app, &bot);
        receive(&app, &bot, msg(6, 0, "first"));
        receive(&app, &bot, msg(7, 0, "before admission"));
        let turn = app
            .edit(|w| {
                let a = w.member_mut(&main)?;
                let initial = a.queue[0].clone();
                // Admission resolves the effective mode, including any task limits.
                assert_eq!(initial.permission_cap, None);
                assert_eq!(a.queue[1].parent, initial.id);
                assert_eq!(a.queue[1].permission_cap, Some(mode));
                a.status = "running".into();
                a.effective_permission = Some(mode);
                a.delivery(&initial.id, "sending");
                Ok(initial)
            })
            .unwrap();
        receive(&app, &bot, msg(8, 0, "while running"));
        for text in ["before admission", "while running"] {
            let guide = app
                .guidance(&main, &turn, mode, true, false)
                .unwrap()
                .unwrap();
            assert_eq!(guide.text, text);
            assert_eq!(guide.permission_cap, Some(mode));
        }
    }
}

#[test]
fn guidance_cannot_pick_up_full_access_after_being_sent_under_ask() {
    use model::Permission::{Ask, Full};
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    receive(&app, &bot, msg(6, 0, "first"));
    let turn = app
        .edit(|w| {
            let a = w.member_mut(&main)?;
            let turn = a.queue[0].clone();
            a.delivery(&turn.id, "sending");
            a.status = "running".into();
            a.effective_permission = Some(Full);
            a.permission = Ask;
            Ok(turn)
        })
        .unwrap();
    receive(&app, &bot, msg(7, 0, "follow-up"));
    app.edit(|w| {
        w.member_mut(&main)?.permission = Full;
        Ok(())
    })
    .unwrap();
    assert!(
        app.guidance(&main, &turn, Full, true, false)
            .unwrap()
            .is_none()
    );
    let db = app.db.lock().unwrap();
    let follow_up = &db.state.members[&main].queue[1];
    assert_eq!(follow_up.status, "deferred");
    assert_eq!(follow_up.permission_cap, Some(Ask));
}

#[test]
fn ordinary_telegram_text_waits_for_a_pending_approval() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    receive(&app, &bot, msg(6, 0, "first"));
    let turn = app
        .edit(|w| {
            let a = w.member_mut(&main)?;
            let turn = a.queue[0].clone();
            a.delivery(&turn.id, "sending");
            a.status = "running".into();
            a.approvals.push(Approval {
                id: "pending".into(),
                method: "execute".into(),
                status: "pending".into(),
                ..Default::default()
            });
            Ok(turn)
        })
        .unwrap();
    receive(&app, &bot, msg(7, 0, "同意"));
    assert!(
        app.guidance(&main, &turn, model::Permission::Full, true, false)
            .unwrap()
            .is_none()
    );
    let db = app.db.lock().unwrap();
    let a = &db.state.members[&main];
    assert_eq!(a.approvals[0].status, "pending");
    assert_eq!(a.queue[1].text, "同意");
    assert_eq!(a.queue[1].status, "guiding");
}

#[test]
fn desktop_first_history_private_filter_and_restart_dedup() {
    let (dir, app, bot, main) = fixture();
    app.edit(|w| {
        let a = w.member_mut(&main)?;
        for (id, text) in [("old", "context"), ("internal", "secret exchange")] {
            a.messages.push(Message {
                id: id.into(),
                role: "assistant".into(),
                status: "sent".into(),
                text: text.into(),
                exchange_from: if id == "internal" {
                    "x".into()
                } else {
                    String::new()
                },
                exchange_to: "y".into(),
                ..Default::default()
            });
        }
        Ok(())
    })
    .unwrap();
    pair(&app, &bot);
    receive(&app, &bot, msg(6, 0, "/recent"));
    let replies = flush(&app, &bot);
    assert!(
        replies
            .iter()
            .any(|(_, v)| text(v, "text").contains("context"))
    );
    assert!(
        !replies
            .iter()
            .any(|(_, v)| text(v, "text").contains("secret"))
    );
    app.edit(|w| {
        w.member_mut(&main)?.messages.push(Message {
            id: "desktop-out".into(),
            role: "assistant".into(),
            status: "sent".into(),
            text: "desktop result".into(),
            ..Default::default()
        });
        Ok(())
    })
    .unwrap();
    receive(&app, &bot, msg(7, 0, "follow-up"));
    receive(&app, &bot, msg(7, 0, "follow-up"));
    drop(app);
    let app = open(&dir);
    receive(&app, &bot, msg(7, 0, "follow-up"));
    assert_eq!(
        flush(&app, &bot)
            .iter()
            .filter(|(_, v)| v["text"] == "desktop result")
            .count(),
        1
    );
    assert!(flush(&app, &bot).is_empty());
    assert_eq!(
        app.db.lock().unwrap().state.members[&main]
            .messages
            .iter()
            .filter(|m| m.text == "follow-up")
            .count(),
        1
    );
}

fn stop_button(events: &[(String, Value)], label: &str) -> String {
    for (_, v) in events {
        if let Some(rows) = v["reply_markup"]["inline_keyboard"].as_array() {
            for row in rows {
                for btn in row.as_array().unwrap() {
                    if btn["text"] == label {
                        return text(btn, "callback_data");
                    }
                }
            }
        }
    }
    panic!("no button {label}")
}

#[test]
fn stale_stop_cannot_cancel_later_turn_or_queue() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let (tx, rx) = mpsc::channel();
    app.controls.lock().unwrap().insert(main.clone(), tx);
    let run = |id: &str| {
        app.edit(|w| {
            let a = w.member_mut(&main)?;
            a.enqueue(id.into(), id.into(), id.into(), "user", String::new(), None);
            a.delivery(id, "sending");
            a.status = "running".into();
            Ok(())
        })
        .unwrap();
        stop_button(&flush(&app, &bot), "停止本轮")
    };
    let old = run("A");
    app.edit(|w| {
        let q = w.members[&main].queue[0].clone();
        w.finish(&main, &q, "", "cancelled", "");
        Ok(())
    })
    .unwrap();
    let current = run("B");
    app.api(
        "chat",
        &json!({"agentId":main,"id":"C","text":"queued C","sendMode":"queue"}),
        None,
        None,
    )
    .unwrap();
    receive(&app, &bot, callback(11, 0, &old));
    assert!(rx.try_recv().is_err());
    receive(&app, &bot, callback(12, 0, &current));
    assert!(matches!(rx.try_recv(),Ok(runtime::Control::Stop(ref m)) if m=="B"));
    receive(&app, &bot, callback(13, 0, &current));
    assert!(rx.try_recv().is_err());
    let db = app.db.lock().unwrap();
    assert!(
        db.state.members[&main]
            .queue
            .iter()
            .any(|q| q.text == "queued C" && q.status == "queued")
    );
}

#[test]
fn task_buttons_bind_revision_and_never_consume_plain_chat() {
    let (dir, app, bot, main) = fixture();
    let project = dir.path().join("workspace");
    fs::create_dir_all(&project).unwrap();
    pair(&app, &bot);
    let task = app
        .edit(|w| {
            let item = w.assign(
                &main,
                &json!({"title":"核验","goal":"内部任务指令"}),
                false,
                false,
                dir.path(),
            )?;
            let tid = text(&item, "id");
            let worker = w.member_mut(&tid)?;
            worker.queue[0].status = "sending".into();
            worker.status = "running".into();
            let turn = worker.queue[0].id.clone();
            worker.approvals.push(Approval {
                id: "secret-approval".into(),
                method: "execute".into(),
                status: "pending".into(),
                detail: "sensitive details".into(),
                ..Default::default()
            });
            let t = w.tasks.iter_mut().find(|t| t.id == tid).unwrap();
            t.turn = turn;
            t.status = "running".into();
            Ok(tid)
        })
        .unwrap();
    let events = flush(&app, &bot);
    assert!(events.iter().any(|(_, v)| text(v, "text").contains("确认")));
    assert!(!events.iter().any(
        |(_, v)| v.to_string().contains("sensitive") || v.to_string().contains("内部任务指令")
    ));
    let original = stop_button(&events, "停止任务 1");
    let (tx, rx) = mpsc::channel();
    app.controls.lock().unwrap().insert(task.clone(), tx);
    receive(&app, &bot, msg(6, 0, "普通对话"));
    app.edit(|w| {
        assert_eq!(w.members[&main].queue[0].text, "普通对话");
        assert_eq!(w.members[&task].queue.len(), 1);
        w.tasks[0].revision += 1;
        Ok(())
    })
    .unwrap();
    let current = stop_button(&flush(&app, &bot), "停止任务 1");
    receive(&app, &bot, callback(7, 0, &original));
    assert!(rx.try_recv().is_err());
    receive(&app, &bot, callback(8, 0, &current));
    assert!(matches!(rx.try_recv(), Ok(runtime::Control::Stop(_))));
}

#[test]
fn primary_change_requires_confirmation_and_legacy_paths_stay_text() {
    let (dir, app, bot, main) = fixture();
    let second = app
        .edit(|w| {
            let a = Member::new(w.members[&main].settings.clone());
            let id = a.id.clone();
            w.members.insert(id.clone(), a);
            Ok(id)
        })
        .unwrap();
    pair(&app, &bot);
    let path = dir.path().join("attachments/other.png");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, b"unrelated").unwrap();
    receive(&app, &bot, msg(6, 0, &format!("- `{}`", path.display())));
    app.edit(|w| w.set_main_agent(&second)).unwrap();
    receive(&app, &bot, msg(7, 0, "old general"));
    receive(&app, &bot, msg(8, 10, "old thread"));
    drop(app);
    let app = open(&dir);
    let db = app.db.lock().unwrap();
    assert_eq!(db.state.members[&main].messages.len(), 1);
    assert!(db.state.members[&main].messages[0].content.is_empty());
    assert!(db.state.members[&second].messages.is_empty());
    assert!(
        db.state
            .telegram
            .as_ref()
            .unwrap()
            .topics
            .values()
            .all(|t| t.paused)
    );
}

#[test]
fn captioned_image_and_archived_output_roundtrip() {
    let (dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let mut v = msg(6, 0, "");
    v["message"].as_object_mut().unwrap().remove("text");
    v["message"]["caption"] = json!("look here");
    v["message"]["photo"] =
        json!([{"file_id":"small","width":1,"height":1},{"file_id":"large","width":5,"height":5}]);
    let mut bytes = std::io::Cursor::new(vec![]);
    image::DynamicImage::new_rgb8(5, 5)
        .write_to(&mut bytes, image::ImageFormat::Png)
        .unwrap();
    *bot.image.lock().unwrap() = bytes.into_inner();
    receive(&app, &bot, v.clone());
    receive(&app, &bot, v);
    assert_eq!(
        bot.drain()
            .iter()
            .filter(|(m, v)| m == "getFile" && v["file_id"] == "large")
            .count(),
        1
    );
    let message = app.db.lock().unwrap().state.members[&main].messages[0].clone();
    assert_eq!(model::chat_text(&message), "look here");
    assert_eq!(
        app.db.lock().unwrap().state.members[&main].queue[0].permission_cap,
        None
    );
    let data: Value = serde_json::from_str(&message.content[0].data).unwrap();
    let path = &data["files"][0]["path"];
    app.present_files(&main, &json!({"files":[{"path":path}]}))
        .unwrap();
    assert!(!flush(&app, &bot).iter().any(|(m, _)| m == "sendPhoto"));
    let output = dir.path().join("工作区 测试.png");
    fs::write(&output, &*bot.image.lock().unwrap()).unwrap();
    app.present_files(
        &main,
        &json!({"files":[{"path":output}],"caption":"output"}),
    )
    .unwrap();
    fs::remove_file(output).unwrap();
    drop(app);
    let app = open(&dir);
    let events = flush(&app, &bot);
    assert_eq!(events.iter().filter(|(m, _)| m == "sendPhoto").count(), 1);
}

#[test]
fn retrying_the_same_input_retires_the_previous_stop_button() {
    let (_dir, app, bot, main) = fixture();
    app.edit(|w| {
        w.member_mut(&main)?.permission = model::Permission::Auto;
        Ok(())
    })
    .unwrap();
    pair(&app, &bot);
    let (tx, rx) = mpsc::channel();
    app.controls.lock().unwrap().insert(main.clone(), tx);
    receive(&app, &bot, msg(6, 0, "first"));
    let mid = app
        .edit(|w| {
            let a = w.member_mut(&main)?;
            let mid = a.queue[0].id.clone();
            // The runtime records the effective limit on first admission.
            a.queue[0].permission_cap = Some(a.permission);
            a.delivery(&mid, "sending");
            Ok(mid)
        })
        .unwrap();
    let expired = stop_button(&flush(&app, &bot), "停止本轮");
    app.edit(|w| {
        let q = w.members[&main].queue[0].clone();
        w.finish(&main, &q, "", "not_sent", "offline");
        Ok(())
    })
    .unwrap();
    app.edit(|w| {
        w.member_mut(&main)?.permission = model::Permission::Full;
        w.resume_message(&main, &mid)
    })
    .unwrap();
    app.edit(|w| {
        let a = w.member_mut(&main)?;
        assert_eq!(a.permission, model::Permission::Full);
        assert_eq!(a.queue[0].permission_cap, Some(model::Permission::Auto));
        a.delivery(&mid, "sending");
        Ok(())
    })
    .unwrap();
    let active = stop_button(&flush(&app, &bot), "停止本轮");
    receive(&app, &bot, callback(7, 0, &expired));
    assert!(rx.try_recv().is_err());
    receive(&app, &bot, callback(8, 0, &active));
    assert!(matches!(rx.try_recv(), Ok(runtime::Control::Stop(m)) if m == mid));
}

#[test]
fn revocation_separates_pending_desktop_and_phone_guidance_in_both_orders() {
    for desktop_first in [true, false] {
        let (_dir, app, bot, main) = fixture();
        pair(&app, &bot);
        app.edit(|w| {
            let a = w.member_mut(&main)?;
            a.enqueue(
                "A".into(),
                "a".into(),
                "a".into(),
                "user",
                String::new(),
                None,
            );
            a.delivery("A", "sending");
            a.status = "running".into();
            a.effective_permission = Some(model::Permission::Ask);
            Ok(())
        })
        .unwrap();
        let desktop = || {
            app.edit(|w| {
                w.chat(
                    &main,
                    "desktop".into(),
                    "local".into(),
                    String::new(),
                    String::new(),
                    model::SendMode::Steer,
                )
            })
            .unwrap()
        };
        if desktop_first {
            desktop()
        }
        receive(&app, &bot, msg(6, 0, "remote"));
        if !desktop_first {
            desktop()
        }
        app.edit(|w| {
            let q = w.members[&main].queue[0].clone();
            w.finish(&main, &q, "ok", "review", "");
            Ok(())
        })
        .unwrap();
        app.telegram_api("telegram_disconnect", &json!({})).unwrap();
        let db = app.db.lock().unwrap();
        let queue = &db.state.members[&main].queue;
        assert_eq!(queue.len(), 1);
        assert_eq!(queue[0].id, "desktop");
        assert!(queue[0].text.contains("local"));
        assert!(!queue[0].text.contains("remote"));
        assert!(queue[0].joined.is_empty());
    }
}

#[test]
fn reconfirmed_topic_accepts_fresh_buttons_but_never_delivers_previous_engine_output() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let sid = app
        .edit(|w| {
            let a = w.member_mut(&main)?;
            let prev = a.settings.clone();
            let mut next = prev.clone();
            next.kernel = "codex".into();
            a.enqueue(
                "old".into(),
                "old input".into(),
                "old input".into(),
                "user",
                String::new(),
                None,
            );
            w.switch_engine(&main, &prev, next)?;
            Ok(w.members[&main].session.clone())
        })
        .unwrap();
    app.telegram_api("telegram_resume", &json!({"agentId":main, "sessionId":sid}))
        .unwrap();
    let welcome = flush(&app, &bot);
    let progress = stop_button(&welcome, "查看进度");
    let mut early = callback(6, 0, &progress);
    // Telegram's message date is the button's creation time, not the click.
    early["callback_query"]["message"]["date"] = json!(seconds() - 1);
    receive(&app, &bot, early);
    assert!(flush(&app, &bot).iter().any(|(k, _)| k == "sendMessage"));
    app.edit(|w| {
        let a = w.member_mut(&main)?;
        a.delivery("old", "sending");
        assert_ne!(a.running_engine().1, sid);
        Ok(())
    })
    .unwrap();
    app.edit(|w| {
        let q = w.members[&main]
            .queue
            .iter()
            .find(|q| q.id == "old")
            .unwrap()
            .clone();
        w.finish(&main, &q, "old session result", "review", "");
        Ok(())
    })
    .unwrap();
    receive(
        &app,
        &bot,
        callback(7, 0, &stop_button(&welcome, "最近对话")),
    );
    let events = flush(&app, &bot);
    assert!(
        !events.iter().any(|(_, v)| text(v, "text").contains("old ")),
        "{events:?}"
    );
    // Re-pairing must not rebuild /recent from a different engine's late replies.
    app.telegram_api("telegram_disconnect", &json!({})).unwrap();
    app.edit(|w| {
        w.telegram = Some(Bridge {
            generation: "next".into(),
            bot_id: 95,
            ..Default::default()
        });
        Ok(())
    })
    .unwrap();
    *app.telegram.live.lock().unwrap() = Live {
        generation: "next".into(),
        code: "xyz".into(),
        expires: seconds() + 60,
        ..Default::default()
    };
    inbox::receive(&app, "next", &bot, &msg(8, 0, "/start xyz")).unwrap();
    inbox::receive(&app, "next", &bot, &msg(9, 0, "/recent")).unwrap();
    while outbox::deliver(&app, "next", &bot).unwrap() {}
    let events = bot.drain();
    assert!(
        !events.iter().any(|(_, v)| text(v, "text").contains("old ")),
        "{events:?}"
    );
}

#[test]
fn replies_to_new_welcome_are_not_confused_with_previous_session_replies() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let sid = app
        .edit(|w| {
            let a = w.member_mut(&main)?;
            a.start_session(String::new());
            Ok(a.session.clone())
        })
        .unwrap();
    app.telegram_api("telegram_resume", &json!({"agentId":main, "sessionId":sid}))
        .unwrap();
    flush(&app, &bot);
    let since = app
        .db
        .lock()
        .unwrap()
        .state
        .telegram
        .as_ref()
        .unwrap()
        .topics[&main]
        .since;
    for (uid, reply_to, body) in [(6, 500, "old"), (7, 501, "new")] {
        let mut question = msg(uid, 0, body);
        question["message"]["message_id"] = json!(510 + uid);
        question["message"]["date"] = json!(since + 10);
        question["message"]["reply_to_message"] = json!({
            "from":{"id":95,"is_bot":true},"message_id":reply_to, "date":since-1
        });
        receive(&app, &bot, question);
    }
    let db = app.db.lock().unwrap();
    let queue = &db.state.members[&main].queue;
    assert_eq!(queue.len(), 1);
    assert_eq!(queue[0].text, "new");
}

#[test]
fn recent_includes_the_active_desktop_prompt_but_never_a_queued_input() {
    let (_dir, app, bot, main) = fixture();
    app.edit(|w| {
        let a = w.member_mut(&main)?;
        for text in ["active desktop", "queued desktop"] {
            a.enqueue(
                text.into(),
                text.into(),
                text.into(),
                "user",
                String::new(),
                None,
            );
        }
        a.delivery("active desktop", "sending");
        Ok(())
    })
    .unwrap();
    pair(&app, &bot);
    receive(&app, &bot, msg(6, 0, "/recent"));
    let replies = flush(&app, &bot);
    assert!(
        replies
            .iter()
            .any(|(_, v)| text(v, "text").contains("active desktop"))
    );
    assert!(
        replies
            .iter()
            .all(|(_, v)| !text(v, "text").contains("queued desktop"))
    );
}

#[test]
fn revocation_discards_late_steer_rejections() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let turn = app
        .edit(|w| {
            let a = w.member_mut(&main)?;
            a.enqueue(
                "A".into(),
                "a".into(),
                "a".into(),
                "user",
                String::new(),
                None,
            );
            a.delivery("A", "sending");
            a.status = "running".into();
            a.effective_permission = Some(model::Permission::Ask);
            Ok(a.queue[0].clone())
        })
        .unwrap();
    receive(&app, &bot, msg(6, 0, "remote"));
    let guide = app
        .guidance(&main, &turn, model::Permission::Ask, true, false)
        .unwrap()
        .unwrap();
    app.telegram_api("telegram_disconnect", &json!({})).unwrap();
    app.edit(|w| {
        w.member_mut(&main)?.delivery(&guide.id, "deferred");
        w.finish(&main, &turn, "ok", "review", "");
        Ok(())
    })
    .unwrap();
    assert!(app.db.lock().unwrap().state.members[&main].queue.is_empty());
}

#[test]
fn old_paired_workspace_reopens_without_new_delivery_or_button_metadata() {
    let (dir, app, bot, main) = fixture();
    pair(&app, &bot);
    drop(app);
    let conn = Connection::open(database_path(dir.path())).unwrap();
    let raw: String = conn
        .query_row("SELECT body FROM workspace_meta WHERE id=1", [], |r| {
            r.get(0)
        })
        .unwrap();
    let mut state: Value = serde_json::from_str(&raw).unwrap();
    let topic = state["telegram"]["topics"][&main].as_object_mut().unwrap();
    for field in ["retry", "recent", "first_message"] {
        topic.remove(field);
    }
    state["telegram"]["controls"] = json!([{"key":"old","aid":main,"session":"a","expires":seconds()+60,
        "target":{"Task":{"id":"task","turn":"turn","revision":1}}}]);
    conn.execute(
        "UPDATE workspace_meta SET body=?1 WHERE id=1",
        [state.to_string()],
    )
    .unwrap();
    let w = storage::open(&conn, dir.path()).unwrap();
    assert!(w.telegram.unwrap().controls.is_empty());
}

#[test]
fn missing_topic_keeps_results_across_restart_and_does_not_block_other_agents() {
    let (dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let second = app
        .edit(|w| {
            let m = Member::new(w.members[&main].settings.clone());
            let id = m.id.clone();
            w.members.insert(id.clone(), m);
            Ok(id)
        })
        .unwrap();
    flush(&app, &bot);
    let sid = app
        .edit(|w| {
            let b = w.telegram.as_mut().unwrap();
            b.say(&second, "deliver later".into());
            b.say(&main, "still works".into());
            Ok(w.members[&second].session.clone())
        })
        .unwrap();
    for code in [0, 429, 503, 400] {
        *bot.fail_once.lock().unwrap() = Some(ApiError {
            code,
            retry_after: 3,
            message: "Telegram 话题已关闭或不存在".into(),
        });
        assert_eq!(outbox::deliver(&app, "gen", &bot).unwrap_err().code, code);
        let db = app.db.lock().unwrap();
        let b = db.state.telegram.as_ref().unwrap();
        assert_eq!(b.pending.len(), 2);
        assert_eq!(b.topics[&second].paused, code == 400);
    }
    drop(app);
    let app = open(&dir);
    let delivered = flush(&app, &bot);
    assert!(
        delivered
            .iter()
            .any(|(_, v)| v["text"] == "still works" && v["message_thread_id"].is_null())
    );
    assert!(!delivered.iter().any(|(_, v)| v["text"] == "deliver later"));
    app.telegram_api(
        "telegram_resume",
        &json!({"agentId":second,"sessionId":sid}),
    )
    .unwrap();
    let events = flush(&app, &bot);
    assert_eq!(
        events
            .iter()
            .filter(|(_, v)| v["text"] == "deliver later" && v["message_thread_id"] == 11)
            .count(),
        1
    );
}

#[test]
fn disconnect_preserves_desktop_guidance_on_a_queued_mobile_turn() {
    let (dir, app, bot, main) = fixture();
    let other = app
        .edit(|w| {
            let other = Member::new(w.members[&main].settings.clone());
            let id = other.id.clone();
            w.members.insert(id.clone(), other);
            w.member_mut(&main)?.permission = model::Permission::Ask;
            Ok(id)
        })
        .unwrap();
    pair(&app, &bot);
    receive(&app, &bot, msg(6, 0, "revoke this"));
    for (aid, mid) in [(&main, "desktop"), (&other, "local"), (&other, "follow")] {
        app.api(
            "chat",
            &json!({"agentId":aid,"id":mid,"text":"keep this","sendMode":"steer"}),
            None,
            None,
        )
        .unwrap();
    }
    app.edit(|w| {
        let a = w.member_mut(&main)?;
        assert_eq!(a.queue[1].parent, a.queue[0].id);
        assert_eq!(a.queue[1].status, "guiding");
        a.permission = model::Permission::Full;
        Ok(())
    })
    .unwrap();
    app.telegram_api("telegram_disconnect", &json!({})).unwrap();
    drop(app);
    let app = open(&dir);
    {
        let db = app.db.lock().unwrap();
        let a = &db.state.members[&main];
        assert_eq!(a.messages[0].status, "cancelled");
        assert_eq!(a.messages[1].status, "paused");
        assert_eq!(a.queue.len(), 1);
        assert_eq!(a.queue[0].status, "paused");
        let local = &db.state.members[&other].queue;
        assert_eq!(local[0].status, "queued");
        assert_eq!(local[1].parent, "local");
        assert_eq!(local[1].status, "guiding");
    }
    for _ in 0..2 {
        app.api(
            "resume_guidance",
            &json!({"agentId":main,"id":"desktop"}),
            None,
            None,
        )
        .unwrap();
    }
    let db = app.db.lock().unwrap();
    let a = &db.state.members[&main];
    assert_eq!(a.messages[1].status, "queued");
    assert_eq!(a.queue.len(), 1);
    let q = &a.queue[0];
    assert_eq!(q.id, "desktop");
    assert_eq!(q.text, "keep this");
    assert_eq!(q.status, "queued");
    assert!(q.parent.is_empty());
    assert_eq!(q.permission_cap, Some(model::Permission::Ask));
}

#[test]
fn disconnect_returns_private_guidance_to_the_senders_conversation() {
    let (dir, app, bot, main) = fixture();
    pair(&app, &bot);
    receive(&app, &bot, msg(6, 0, "revoke this"));
    let sender = app
        .edit(|w| {
            let other = Member::new(w.members[&main].settings.clone());
            let id = other.id.clone();
            w.members.insert(id.clone(), other);
            let result = w.agent_message(
                dir.path(),
                &id,
                &json!({"target_id":main,"text":"private","mode":"steer"}),
            )?;
            assert_eq!(result["delivery_status"], "guiding");
            Ok(id)
        })
        .unwrap();
    app.telegram_api("telegram_disconnect", &json!({})).unwrap();
    let db = app.db.lock().unwrap();
    let a = &db.state.members[&main];
    assert_eq!(a.queue.len(), 1);
    assert_eq!(a.queue[0].status, "queued");
    assert_eq!(a.exchange_sender(&a.queue[0]), Some(sender.as_str()));
}

#[test]
fn ask_only_pairing_requires_fresh_consent_without_replaying_old_inputs() {
    let (dir, app, bot, main) = fixture();
    pair(&app, &bot);
    receive(&app, &bot, msg(6, 0, "old mobile"));
    receive(&app, &bot, msg(7, 0, "/status"));
    drop(app);
    let conn = Connection::open(database_path(dir.path())).unwrap();
    conn.execute(
        "UPDATE workspace_meta SET body=json_remove(body,'$.telegram.desktop_permissions') WHERE id=1",
        [],
    ).unwrap();
    drop(conn);
    let app = open(&dir);
    let generation = {
        let db = app.db.lock().unwrap();
        let b = db.state.telegram.as_ref().unwrap();
        assert_eq!(b.bot_id, 95);
        assert_eq!(b.offset, 8);
        assert!(
            b.owner.is_none()
                && b.controls.is_empty()
                && b.topics.is_empty()
                && b.pending.is_empty()
        );
        assert_ne!(b.generation, "gen");
        assert!(db.state.members[&main].queue.is_empty());
        assert_eq!(db.state.members[&main].messages[0].status, "cancelled");
        b.generation.clone()
    };
    *app.telegram.live.lock().unwrap() = Live {
        generation: generation.clone(),
        code: "renew".into(),
        expires: seconds() + 60,
        ..Default::default()
    };
    inbox::receive(&app, &generation, &bot, &msg(8, 0, "not paired")).unwrap();
    assert_eq!(app.telegram_status()["state"], "pairing");
    inbox::receive(&app, &generation, &bot, &msg(9, 0, "/start renew")).unwrap();
    drop(app);
    let app = open(&dir);
    assert_eq!(app.telegram_status()["state"], "paired");
    assert!(app.db.lock().unwrap().state.members[&main].queue.is_empty());
}

#[path = "approval_tests.rs"]
mod approval_tests;

fn begin_progress(app: &App, main: &str, mid: &str) {
    app.edit(|w| {
        let a = w.member_mut(main)?;
        a.enqueue(
            mid.into(),
            "测试".into(),
            "测试".into(),
            "user",
            String::new(),
            None,
        );
        a.delivery(mid, "sending");
        a.status = "running".into();
        Ok(())
    })
    .unwrap();
}

#[test]
fn live_progress_edits_one_message_and_retires_stop_buttons() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    let (tx, rx) = mpsc::channel();
    app.controls.lock().unwrap().insert(main.clone(), tx);
    begin_progress(&app, &main, "watch");
    let first = flush(&app, &bot);
    let refresh = stop_button(&first, "刷新进度");
    let stop = stop_button(&first, "停止本轮");
    receive(&app, &bot, callback(6, 0, &refresh));
    assert!(
        flush(&app, &bot)
            .iter()
            .all(|(m, _)| m == "answerCallbackQuery")
    );
    app.edit(|w| {
        w.member_mut(&main)?.approvals.push(Approval {
            id: "ask".into(),
            status: "pending".into(),
            method: "confirm".into(),
            ..Default::default()
        });
        Ok(())
    })
    .unwrap();
    let waiting = flush(&app, &bot);
    assert!(waiting.iter().any(|(m, x)| {
        m == "editMessageText"
            && x["message_id"] == 707
            && text(x, "text").contains("等待你确认")
            && !x["reply_markup"]["inline_keyboard"]
                .as_array()
                .unwrap()
                .is_empty()
    }));
    let stop2 = stop_button(&waiting, "停止本轮");
    receive(&app, &bot, callback(7, 0, &stop2));
    let stopping = flush(&app, &bot);
    assert!(stopping.iter().any(|(m, x)| m == "editMessageText"
        && text(x, "text").contains("正在停止")
        && !x.to_string().contains("停止本轮")));
    receive(&app, &bot, callback(8, 0, &stop));
    assert!(matches!(rx.try_recv(),Ok(runtime::Control::Stop(mid)) if mid=="watch"));
    assert!(rx.try_recv().is_err());
    app.edit(|w| {
        let turn = w.members[&main].queue[0].clone();
        w.finish(&main, &turn, "", "cancelled", "执行已停止");
        Ok(())
    })
    .unwrap();
    let end = flush(&app, &bot);
    assert!(!end.iter().any(|(m, _)| m == "sendMessage"));
    assert!(end.iter().any(|(m, x)| m == "editMessageText"
        && x["message_id"] == 707
        && text(x, "text").contains("已停止")
        && x["reply_markup"]["inline_keyboard"] == json!([])));
}

#[test]
fn late_progress_receipt_updates_the_right_turn_and_never_revives_old_buttons() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    begin_progress(&app, &main, "A");
    let snapshot = || {
        let db = app.db.lock().unwrap();
        let t = &db.state.telegram.as_ref().unwrap().topics[&main];
        (t.session.clone(), t.progress.clone().unwrap())
    };
    let (session, first) = snapshot();
    app.edit(|w| {
        let q = w.members[&main].queue[0].clone();
        w.finish(&main, &q, "完成 A", "review", "");
        Ok(())
    })
    .unwrap();
    begin_progress(&app, &main, "B");
    app.edit(|w| {
        w.telegram.as_mut().unwrap().progress_sent(
            &main,
            &session,
            0,
            first,
            &Ok(json!({"message_id":997})),
        );
        Ok(())
    })
    .unwrap();
    let events = flush(&app, &bot);
    assert!(events.iter().any(|(m, x)| m == "editMessageText"
        && x["message_id"] == 997
        && x["reply_markup"]["inline_keyboard"] == json!([])));
    assert!(
        events
            .iter()
            .any(|(m, x)| m == "sendMessage" && x.to_string().contains("停止本轮"))
    );
    assert!(
        !events
            .iter()
            .any(|(_, x)| x["message_id"] == 997 && x.to_string().contains("停止本轮"))
    );
    let (_, old) = snapshot();
    app.edit(|w| {
        w.member_mut(&main)?.begin_stop("B");
        Ok(())
    })
    .unwrap();
    app.edit(|w| {
        w.telegram
            .as_mut()
            .unwrap()
            .progress_sent(&main, &session, 0, old, &Ok(json!(true)));
        Ok(())
    })
    .unwrap();
    let events = flush(&app, &bot);
    assert!(events.iter().any(|(m, x)| m == "editMessageText"
        && x["message_id"] == 707
        && text(x, "text").contains("正在停止")));
}

#[test]
fn active_progress_survives_a_rate_limit_and_replaces_a_deleted_message_once() {
    let (_dir, app, bot, main) = fixture();
    pair(&app, &bot);
    begin_progress(&app, &main, "A");
    flush(&app, &bot);
    app.edit(|w| {
        w.member_mut(&main)?.begin_stop("A");
        Ok(())
    })
    .unwrap();
    for code in [429, 503, 400] {
        *bot.fail_once.lock().unwrap() = Some(ApiError {
            code,
            retry_after: 1,
            message: "Telegram 消息已删除或不可编辑".into(),
        });
        assert_eq!(outbox::deliver(&app, "gen", &bot).unwrap_err().code, code);
        assert!(
            !app.db
                .lock()
                .unwrap()
                .state
                .telegram
                .as_ref()
                .unwrap()
                .topics[&main]
                .paused
        );
    }
    let events = flush(&app, &bot);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].0, "sendMessage");
    assert!(text(&events[0].1, "text").contains("正在停止"));
    assert!(!events[0].1.to_string().contains("停止本轮"));
}

#[test]
fn restart_closes_a_running_progress_message_instead_of_replaying_its_keyboard() {
    let (dir, app, bot, main) = fixture();
    pair(&app, &bot);
    begin_progress(&app, &main, "interrupt");
    let stop = stop_button(&flush(&app, &bot), "停止本轮");
    drop(app);
    let app = open(&dir);
    let events = flush(&app, &bot);
    assert!(events.iter().any(|(m, x)| m == "editMessageText"
        && x["message_id"] == 707
        && text(x, "text").contains("本轮未完成")));
    assert!(!format!("{events:?}").contains("停止本轮"));
    receive(&app, &bot, callback(7, 0, &stop));
    assert!(
        flush(&app, &bot)
            .iter()
            .any(|(m, x)| m == "answerCallbackQuery" && text(x, "text").contains("过期"))
    );
}
