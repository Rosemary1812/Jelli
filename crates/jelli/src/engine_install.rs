//! User-initiated installs. No executable, package, or argument comes from RPC.
use crate::{connection, engine};
use jelli::Settings;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    env, io,
    path::PathBuf,
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

// (preset id, brew install arguments, npm package). Amp needs a separate ACP adapter.
const RECIPES: &[(&str, &str, &str)] = &[
    ("codex", "--cask codex", "@openai/codex"),
    ("claude", "--cask claude-code", "@anthropic-ai/claude-code"),
    ("pi", "pi-coding-agent", "@earendil-works/pi-coding-agent"),
    ("devin", "--cask devin-cli", ""),
    ("cursor", "--cask cursor-cli", ""),
    ("opencode", "opencode", "@opencode/cli"),
    ("gemini", "gemini-cli", "@google/gemini-cli"),
    ("copilot", "--cask copilot-cli", "@github/copilot"),
    ("kimi", "kimi-cli", ""),
    ("qwen", "qwen-code", "@qwen-code/qwen-code"),
    ("dsh", "", "@deepseek-ai/dsh"),
    ("grok", "--cask grok-build", "@xai-official/grok"),
    ("goose", "block-goose-cli", ""),
    ("antigravity", "--cask antigravity-cli", ""),
    ("kiro", "--cask kiro-cli", ""),
    ("qoder", "", "@qoder-ai/qodercli"),
];

struct Installer {
    path: Option<PathBuf>,
    command: String,
}

fn installers() -> HashMap<&'static str, Installer> {
    let tool = |name| engine::executable(name).filter(|p| p.is_absolute());
    let brew = cfg!(target_os = "macos").then(|| tool("brew")).flatten();
    let npm = tool("npm");
    RECIPES
        .iter()
        .filter_map(|&(id, formula, package)| {
            let supports_brew = cfg!(target_os = "macos") && !formula.is_empty();
            let installer =
                if supports_brew && (brew.is_some() || npm.is_none() || package.is_empty()) {
                    Installer {
                        path: brew.clone(),
                        command: format!("brew install {formula}"),
                    }
                } else if !package.is_empty() {
                    Installer {
                        path: npm.clone(),
                        command: format!("npm install -g {package}"),
                    }
                } else {
                    return None;
                };
            Some((id, installer))
        })
        .collect()
}

pub(super) fn commands() -> Value {
    installers()
        .into_iter()
        .map(|(id, i)| (id.to_owned(), Value::String(i.command)))
        .collect()
}

struct Job {
    status: &'static str,
    cancelled: bool,
}

impl Job {
    fn busy(&self) -> bool {
        matches!(self.status, "installing" | "checking")
    }
}

#[derive(Default)]
pub(super) struct Installs(Mutex<HashMap<String, Job>>);

impl Installs {
    pub fn status(&self) -> Value {
        self.0
            .lock()
            .unwrap()
            .iter()
            .map(|(id, job)| (id.clone(), json!(job.status)))
            .collect()
    }

    pub fn busy(&self) -> bool {
        self.0.lock().unwrap().values().any(Job::busy)
    }

    pub fn cancel(&self, id: &str) -> Result<Value, String> {
        if let Some(job) = self.0.lock().unwrap().get_mut(id).filter(|job| job.busy()) {
            job.cancelled = true;
        }
        Ok(json!(true))
    }

    pub fn start(self: &Arc<Self>, id: String, settings: Settings) -> Result<Value, String> {
        let installer = installers()
            .remove(id.as_str())
            .ok_or("不支持自动安装此引擎")?;
        let mut jobs = self.0.lock().unwrap();
        if jobs.get(&id).is_some_and(Job::busy) {
            return Ok(json!(true));
        }
        jobs.insert(
            id.clone(),
            Job {
                status: "checking",
                cancelled: false,
            },
        );
        let installs = self.clone();
        let key = id.clone();
        thread::Builder::new()
            .spawn(move || {
                let result = installs.run(&id, settings, installer).unwrap_or("failed");
                let mut jobs = installs.0.lock().unwrap();
                let job = jobs.get_mut(&id).unwrap();
                job.status = if job.cancelled { "cancelled" } else { result };
            })
            .map_err(|e| {
                jobs.remove(&key);
                e.to_string()
            })?;
        Ok(json!(true))
    }

    fn run(&self, id: &str, settings: Settings, installer: Installer) -> io::Result<&'static str> {
        let detected = || {
            connection::inventory(&settings, &[])
                .map(|rows| rows.iter().any(|row| row.id == id && row.detected))
                .map_err(io::Error::other)
        };
        if detected()? {
            return Ok("ready");
        }
        let Some(path) = installer.path else {
            return Ok("missing_tool");
        };
        // Never read a project .npmrc or forward app credentials into package scripts.
        let dir = tempfile::tempdir()?;
        let mut command = Command::new(path);
        command
            .args(installer.command.split_ascii_whitespace().skip(1))
            .current_dir(dir.path())
            .env_clear()
            .env("NONINTERACTIVE", "1")
            .env("HOMEBREW_NO_AUTO_UPDATE", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        for key in [
            "PATH",
            "HOME",
            "USER",
            "TMPDIR",
            #[cfg(windows)] "SystemRoot",
            #[cfg(windows)] "USERPROFILE",
            #[cfg(windows)] "LOCALAPPDATA",
            #[cfg(windows)] "APPDATA",
            #[cfg(windows)] "TEMP",
            #[cfg(windows)] "TMP",
            #[cfg(windows)] "ComSpec",
            #[cfg(windows)] "PATHEXT",
            "LANG",
            "HTTPS_PROXY",
            "HTTP_PROXY",
            "NO_PROXY",
        ] {
            if let Some(value) = env::var_os(key) {
                command.env(key, value);
            }
        }
        {
            let mut jobs = self.0.lock().unwrap();
            let job = jobs.get_mut(id).unwrap();
            if job.cancelled {
                return Ok("cancelled");
            }
            job.status = "installing";
        }
        let mut child = crate::platform::spawn(&mut command)?;
        let started = Instant::now();
        loop {
            let status = child.try_wait();
            if self.0.lock().unwrap()[id].cancelled
                || started.elapsed() >= Duration::from_secs(900)
                || status.is_err()
            {
                // The manager may itself be waiting for a package script.
                if !matches!(status, Ok(Some(_))) {
                    crate::platform::terminate(&mut child);
                }
                return Ok("failed");
            }
            if let Some(exit) = status? {
                if !exit.success() {
                    return Ok("failed");
                }
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
        self.0.lock().unwrap().get_mut(id).unwrap().status = "checking";
        Ok(if detected()? { "ready" } else { "failed" })
    }
}
