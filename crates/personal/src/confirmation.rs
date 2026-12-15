use super::*;
use jiff::{Timestamp, tz::TimeZone};

pub fn direct(q: &Input) -> bool {
    q.assignment.is_none() && q.text.contains("提醒我") && !q.text.contains(['?', '？', '\n'])
}

fn confirmation(plan: &Value) -> Option<String> {
    if plan["action"] != "remind" || plan["frequency"] != "once" {
        return None;
    }
    let title = plan["title"].as_str()?;
    match plan["state"].as_str()? {
        "cancelled" => return Some(format!("已取消「{title}」。")),
        "completed" => return Some(format!("「{title}」已到期，请查看执行记录。")),
        "active" => (),
        _ => return None,
    }
    let at = plan["next_at"].as_str()?.parse::<Timestamp>().ok()?;
    let zone = TimeZone::try_system().ok()?;
    let local = at.to_zoned(zone.clone());
    let day = if local.date() == Timestamp::now().to_zoned(zone).date() {
        "今天".to_string()
    } else {
        local.date().to_string()
    };
    let when = format!("{day} {:02}:{:02}", local.hour(), local.minute());
    Some(if plan["notification"] == "accepted" {
        format!("好，{when} 提醒你{title}。")
    } else {
        format!("已保存，{when} 只能在水族馆内提醒你{title}。")
    })
}

impl App {
    pub fn record_schedule(
        &self,
        token: &str,
        method: &str,
        args: &Value,
        result: &Result<Value, String>,
    ) {
        if !matches!(method, "routine_create" | "routine_edit" | "routine_cancel") {
            return;
        }
        let message = match result {
            Ok(plan) => confirmation(plan),
            Err(e) if args["action"] == "remind" => Some(format!("未能确认提醒：{e}")),
            _ => None,
        };
        if let Some(message) = message
            && self.tokens.lock().unwrap().contains_key(token)
        {
            let mut confirmations = self.confirmations.lock().unwrap();
            let rows = confirmations.entry(token.into()).or_default();
            let key = result
                .as_ref()
                .map(|plan| text(plan, "id"))
                .unwrap_or_default();
            rows.insert(key, message);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn registered_and_in_app_are_distinct() {
        let mut plan = json!({"action":"remind","frequency":"once","state":"active","next_at":"2035-01-02T09:00:00Z","title":"晒衣服","notification":"in_app_only"});
        assert!(
            confirmation(&plan)
                .unwrap()
                .contains("只能在水族馆内提醒你晒衣服")
        );
        plan["notification"] = json!("accepted");
        assert!(confirmation(&plan).unwrap().starts_with("好，"));
        plan["state"] = json!("cancelled");
        assert_eq!(confirmation(&plan).unwrap(), "已取消「晒衣服」。");
    }
}
