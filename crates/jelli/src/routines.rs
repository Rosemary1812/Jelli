use super::*;
use jiff::{Timestamp, civil::Time, tz::TimeZone};
use model::Permission;

#[derive(Clone, Serialize, Deserialize)]
pub struct ScheduledRoutine {
    pub plan: Routine,
    ceiling: Permission,
    pub next_due: i64,
    #[serde(default)]
    pub errors: std::collections::BTreeMap<String, String>,
}

impl ScheduledRoutine {
    pub fn view(&self, owner: &Member) -> Routine {
        let mut plan = self.plan.clone();
        plan.agent_id = owner.id.clone();
        plan.agent_name = owner.settings.name.clone();
        plan.version = plan.version.max(1);
        if plan.state.is_empty() {
            plan.state = if plan.enabled { "active" } else { "paused" }.into();
        }
        // Keep the original local date available to the reschedule editor while paused.
        if plan.enabled || (plan.frequency == "once" && plan.state == "paused") {
            if let (Ok(at), Ok(zone)) = (
                Timestamp::from_second(self.next_due),
                TimeZone::get(&plan.timezone),
            ) {
                plan.next_at = at
                    .to_zoned(zone)
                    .to_string()
                    .split('[')
                    .next()
                    .unwrap()
                    .into();
            }
        } else {
            plan.next_at.clear();
        }
        let prefix = format!("routine:{}:", plan.id);
        if plan.state == "completed"
            && owner
                .queue
                .iter()
                .any(|q| q.id.starts_with(&prefix) && q.status == "queued")
        {
            plan.state = "queued".into();
        }
        plan.history = owner
            .messages
            .iter()
            .rev()
            .filter(|m| m.id.starts_with(&prefix))
            .map(|m| {
                format!(
                    "{} · {} {}",
                    m.at,
                    m.status,
                    self.errors.get(&m.id).cloned().unwrap_or_default()
                )
            })
            .collect();
        plan
    }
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

pub(super) fn next_due(plan: &Routine, now: Timestamp) -> Result<i64, String> {
    let zone = TimeZone::get(&plan.timezone).map_err(|_| "无法读取计划的时区")?;
    if plan.frequency == "once" {
        let at = plan
            .time
            .parse::<Timestamp>()
            .map_err(|_| "请提供带时区偏移的时间")?;
        if at.as_second() <= now.as_second() {
            return Err("时间必须在未来".into());
        }
        return Ok(at.as_second());
    }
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
    pub fn migrate_routines(&mut self) {
        for r in &mut self.routines {
            let p = &mut r.plan;
            if !p.mode.is_empty() {
                continue;
            }
            p.mode = "heartbeat".into();
            p.target_id = self.session.clone();
            p.original_request = p.prompt.clone();
            if p.legacy_action == "remind" {
                p.prompt = format!("请现在简短提醒用户：{}", p.original_request);
                p.notification = "removing".into();
            }
            p.legacy_action.clear();
        }
    }

    fn parse_schedule(
        args: &Value,
        ceiling: Permission,
        now: Timestamp,
    ) -> Result<ScheduledRoutine, String> {
        let title = required(args, "title")?;
        required(args, "prompt")?;
        let prompt = text(args, "prompt");
        let frequency = required(args, "frequency")?;
        if args.get("action").is_some() {
            return Err("请使用 prompt 和 mode".into());
        }
        let mode = args
            .get("mode")
            .map_or(Some("heartbeat"), Value::as_str)
            .filter(|v| matches!(*v, "heartbeat" | "standalone"))
            .ok_or("无效执行方式")?
            .to_owned();
        let time = if let Some(delay) = args.get("in_seconds") {
            if frequency != "once" || args.get("time").is_some() {
                return Err("相对时间仅用于一次性计划，不能同时指定 time".into());
            }
            let seconds = delay
                .as_i64()
                .filter(|v| *v > 0)
                .ok_or("延时须为正整数秒")?;
            Timestamp::from_second(now.as_second().checked_add(seconds).ok_or("时间溢出")?)
                .map_err(|e| e.to_string())?
                .to_string()
        } else {
            required(args, "time")?
        };
        let mut weekdays: Vec<u32> = match args.get("weekdays") {
            Some(value) => {
                serde_json::from_value(value.clone()).map_err(|_| "weekdays 须为星期数字数组")?
            }
            None => vec![],
        };
        weekdays.sort_unstable();
        weekdays.dedup();
        match frequency.as_str() {
            "once" | "daily" if weekdays.is_empty() => (),
            "weekly" if !weekdays.is_empty() && weekdays.iter().all(|d| (1..=7).contains(d)) => (),
            "daily" => return Err("每天执行的计划不应指定星期".into()),
            "weekly" => return Err("每周计划需要指定星期，1 代表周一，7 代表周日".into()),
            _ => return Err("计划频率须为 once、daily 或 weekly".into()),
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
        let plan = Routine {
            id: id(),
            title,
            prompt,
            frequency,
            time,
            weekdays,
            timezone,
            enabled: true,
            version: 1,
            notification: "none".into(),
            mode,
            ..Default::default()
        };
        let due = next_due(&plan, now)?;

        Ok(ScheduledRoutine {
            plan,
            ceiling,
            next_due: due,
            errors: Default::default(),
        })
    }

    #[cfg(test)]
    pub fn create_routine(
        &mut self,
        args: &Value,
        ceiling: Permission,
        now: Timestamp,
    ) -> Result<Value, String> {
        self.create_from_message(args, ceiling, now, None)
    }

    pub fn create_from_message(
        &mut self,
        args: &Value,
        ceiling: Permission,
        now: Timestamp,
        source: Option<&Message>,
    ) -> Result<Value, String> {
        let mut new = Self::parse_schedule(args, ceiling, now)?;
        new.plan.target_id = self.session.clone();
        if let Some(m) = source {
            new.plan.source_id = m.id.clone();
            new.plan.original_request = m.text.clone();
        } else {
            new.plan.original_request = args["original_request"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&new.plan.prompt)
                .to_owned();
        }
        let plan = &new.plan;
        if let Some(existing) = self.routines.iter().find(|r| {
            let old = &r.plan;
            old.target_id == plan.target_id
                && old.mode == plan.mode
                && !matches!(old.state.as_str(), "completed" | "cancelled")
                && old.title == plan.title
                && old.prompt == plan.prompt
                && old.frequency == plan.frequency
                && (old.time == plan.time
                    || (args.get("in_seconds").is_some()
                        && !plan.source_id.is_empty()
                        && old.source_id == plan.source_id))
                && old.timezone == plan.timezone
                && old.weekdays == plan.weekdays
        }) {
            if !existing.plan.enabled {
                return Err(format!("同一计划已暂停，请恢复 {}", existing.plan.id));
            }
            return Ok(json!(existing.view(self)));
        }
        self.routines.push(new);
        Ok(json!(self.routines.last().unwrap().view(self)))
    }

    pub fn change_routine(
        &mut self,
        args: &Value,
        ceiling: Permission,
        now: Timestamp,
        cancel: bool,
    ) -> Result<Value, String> {
        let rid = required(args, "id")?;
        let idx = self
            .routines
            .iter()
            .position(|r| r.plan.id == rid)
            .ok_or("计划不存在")?;
        let old = self.routines[idx].view(self);
        if args["version"] != old.version {
            return Err("版本冲突，请刷新计划".into());
        }
        if !(matches!(old.state.as_str(), "active" | "paused") || cancel && old.state == "queued") {
            return Err("计划已结束".into());
        }
        if cancel {
            let plan = &mut self.routines[idx].plan;
            plan.state = "cancelled".into();
            plan.enabled = false;
            plan.version = old.version + 1;
        } else {
            let mut data = json!(old);
            if args.get("in_seconds").is_some() {
                data.as_object_mut().unwrap().remove("time");
            }
            for (k, v) in args.as_object().ok_or("参数错误")? {
                data[k] = v.clone();
            }
            if let Some(local) = args.get("local_time") {
                if old.frequency != "once" {
                    return Err("仅一次性计划支持改期".into());
                }
                let dt = local
                    .as_str()
                    .ok_or("日期无效")?
                    .parse::<jiff::civil::DateTime>()
                    .map_err(|_| "请使用 YYYY-MM-DD HH:MM")?;
                let zone = TimeZone::get(&old.timezone).map_err(|_| "计划时区无效")?;
                data["time"] = json!(
                    zone.to_zoned(dt)
                        .map_err(|e| e.to_string())?
                        .timestamp()
                        .to_string()
                );
            }
            let mut updated = Self::parse_schedule(&data, ceiling, now)?;
            if !old.enabled && old.frequency != "once" && updated.plan.frequency == "once" {
                return Err("请先恢复已暂停的计划".into());
            }
            updated.plan.original_request = old.original_request;
            updated.plan.target_id = old.target_id;
            updated.plan.source_id = old.source_id;
            updated.plan.last_result = old.last_result;
            updated.plan.notification = old.notification;
            updated.plan.id = rid.clone();
            updated.plan.version = old.version + 1;
            updated.plan.enabled = old.enabled;
            updated.ceiling = updated.ceiling.min(self.routines[idx].ceiling);
            updated.errors = std::mem::take(&mut self.routines[idx].errors);
            self.routines[idx] = updated;
        }
        self.withdraw_queued(&rid);
        Ok(json!(self.routines[idx].view(self)))
    }

    fn withdraw_queued(&mut self, rid: &str) {
        let prefix = format!("routine:{rid}:");
        self.queue.retain(|q| {
            if q.status != "queued" || !q.id.starts_with(&prefix) {
                return true;
            }
            if let Some(m) = self.messages.by_id_mut(&q.id) {
                m.status = "cancelled".into()
            }
            false
        });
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
        if matches!(routine.plan.state.as_str(), "completed" | "cancelled") {
            return Err("此计划不能切换".into());
        }
        if let Some(v) = args.get("version")
            && *v != routine.plan.version.max(1)
        {
            return Err("版本冲突，请刷新计划".into());
        }
        if enabled && !routine.plan.enabled {
            if routine.plan.frequency == "once" && routine.next_due <= now.as_second() {
                return Err("原定时间已过，请先修改时间再启用".into());
            }
            // Keep the cursor ahead of previously admitted occurrences after a clock reset.
            routine.next_due = routine.next_due.max(next_due(&routine.plan, now)?);
            routine.ceiling = routine.ceiling.min(ceiling);
        }
        if enabled && routine.plan.target_id != self.session {
            return Err("原对话不存在".into());
        }
        routine.plan.enabled = enabled;
        routine.plan.version = routine.plan.version.max(1) + 1;
        if !enabled {
            self.withdraw_queued(&rid);
        }
        Ok(json!(
            self.routines
                .iter()
                .find(|r| r.plan.id == rid)
                .unwrap()
                .view(self)
        ))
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
        let late = now.as_second() - r.next_due;
        if r.plan.target_id != self.session {
            r.plan.enabled = false;
            r.plan.state = "paused".into();
            r.plan.last_result = "原对话不存在，已暂停".into();
            r.plan.version += 1;
            return Ok(false);
        }
        let standalone = r.plan.mode == "standalone";
        let local = now.to_zoned(TimeZone::get(&r.plan.timezone).map_err(|_| "未知计划时区")?);
        let prompt = format!(
            "【自动化到点事件 · {} · {}】直接执行下列已登记指令，不要再次安排、复述内部指令或扩大授权。只汇报结果或具体障碍。\n{}",
            r.plan.timezone, local, r.plan.prompt
        );
        let cap = r.ceiling.min(self.permission);
        // The cursor and input are committed in the same workspace transaction.
        if r.plan.frequency == "once" {
            r.plan.enabled = false;
            r.plan.state = "completed".into();
        } else {
            r.next_due = next_due(&r.plan, now)?;
        }
        r.plan.version = r.plan.version.max(1) + 1;
        if self.messages.iter().any(|m| m.id == mid) {
            return Ok(false);
        }
        if late
            > if r.plan.frequency == "once" {
                86400
            } else {
                60
            }
        {
            r.plan.last_result = "已错过有效时间，跳过本次执行".into();
            self.messages.push(Message {
                id: mid,
                role: "agent".into(),
                text: String::new(),
                at: now.as_second().to_string(),
                status: "skipped".into(),
                ..Default::default()
            });
            return Ok(false);
        }
        self.enqueue(mid, prompt, String::new(), "agent", String::new(), None);
        let q = self.queue.last_mut().unwrap();
        q.permission_cap = Some(cap);
        if standalone {
            q.standalone = true;
            q.engine = Some(model::EngineBinding {
                settings: self.settings.clone(),
                session: id(),
            });
        }
        Ok(true)
    }
}

pub fn start(app: App) -> std::io::Result<()> {
    std::thread::Builder::new().spawn(move || {
        // Retire legacy timers before admitting overdue occurrences.
        if let Err(error) = app.reconcile() {
            eprintln!("清理旧通知失败：{error}");
        }
        let mut poll = 1;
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
            let sync = !due.is_empty() || poll == 0;
            poll = (poll + 1) % 300;
            for (aid, rid) in due {
                match app.edit(|w| w.member_mut(&aid)?.enqueue_routine(&rid, now)) {
                    Ok(true) => app.wake_pending(),
                    Ok(false) => (),
                    Err(error) => eprintln!("例行任务 {rid} 入队失败：{error}"),
                }
            }
            if sync && let Err(e) = app.reconcile() {
                eprintln!("通知同步失败：{e}");
            }
            std::thread::sleep(Duration::from_secs(1));
        }
    })?;
    Ok(())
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

    #[test]
    fn paused_one_shot_survives_restart_and_requires_rescheduling_after_its_due_time() {
        let now = instant("2026-12-15T15:43:00+08:00");
        let due = instant("2026-12-15T16:13:00+08:00");
        let mut a = member();
        let plan = a.create_routine(
            &json!({"title":"晒衣服","prompt":"晒衣服","frequency":"once","in_seconds":1800,"timezone":"Asia/Shanghai"}),
            Permission::Ask, now,
        ).unwrap();
        let rid = text(&plan, "id");
        let toggle =
            |enabled: bool, version: u32| json!({"id":rid, "enabled":enabled, "version":version});
        a.set_routine_enabled(&toggle(false, 1), Permission::Ask, now)
            .unwrap();
        a = serde_json::from_value(json!(a)).unwrap();
        let paused = a.routines[0].view(&a);
        assert_eq!(paused.state, "paused");
        assert_eq!(paused.next_at, plan["next_at"]);
        assert!(
            a.set_routine_enabled(&toggle(true, 1), Permission::Ask, now)
                .is_err()
        );
        assert!(!a.enqueue_routine(&rid, due).unwrap());
        assert!(a.queue.is_empty() && a.messages.is_empty());
        assert!(
            a.set_routine_enabled(&toggle(true, 2), Permission::Ask, due)
                .unwrap_err()
                .contains("修改时间")
        );
        let changed = a
            .change_routine(
                &json!({"id":rid, "version":2, "local_time":"2026-12-15 16:30"}),
                Permission::Ask,
                due,
                false,
            )
            .unwrap();
        assert_eq!(changed["state"], "paused");
        assert_eq!(changed["next_at"], "2026-12-15T16:30:00+08:00");
        let resumed = a
            .set_routine_enabled(&toggle(true, 3), Permission::Ask, due)
            .unwrap();
        assert_eq!(resumed["state"], "active");
        assert_eq!(resumed["next_at"], changed["next_at"]);
        assert_eq!(resumed["notification"], "none");
        let later = instant("2026-12-15T16:30:00+08:00");
        assert!(a.enqueue_routine(&rid, later).unwrap());
        assert_eq!(a.routines[0].view(&a).state, "queued");
        assert!(
            a.set_routine_enabled(&toggle(false, 5), Permission::Ask, later)
                .is_err()
        );
        assert_eq!(a.queue.len(), 1);
        a.queue.clear();
        assert_eq!(a.routines[0].view(&a).state, "completed");
        assert!(
            a.set_routine_enabled(&toggle(true, 5), Permission::Ask, later)
                .is_err()
        );
        assert!(!a.enqueue_routine(&rid, later).unwrap());
    }

    #[test]
    fn one_shot_survives_recovery_and_queues_exactly_once() {
        let now = instant("2026-12-15T15:43:00+08:00");
        let mut a = member();
        let plan=a.create_routine(&json!({"title":"晒衣服","prompt":"晒衣服","frequency":"once","in_seconds":1800,"timezone":"Asia/Shanghai"}),Permission::Ask,now).unwrap();
        assert_eq!(plan["next_at"], "2026-12-15T16:13:00+08:00");
        let change = json!({"id":plan["id"],"time":"2026-12-15T16:30:00+08:00","version":1});
        a.change_routine(&change, Permission::Ask, now, false)
            .unwrap();
        assert!(
            a.change_routine(&change, Permission::Ask, now, true)
                .is_err()
        );
        let rid = text(&plan, "id");
        for at in [
            "2026-12-15T16:13:00+08:00",
            "2026-12-15T16:31:00+08:00",
            "2026-12-16T00:00:00Z",
        ] {
            a = serde_json::from_value(json!(a)).unwrap();
            a.enqueue_routine(&rid, instant(at)).unwrap();
            assert_eq!(a.messages.len(), usize::from(!at.contains("16:13")));
            assert_eq!(a.queue.len(), a.messages.len());
        }
        assert_eq!(a.routines[0].view(&a).history.len(), 1);
    }

    #[test]
    fn old_plans_migrate_once_without_changing_the_cursor_or_history() {
        let now = instant("2025-04-05T01:09:00Z");
        for action in ["remind", "work", ""] {
            let mut a = member();
            let plan = a.create_routine(&daily(), Permission::Ask, now).unwrap();
            let rid = text(&plan, "id");
            a.enqueue_routine(&rid, instant("2025-04-05T01:10:00Z"))
                .unwrap();
            a.routines[0].plan.enabled = false;
            let due = a.routines[0].next_due;
            let mut data = json!(a);
            let old = &mut data["routines"][0]["plan"];
            old["action"] = json!(action);
            old.as_object_mut().unwrap().remove("mode");
            let mut b: Member = serde_json::from_value(data).unwrap();
            b.migrate_routines();
            b.migrate_routines();
            let p = b.routines[0].view(&b);
            assert_eq!(p.history.len(), 1);
            assert!(!p.enabled);
            assert_eq!(b.routines[0].next_due, due);
            assert_eq!(p.mode, "heartbeat");
            assert_eq!(
                p.prompt,
                if action == "remind" {
                    "请现在简短提醒用户：查看我的事项"
                } else {
                    "查看我的事项"
                }
            );
            assert!(json!(p).get("action").is_none());
        }
    }

    #[test]
    fn standalone_uses_fresh_context_and_withdraws_stale_queue() {
        let now = instant("2025-04-05T01:09:00Z");
        let mut a = member();
        let mut data = daily();
        data["mode"] = json!("standalone");
        let row = a.create_routine(&data, Permission::Ask, now).unwrap();
        let rid = text(&row, "id");
        let session = a.session.clone();
        assert!(
            !a.enqueue_routine(&rid, instant("2025-04-06T02:10:00Z"))
                .unwrap()
        );
        for day in [7, 8] {
            assert!(
                a.enqueue_routine(&rid, instant(&format!("2025-04-0{day}T01:10:00Z")))
                    .unwrap()
            );
            assert!(!a.messages.last().unwrap().text.contains("查看我的事项"));
        }
        let ids = a
            .queue
            .iter()
            .map(|q| a.engine_for(Some(q)).1)
            .collect::<Vec<_>>();
        assert_ne!(ids[0], ids[1]);
        assert!(!ids.contains(&session.as_str()));
        assert_eq!(session, a.session);
        a.change_routine(
            &json!({"id":rid,"version":4,"prompt":"新指令"}),
            Permission::Full,
            now,
            false,
        )
        .unwrap();
        assert!(a.queue.is_empty());
        assert_eq!(a.routines[0].plan.original_request, "查看我的事项");
    }

    #[test]
    fn a_one_shot_waiting_for_the_agent_can_be_cancelled() {
        let now = instant("2025-04-05T01:09:00Z");
        let mut a = member();
        let row = a
            .create_routine(
                &json!({"title":"一次","frequency":"once","in_seconds":2,"prompt":"提醒我"}),
                Permission::Ask,
                now,
            )
            .unwrap();
        let rid = text(&row, "id");
        assert!(
            a.enqueue_routine(&rid, instant("2025-04-05T01:09:03Z"))
                .unwrap()
        );
        assert_eq!(a.routines[0].view(&a).state, "queued");
        a.change_routine(&json!({"id":rid,"version":2}), Permission::Ask, now, true)
            .unwrap();
        assert!(a.queue.is_empty());
        assert_eq!(a.routines[0].view(&a).state, "cancelled");
    }

    #[test]
    fn missing_session_pauses_instead_of_rerouting() {
        let now = instant("2025-04-05T01:09:00Z");
        let mut a = member();
        let row = a.create_routine(&daily(), Permission::Ask, now).unwrap();
        a.session = id();
        assert!(
            !a.enqueue_routine(&text(&row, "id"), instant("2025-04-05T01:10:00Z"))
                .unwrap()
        );
        assert_eq!(a.routines[0].view(&a).state, "paused");
        assert!(a.routines[0].plan.last_result.contains("原对话"));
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
    fn routine_records_stay_in_history_and_only_replies_reach_chat() {
        for (status, reply, reason) in [
            ("review", "喝口水吧", ""),
            ("failed", "", "already has an active writer"),
        ] {
            let mut w = Workspace::new(std::path::Path::new("/tmp"));
            let aid = w.main.clone();
            let a = w.member_mut(&aid).unwrap();
            a.settings.kernel = "pi".into();
            let now = instant("2025-04-05T01:09:59Z");
            let rid = text(&a.create_routine(&daily(), Permission::Ask, now).unwrap(), "id");
            assert!(a.enqueue_routine(&rid, instant("2025-04-05T01:10:01Z")).unwrap());
            let input = a.queue[0].clone();
            assert!(a.messages[0].text.is_empty());
            // Simulate a record persisted by an older daemon.
            a.messages[0].text = "自动化 · 喝水提醒".into();
            assert!(a.summary().last_message.is_empty());
            assert!(w.view(&aid).unwrap().messages.is_empty());
            assert!(w.search("自动化 ·").is_empty());
            w.finish(&aid, &input, reply, status, reason);
            let view = w.view(&aid).unwrap();
            assert_eq!(view.messages.len(), usize::from(!reply.is_empty()));
            assert_eq!(view.agents[0].last_message, reply);
            assert_eq!(view.routines[0].history.len(), 1);
            assert!(view.routines[0].history[0].contains(reason));
        }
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
        let due = instant("2025-04-05T01:10:01Z");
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
                instant("2025-04-06T01:10:00Z").as_second()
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
        assert!(
            agent
                .create_routine(&daily(), Permission::Full, now)
                .is_err()
        );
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
