use super::*;
use std::process::Command;

static SYNC: Mutex<()> = Mutex::new(());

fn helper() -> Option<PathBuf> {
    let bin = std::env::current_exe().ok()?.parent()?.to_owned();
    [bin.clone(), bin.parent()?.join("Helpers")]
        .into_iter()
        .map(|p| p.join("Tidepool Reminders.app"))
        .find(|p| p.is_dir())
}

fn run(root: &std::path::Path, batch: Value) -> Option<Value> {
    let helper = helper()?;
    let path = root.join(format!("notifications-{}", id()));
    let status = path.with_extension("status");
    fs::write(&path, batch.to_string()).ok()?;
    let launched = Command::new("/usr/bin/open")
        .args(["-g", "-n"])
        .arg(helper)
        .arg("--args")
        .arg(&path)
        .status()
        .is_ok_and(|v| v.success());
    let mut result = None;
    if launched {
        for _ in 0..60 {
            if let Ok(bytes) = fs::read(&status) {
                result = serde_json::from_slice(&bytes).ok();
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    let _ = fs::remove_file(path);
    let _ = fs::remove_file(status);
    result
}

impl App {
    pub fn notify_result(&self, aid: &str, mid: &str) {
        let Some((rid, due)) = mid.strip_prefix("routine:").and_then(|s| s.split_once(':')) else {
            return;
        };
        let body = {
            let db = self.db.lock().unwrap();
            let Some(r) = db
                .state
                .members
                .get(aid)
                .and_then(|a| a.routines.iter().find(|r| r.plan.id == rid))
            else {
                return;
            };
            format!(
                "{} · {}",
                r.plan.title,
                r.plan.last_result.chars().take(160).collect::<String>()
            )
        };
        run(
            &self.root,
            json!({"home":self.root,"plans":[{"agent":aid,"id":rid,"due":due.parse::<i64>().unwrap_or_default(),"active":true,"body":body}]}),
        );
    }

    pub fn notification_status(&self) -> String {
        run(&self.root, json!({"home":self.root,"plans":[]}))
            .and_then(|v| v["permission"].as_str().map(String::from))
            .unwrap_or_else(|| "unavailable".into())
    }

    pub fn reconcile(&self) -> Result<(), String> {
        if helper().is_none() {
            return Ok(());
        }
        let _guard = SYNC.lock().unwrap();
        let plans = {
            let db = self.db.lock().unwrap();
            db.state.members.values().flat_map(|a|a.routines.iter().filter(|r|r.plan.notification=="removing").map(|r|{
                json!({"id":r.plan.id,"agent":a.id,"version":r.plan.version,"active":false,"due":r.next_due,"body":"","previous":r.plan.notification})
            })).collect::<Vec<_>>()
        };
        if plans.is_empty() {
            return Ok(());
        }
        let result =
            run(&self.root, json!({"home":self.root,"plans":plans})).unwrap_or(Value::Null);
        let changes = plans
            .iter()
            .filter_map(|plan| {
                let rid = plan["id"].as_str()?;
                let state = result[rid].as_str()?;
                matches!(state, "removed" | "already_delivered").then_some((plan, rid, state))
            })
            .collect::<Vec<_>>();
        if changes.is_empty() {
            return Ok(());
        }
        self.edit(|w| {
            for (plan, rid, state) in changes {
                let member = w.member_mut(&text(plan, "agent"))?;
                if let Some(r) = member
                    .routines
                    .iter_mut()
                    .find(|r| r.plan.id == rid && r.plan.version == plan["version"])
                {
                    r.plan.notification = state.into();
                    if state == "already_delivered" && r.plan.enabled {
                        r.plan.last_result = "此轮旧系统通知已投递，未重复执行".into();
                        if r.plan.frequency == "once" {
                            r.plan.enabled = false;
                            r.plan.state = "completed".into();
                        } else {
                            r.next_due = routines::next_due(&r.plan, jiff::Timestamp::now())?;
                        }
                        r.plan.version += 1;
                    }
                }
            }
            Ok(())
        })
    }

    pub fn synced(&self, mut receipt: Value) -> Result<Value, String> {
        if receipt["notification"] == "removing" {
            self.reconcile()?;
            let db = self.db.lock().unwrap();
            let member = db.state.member(&text(&receipt, "agent_id"))?;
            if let Some(r) = member.routines.iter().find(|r| r.plan.id == receipt["id"]) {
                receipt = json!(r.view(member));
            }
        }
        Ok(receipt)
    }
}
