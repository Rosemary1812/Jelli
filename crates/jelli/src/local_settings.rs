use super::*;

#[derive(Clone, Serialize, Deserialize)]
pub struct AcpProfile {
    pub id: String,
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub model: String,
}

impl App {
    pub(super) fn machine_settings(&self) -> Settings {
        Settings {
            workspace: self.root.join("workspace").to_string_lossy().into_owned(),
            pi_path: jelli::env_var("JELLI_PI").unwrap_or_else(|_| "pi".into()),
            codex_path: jelli::env_var("JELLI_CODEX").unwrap_or_else(|_| "codex".into()),
            ..Default::default()
        }
    }

    pub fn local_engines(&self) -> Result<Value, String> {
        let profiles = self.db.lock().unwrap().state.local_engines.clone();
        let mut rows = connection::inventory(&self.machine_settings(), &profiles)?;
        let db = self.db.lock().unwrap();
        for row in &mut rows {
            row.enabled = !db.state.disabled_engines.contains(&row.id);
        }
        Ok(json!(rows))
    }

    pub fn require_engine_enabled(&self, settings: &Settings) -> Result<(), String> {
        self.db.lock().unwrap().state.require_engine_enabled(settings)
    }

    pub fn set_engine_enabled(&self, args: &Value) -> Result<Value, String> {
        let key = required(args, "id")?;
        let enabled = args["enabled"].as_bool().ok_or("请指定引擎启用状态")?;
        self.edit(|w| {
            w.set_engine_enabled(&key, enabled)?;
            Ok(json!(true))
        })
    }

    pub fn save_local_engine(&self, args: &Value) -> Result<Value, String> {
        let mut profile: AcpProfile =
            serde_json::from_value(args.clone()).map_err(|e| e.to_string())?;
        profile.name = required(args, "name")?;
        profile.command = required(args, "command")?;
        profile.model = profile.model.trim().into();
        if profile.command.contains('\0') || profile.args.iter().any(|arg| arg.contains('\0')) {
            return Err("可执行文件或参数包含无效字符".into());
        }
        if (profile.command.contains('/') || (cfg!(windows) && profile.command.contains('\\'))) && !std::path::Path::new(&profile.command).is_absolute() {
            return Err("请填写 PATH 中的程序名称或绝对路径".into());
        }
        self.edit(|w| {
            if let Some(existing) = w
                .local_engines
                .iter()
                .find(|p| p.id != profile.id && p.name == profile.name)
            {
                if profile.id.is_empty()
                    && profile.command == existing.command
                    && profile.args == existing.args
                    && profile.model == existing.model
                {
                    return Ok(json!(existing.id));
                }
                return Err("已有同名的本机连接".into());
            }
            if profile.id.is_empty() {
                profile.id = id();
                let key = profile.id.clone();
                w.local_engines.push(profile);
                Ok(json!(key))
            } else {
                let slot = w
                    .local_engines
                    .iter_mut()
                    .find(|p| p.id == profile.id)
                    .ok_or("本机连接不存在")?;
                let key = profile.id.clone();
                *slot = profile;
                Ok(json!(key))
            }
        })
    }

    pub fn diagnose_local_engine(&self, key: &str) -> Result<Value, String> {
        let mut settings = self.machine_settings();
        self.select_local_engine(&mut settings, key)?;
        self.require_engine_enabled(&settings)?;
        connection::probe(&settings)?;
        Ok(json!(true))
    }

    pub fn select_local_engine(&self, settings: &mut Settings, key: &str) -> Result<(), String> {
        settings.thinking_effort.clear();
        settings.acp_model.clear();
        if let Some(profile) = self
            .db
            .lock()
            .unwrap()
            .state
            .local_engines
            .iter()
            .find(|p| p.id == key)
        {
            settings.kernel = "custom".into();
            settings.acp_name.clone_from(&profile.name);
            settings.acp_command.clone_from(&profile.command);
            settings.acp_args.clone_from(&profile.args);
            settings.acp_model.clone_from(&profile.model);
        } else {
            model::kernel(key)?;
            if key == "custom" {
                return Err("请选择已保存的自定义连接".into());
            }
            settings.kernel = key.into();
        }
        settings.validate_acp()
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Tokens {
    input: Option<u64>,
    output: Option<u64>,
    total: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct TurnUsage {
    #[serde(default)]
    unconfirmed_scope: bool,
    at: String,
    engine: String,
    reports: Vec<Tokens>,
}

impl TurnUsage {
    pub fn start(settings: &Settings) -> Self {
        Self {
            unconfirmed_scope: false,
            at: now(),
            engine: if settings.kernel == "custom" {
                format!("自定义 ACP · {}", settings.acp_name)
            } else {
                settings.kernel.clone()
            },
            reports: vec![],
        }
    }

    pub fn report(&mut self, raw: &Value) {
        self.unconfirmed_scope |= raw["scope"] == "unconfirmed";
        self.reports.push(Tokens {
            input: raw["input"].as_u64(),
            output: raw["output"].as_u64(),
            total: raw["totalTokens"].as_u64(),
        });
    }

    fn row(&self) -> UsageRow {
        let sum = |read: fn(&Tokens) -> Option<u64>| {
            if self.reports.is_empty() {
                return String::new();
            }
            self.reports
                .iter()
                .try_fold(0u64, |sum, r| sum.checked_add(read(r)?))
                .map(|n| n.to_string())
                .unwrap_or_default()
        };
        UsageRow {
            scope: if self.unconfirmed_scope {
                "unconfirmed"
            } else {
                "turn"
            }
            .into(),
            at: self.at.clone(),
            engine: self.engine.clone(),
            input: sum(|r| r.input),
            output: sum(|r| r.output),
            total: sum(|r| r.total),
        }
    }
}

impl Workspace {
    fn set_engine_enabled(&mut self, key: &str, enabled: bool) -> Result<(), String> {
        if !self.local_engines.iter().any(|p| p.id == key)
            && (key == "custom" || model::kernel(key).is_err())
        {
            return Err("本机引擎不存在".into());
        }
        if enabled {
            self.disabled_engines.remove(key);
        } else {
            self.disabled_engines.insert(key.into());
        }
        Ok(())
    }

    pub fn require_engine_enabled(&self, settings: &Settings) -> Result<(), String> {
        // Agent settings store a snapshot, not a profile ID. Match the engine picker.
        let key = if settings.kernel == "custom" {
            let Some(profile) = self.local_engines.iter().find(|p| {
                p.name == settings.acp_name
                    && p.command == settings.acp_command
                    && p.args == settings.acp_args
            }) else {
                return Ok(());
            };
            &profile.id
        } else {
            &settings.kernel
        };
        if self.disabled_engines.contains(key) {
            return Err("引擎已停用，请在「设置 → 本机引擎」中重新启用，或为此 Agent 切换引擎".into());
        }
        Ok(())
    }

    pub fn local_usage(&self) -> Vec<UsageRow> {
        let mut rows = vec![];
        for member in self.members.values() {
            rows.extend(member.usage.values().map(TurnUsage::row));
            for message in member.messages.iter() {
                if message.role == "assistant"
                    && message
                        .id
                        .strip_prefix("reply:")
                        .is_none_or(|turn| {
                            !member.usage.contains_key(turn)
                                && !turn.strip_prefix("part:").and_then(|part| part.split_once(':'))
                                    .is_some_and(|(_, source)| member.usage.contains_key(source))
                        })
                {
                    rows.push(UsageRow {
                        scope: "unconfirmed".into(),
                        at: message.at.clone(),
                        engine: "未知".into(),
                        ..Default::default()
                    });
                }
            }
        }
        rows.sort_by_key(|r| std::cmp::Reverse(r.at.parse::<u64>().unwrap_or_default()));
        rows
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_switches_survive_restart_and_do_not_disable_other_profiles() {
        let original = Workspace::new(std::path::Path::new("/tmp"));
        let old = serde_json::to_value(&original).unwrap();
        assert!(old.get("disabled_engines").is_none());
        let mut w: Workspace = serde_json::from_value(old).unwrap();
        let codex = Settings { kernel: "codex".into(), ..Default::default() };
        let custom = Settings {
            kernel: "custom".into(),
            acp_name: "testing".into(),
            acp_command: "local-cli".into(),
            ..Default::default()
        };
        w.local_engines.push(AcpProfile {
            id: "sample".into(),
            name: custom.acp_name.clone(),
            command: custom.acp_command.clone(),
            args: vec![],
            model: String::new(),
        });
        assert!(w.require_engine_enabled(&codex).is_ok());
        assert!(w.set_engine_enabled("custom", false).is_err());
        assert!(w.set_engine_enabled("unknown", false).is_err());
        for key in ["codex", "sample", "sample"] {
            w.set_engine_enabled(key, false).unwrap();
        }
        let mut w: Workspace = serde_json::from_value(serde_json::to_value(&w).unwrap()).unwrap();
        assert!(w.require_engine_enabled(&codex).is_err());
        assert!(w.require_engine_enabled(&custom).is_err());
        let other = Settings { acp_name: "other".into(), ..custom.clone() };
        assert!(w.require_engine_enabled(&other).is_ok());
        w.set_engine_enabled("codex", true).unwrap();
        w.set_engine_enabled("sample", true).unwrap();
        assert!(w.require_engine_enabled(&codex).is_ok());
        assert!(w.require_engine_enabled(&custom).is_ok());
    }

    #[test]
    fn missing_counts_stay_unknown_across_model_calls() {
        let mut turn = TurnUsage::start(&Settings {
            kernel: "pi".into(),
            ..Default::default()
        });
        turn.report(&json!({"input":4,"output":0,"totalTokens":4}));
        turn.report(&json!({"input":8,"output":-1,"totalTokens":null}));
        let row = turn.row();
        assert_eq!(row.input, "12");
        assert_eq!(row.output, "");
        assert_eq!(row.total, "");
    }

    #[test]
    fn old_replies_do_not_inherit_the_current_engine() {
        let mut w = Workspace::new(std::path::Path::new("/tmp"));
        let m = w.members.get_mut(&w.main).unwrap();
        m.settings.kernel = "claude".into();
        m.messages.push(Message {
            id: "reply:old".into(),
            role: "assistant".into(),
            at: "20".into(),
            ..Default::default()
        });
        let mut current = TurnUsage::start(&m.settings);
        current.at = "90".into();
        m.usage.insert("current".into(), current);
        m.messages.push(Message {
            id: "reply:current".into(),
            role: "assistant".into(),
            at: "90".into(),
            ..Default::default()
        });
        let rows = w.local_usage();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].engine, "claude");
        assert_eq!(
            (rows[1].engine.as_str(), rows[1].total.as_str()),
            ("未知", "")
        );
    }
}
