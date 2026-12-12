use super::*;
use jiff::{Timestamp, civil::Time, tz::TimeZone};
use model::Permission;

#[derive(Clone, Serialize, Deserialize)]
pub struct ScheduledRoutine {
    pub plan: Routine,
    ceiling: Permission,
    next_due: i64,
}

fn clock_time(time: &str) -> Result<Time, String> {
    let error = "时间应为 24 小时制 HH:MM";
    let (hour, minute) = time.split_once(':').ok_or(error)?;
    if [hour, minute]
        .iter()
        .any(|n| n.len() != 2 || !n.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(error.into());
    }
    Time::new(
        hour.parse().map_err(|_| error)?,
        minute.parse().map_err(|_| error)?,
        0,
        0,
    )
    .map_err(|_| error.into())
}

fn next_due(plan: &Routine, now: Timestamp) -> Result<i64, String> {
    let zone = TimeZone::get(&plan.timezone).map_err(|_| "无法读取计划的时区")?;
    let time = clock_time(&plan.time)?;
    let mut date = now.to_zoned(zone.clone()).date();
    for _ in 0..=7 {
        let weekday = date.weekday().to_monday_one_offset() as u32;
        if plan.frequency == "daily" || plan.weekdays.contains(&weekday) {
            // On a clock change use the earlier fold, or move forward by the gap.
            let candidate = zone
                .to_zoned(date.to_datetime(time))
                .map_err(|e| e.to_string())?
                .timestamp();
            if candidate > now {
                return Ok(candidate.as_second());
            }
        }
        date = date.tomorrow().map_err(|e| e.to_string())?;
    }
    Err("找不到下次计划时间".into())
}

impl Member {
    pub fn create_routine(
        &mut self,
        args: &Value,
        ceiling: Permission,
        now: Timestamp,
    ) -> Result<Value, String> {
        let title = required(args, "title")?;
        let prompt = required(args, "prompt")?;
        let frequency = required(args, "frequency")?;
        let time = required(args, "time")?;
        let mut weekdays: Vec<u32> = match args.get("weekdays") {
            Some(value) => {
                serde_json::from_value(value.clone()).map_err(|_| "weekdays 须为星期数字数组")?
            }
            None => vec![],
        };
        weekdays.sort_unstable();
        weekdays.dedup();
        match frequency.as_str() {
            "daily" if weekdays.is_empty() => (),
            "weekly" if !weekdays.is_empty() && weekdays.iter().all(|d| (1..=7).contains(d)) => (),
            "daily" => return Err("每天执行的计划不应指定星期".into()),
            "weekly" => return Err("每周计划需要指定星期，1 代表周一，7 代表周日".into()),
            _ => return Err("计划频率须为 daily 或 weekly".into()),
        }
        let zone = match args.get("timezone") {
            Some(value) => TimeZone::get(value.as_str().ok_or("时区须为 IANA 名称")?)
                .map_err(|_| "未知时区，请使用 Asia/Shanghai 等 IANA 名称")?,
            None => TimeZone::try_system().map_err(|_| "无法读取本机时区，请指定 IANA 时区")?,
        };
        let timezone = zone
            .iana_name()
            .ok_or("无法识别本机 IANA 时区，请指定时区")?
            .to_owned();
        if let Some(existing) = self.routines.iter().map(|r| &r.plan).find(|r| {
            r.title == title
                && r.prompt == prompt
                && r.frequency == frequency
                && r.time == time
                && r.weekdays == weekdays
                && r.timezone == timezone
        }) {
            return Ok(json!(existing));
        }
        let plan = Routine {
            id: id(),
            title,
            prompt,
            frequency,
            time,
            weekdays,
            timezone,
            enabled: true,
        };
        let due = next_due(&plan, now)?;
        let result = json!(&plan);
        self.routines.push(ScheduledRoutine {
            plan,
            ceiling,
            next_due: due,
        });
        Ok(result)
    }

    pub fn set_routine_enabled(
        &mut self,
        args: &Value,
        ceiling: Permission,
        now: Timestamp,
    ) -> Result<Value, String> {
        let rid = required(args, "id")?;
        let enabled = args["enabled"].as_bool().ok_or("enabled 须为布尔值")?;
        let routine = self
            .routines
            .iter_mut()
            .find(|r| r.plan.id == rid)
            .ok_or("找不到当前 Agent 的例行任务")?;
        if enabled && !routine.plan.enabled {
            // Keep the cursor ahead of previously admitted occurrences after a clock reset.
            routine.next_due = routine.next_due.max(next_due(&routine.plan, now)?);
            routine.ceiling = routine.ceiling.min(ceiling);
        }
        routine.plan.enabled = enabled;
        Ok(json!(&routine.plan))
    }

    fn enqueue_routine(&mut self, rid: &str, now: Timestamp) -> Result<bool, String> {
        if self.setup() != "ready" {
            return Ok(false);
        }
        let Some(r) = self
            .routines
            .iter_mut()
            .find(|r| r.plan.id == rid && r.plan.enabled && r.next_due <= now.as_second())
        else {
            return Ok(false);
        };
        let mid = format!("routine:{}:{}", r.plan.id, r.next_due);
        let prompt = r.plan.prompt.clone();
        let visible = format!("例行任务 · {}\n{}", r.plan.title, prompt);
        let cap = r.ceiling.min(self.permission);
        // The cursor and input are committed in the same workspace transaction.
        // Coalesce missed occurrences into one run after a sleep or restart.
        r.next_due = next_due(&r.plan, now)?;
        self.enqueue(mid, prompt, visible, "agent", String::new(), None);
        self.queue.last_mut().unwrap().permission_cap = Some(cap);
        Ok(true)
    }
}

pub fn start(app: App) {
    std::thread::spawn(move || {
        loop {
            let now = Timestamp::now();
            let due = {
                let db = app.db.lock().unwrap();
                db.state
                    .members
                    .values()
                    .filter(|a| a.setup() == "ready")
                    .flat_map(|a| {
                        a.routines
                            .iter()
                            .filter(|r| r.plan.enabled && r.next_due <= now.as_second())
                            .map(|r| (a.id.clone(), r.plan.id.clone()))
                    })
                    .collect::<Vec<_>>()
            };
            for (aid, rid) in due {
                match app.edit(|w| w.member_mut(&aid)?.enqueue_routine(&rid, now)) {
                    Ok(true) => app.wake_pending(),
                    Ok(false) => (),
                    Err(error) => eprintln!("例行任务 {rid} 入队失败：{error}"),
                }
            }
            std::thread::sleep(Duration::from_secs(5));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn instant(s: &str) -> Timestamp {
        s.parse().unwrap()
    }

    fn member() -> Member {
        Member::new(Settings {
            kernel: "pi".into(),
            ..Default::default()
        })
    }

    fn daily() -> Value {
        json!({"title":"回顾","prompt":"查看我的事项","frequency":"daily","time":"09:10","timezone":"Asia/Shanghai"})
    }

    #[test]
    fn validates_schedule_and_coalesces_creation_retries() {
        let now = instant("2025-04-05T12:00:00Z");
        let mut agent = member();
        for (field, value) in [
            ("time", json!("9:10")),
            ("time", json!("24:00")),
            ("time", json!("08:60")),
            ("frequency", json!("monthly")),
            ("frequency", json!("weekly")),
            ("weekdays", json!([1])),
            ("timezone", json!("Asia/Missing")),
        ] {
            let mut args = daily();
            args[field] = value;
            assert!(agent.create_routine(&args, Permission::Ask, now).is_err());
        }
        let mut args = daily();
        args["frequency"] = json!("weekly");
        args["weekdays"] = json!([5, 1, 1]);
        let result = agent.create_routine(&args, Permission::Ask, now).unwrap();
        assert_eq!(result["weekdays"], json!([1, 5]));
        assert_eq!(
            agent.routines[0].next_due,
            instant("2025-04-07T01:10:00Z").as_second()
        );
        assert_eq!(
            agent.create_routine(&args, Permission::Full, now).unwrap(),
            result
        );
        assert_eq!(agent.routines.len(), 1);
    }

    #[test]
    fn one_input_survives_restart_with_its_original_permission_ceiling() {
        let mut w = Workspace::new(std::path::Path::new("/tmp"));
        let aid = w.main.clone();
        let agent = w.member_mut(&aid).unwrap();
        agent.settings.kernel = "pi".into();
        agent.permission = Permission::Full;
        let created = instant("2025-04-05T01:09:59Z");
        let rid = text(
            &agent
                .create_routine(&daily(), Permission::Ask, created)
                .unwrap(),
            "id",
        );
        assert!(!agent.enqueue_routine(&rid, created).unwrap());
        let due = instant("2025-04-08T12:00:00Z");
        assert!(agent.enqueue_routine(&rid, due).unwrap());
        let mid = agent.queue[0].id.clone();
        assert!(agent.queue[0].permission_cap == Some(Permission::Ask));
        for _ in 0..2 {
            w = serde_json::from_str(&serde_json::to_string(&w).unwrap()).unwrap();
            w.recover();
            let agent = w.member_mut(&aid).unwrap();
            assert!(!agent.enqueue_routine(&rid, due).unwrap());
            assert_eq!(agent.queue.len(), 1);
            assert_eq!(agent.queue[0].id, mid);
            assert_eq!(
                agent.routines[0].next_due,
                instant("2025-04-09T01:10:00Z").as_second()
            );
        }
        let agent = w.member_mut(&aid).unwrap();
        agent.queue[0].status = "sending".into();
        w.recover();
        let agent = w.member_mut(&aid).unwrap();
        assert!(agent.queue.is_empty());
        assert!(!agent.enqueue_routine(&rid, due).unwrap());
        assert_eq!(agent.messages[0].status, "interrupted");
    }

    #[test]
    fn resuming_skips_paused_occurrences_and_honors_a_lowered_permission() {
        let now = instant("2025-04-05T01:09:00Z");
        let mut agent = member();
        agent.permission = Permission::Full;
        let rid = text(
            &agent
                .create_routine(&daily(), Permission::Full, now)
                .unwrap(),
            "id",
        );
        agent
            .set_routine_enabled(&json!({"id":rid,"enabled":false}), Permission::Full, now)
            .unwrap();
        let later = instant("2025-04-06T04:00:00Z");
        assert!(!agent.enqueue_routine(&rid, later).unwrap());
        agent
            .set_routine_enabled(&json!({"id":rid,"enabled":true}), Permission::Full, later)
            .unwrap();
        assert!(!agent.enqueue_routine(&rid, later).unwrap());
        agent.permission = Permission::Auto;
        assert!(
            agent
                .enqueue_routine(&rid, instant("2025-04-07T01:10:00Z"))
                .unwrap()
        );
        assert!(agent.queue[0].permission_cap == Some(Permission::Auto));
    }

    #[test]
    fn new_york_spring_gap_shifts_forward_and_autumn_fold_runs_once() {
        let mut agent = member();
        let mut args = daily();
        args["timezone"] = json!("America/New_York");
        args["time"] = json!("02:30");
        agent
            .create_routine(&args, Permission::Ask, instant("2025-03-09T05:00:00Z"))
            .unwrap();
        assert_eq!(
            agent.routines[0].next_due,
            instant("2025-03-09T07:30:00Z").as_second()
        );
        args["time"] = json!("01:30");
        let rid = text(
            &agent
                .create_routine(&args, Permission::Ask, instant("2025-11-02T04:00:00Z"))
                .unwrap(),
            "id",
        );
        assert!(
            agent
                .enqueue_routine(&rid, instant("2025-11-02T05:30:00Z"))
                .unwrap()
        );
        assert!(
            !agent
                .enqueue_routine(&rid, instant("2025-11-02T06:30:00Z"))
                .unwrap()
        );
        assert_eq!(
            agent.routines[1].next_due,
            instant("2025-11-03T06:30:00Z").as_second()
        );
    }
}
