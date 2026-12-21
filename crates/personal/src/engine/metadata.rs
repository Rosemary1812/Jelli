use super::*;
use personal::EngineMetadata;
use std::io::Read;

// Only accept a numeric version, never return arbitrary stdout or error messages.
fn parse_version(line: &str) -> Option<String> {
    line.split_ascii_whitespace().take(3).find_map(|part| {
        let candidate = part.trim_start_matches('v');
        let parts = candidate.split('.').collect::<Vec<_>>();
        ((2..=4).contains(&parts.len())
            && parts
                .iter()
                .all(|p| !p.is_empty() && p.len() <= 10 && p.bytes().all(|b| b.is_ascii_digit())))
        .then(|| candidate.to_owned())
    })
}

fn version(binary: &str, kernel: &str) -> Option<String> {
    let mut cmd = Command::new(binary);
    if kernel == "grok" {
        cmd.arg("--no-auto-update");
    }
    for (key, _) in env::vars_os() {
        if key.as_encoded_bytes().starts_with(b"PERSONAL_") {
            cmd.env_remove(key);
        }
    }
    let mut child = cmd
        .arg("--version")
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let output = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let line = BufReader::new(output.take(4096)).lines().next()?.ok()?;
        tx.send(parse_version(&line)).ok()
    });
    let result = rx.recv_timeout(Duration::from_secs(3)).ok().flatten();
    unsafe {
        libc::killpg(child.id() as i32, libc::SIGKILL);
    }
    let _ = child.wait();
    result
}

fn account(kernel: &str, binary: &str) -> Result<Value> {
    let deadline = Some(Instant::now() + Duration::from_secs(5));
    if kernel == "codex" {
        let mut peer = Peer::start(&[binary.into(), "app-server".into()], deadline, |_| Ok(()))?;
        peer.codex_init()?;
        peer.codex_account()
    } else {
        let argv = [binary, "auth", "status", "--json"].map(String::from);
        Peer::start(&argv, deadline, |_| Ok(()))?
            .receive()?
            .ok_or("No status".into())
    }
}

fn apply_account(info: &mut EngineMetadata, kernel: &str, result: &Value) {
    let (logged_in, user, plan) = if kernel == "codex" {
        let user = &result["account"];
        let logged_in = if user.is_object() {
            Some(true)
        } else if result["requiresOpenaiAuth"] == true {
            Some(false)
        } else {
            None
        };
        (logged_in, user, "planType")
    } else {
        (result["loggedIn"].as_bool(), result, "subscriptionType")
    };
    match logged_in {
        Some(true) => {
            info.auth = "authenticated".into();
            let email = field(user, "email");
            if email.len() <= 254 && email.contains('@') && !email.chars().any(char::is_whitespace)
            {
                info.account = email.into();
            }
            let subscription = field(user, plan);
            if subscription.len() <= 48
                && subscription
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || " -_".contains(c))
            {
                info.plan = subscription.into();
            }
        }
        Some(false) => info.auth = "required".into(),
        None => {}
    }
}

pub(super) fn read(settings: &Value) -> Result<EngineMetadata> {
    let kernel = field(settings, "kernel");
    // Never launch user-supplied ACP profiles just because settings was opened.
    if !items(&presets()).any(|p| p["kernel"] == kernel) {
        return Err("仅支持内置引擎".into());
    }
    let argv = command(kernel, settings)?;
    let binary = &argv[0];
    let mut info = EngineMetadata::default();
    if executable(binary).is_some() {
        info.version = version(binary, kernel).unwrap_or_default();
        if matches!(kernel, "codex" | "claude")
            && let Ok(result) = account(kernel, binary)
        {
            apply_account(&mut info, kernel, &result);
        }
    }
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_builtin_versions() {
        assert!(read(&json!({"kernel":"custom","acp_command":"x"})).is_err());
        assert_eq!(parse_version("codex-cli 0.179.0"), Some("0.179.0".into()));
        assert_eq!(parse_version("v2.1.3 (Claude Code)"), Some("2.1.3".into()));
        assert_eq!(parse_version("invalid key.1.2"), None);
    }
    #[test]
    fn only_return_display_fields() {
        let mut info = EngineMetadata::default();
        apply_account(
            &mut info,
            "codex",
            &json!({"account":{"email":"test@example.org","planType":"pro","token":"hidden"}}),
        );
        assert_eq!(
            json!(info),
            json!({"auth":"authenticated","account":"test@example.org","plan":"pro","version":""})
        );
        let mut info = EngineMetadata::default();
        apply_account(
            &mut info,
            "claude",
            &json!({"loggedIn":false,"email":"hidden@example.org"}),
        );
        assert_eq!(info.auth, "required");
        assert_eq!(info.account, "");
    }
}
