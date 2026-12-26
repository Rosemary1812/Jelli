//! Evaluate NSH 0.10.1 host options before AppKit creates its first window.
//! Keep option arity in sync with nsh-macos-host/src/lib.rs. Values and
//! arguments after "--" must never be mistaken for isolation flags.

#[derive(Debug, PartialEq)]
pub enum Launch {
    Interactive,
    Isolated,
    Block,
}

pub fn launch(
    executable: &str,
    mut args: impl Iterator<Item = String>,
    automation: bool,
    screen_matches: impl FnOnce(usize, &str) -> bool,
) -> Launch {
    // The release runner and declaration generator register this module too.
    if executable != "nsh-macos-host" && !executable.ends_with("-macos-host") {
        return Launch::Interactive;
    }
    let mut server = false;
    let mut bundle = false;
    let mut data = false;
    let mut test = false;
    let mut background = false;
    let mut display = None;
    let mut app_id = String::new();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--" => break,
            "--headless" => return Launch::Isolated,
            "--dev-server" => server = args.next().is_some(),
            "--bundle" => bundle = args.next().is_some(),
            "--data-dir" => data = args.next().is_some_and(|path| !path.is_empty()),
            "--app-id" => app_id = args.next().unwrap_or_default(),
            "--keep-window-size" => test = true,
            "--background" => background = true,
            "--display" => display = args.next().and_then(|n| n.parse::<usize>().ok()),
            "--icon" | "--name" | "--window-size" | "--activation-policy" => {
                args.next();
            }
            other if other.starts_with('-') && !other.starts_with("--") => {
                args.next();
            }
            _ => {}
        }
    }
    // NSH passes these test markers even for "test --foreground".
    if test || (server && data) {
        return Launch::Block;
    }
    if !automation {
        return Launch::Interactive;
    }
    if bundle
        && !server
        && data
        && background
        && let Some(index) = display.filter(|&n| n > 1)
        && let Some(name) = app_id.strip_prefix("local.automation.Agent-")
        && !name.is_empty()
        && screen_matches(index - 1, &format!("Agent-{name}"))
    {
        return Launch::Isolated;
    }
    Launch::Block
}

#[cfg(test)]
mod tests {
    use super::{Launch::*, launch};

    fn check(command: &str, automation: bool) -> super::Launch {
        launch(
            "nsh-app-jelli-native-macos-host",
            command.split_whitespace().map(String::from),
            automation,
            |index, name| index == 1 && name == "Agent-abc",
        )
    }

    #[test]
    fn direct_native_test_never_shows_even_without_agent_environment() {
        let test = "--dev-server ws://localhost --data-dir tmp -ApplePersistenceIgnoreState YES --display secondary --keep-window-size";
        for suffix in [
            "",
            " --background",
            " --foreground",
            " -- --headless",
            " --name --headless",
        ] {
            assert_eq!(check(&format!("{test}{suffix}"), false), Block);
        }
        assert_eq!(check(&format!("{test} --headless"), true), Isolated);
        assert_eq!(
            check("--dev-server ws://localhost --data-dir tmp", false),
            Block
        );
    }

    #[test]
    fn manual_runs_and_packaged_apps_are_unchanged() {
        assert_eq!(check("--dev-server ws://localhost", false), Interactive);
        assert_eq!(
            launch("Jelli", ["--headless".into()].into_iter(), true, |_, _| {
                false
            }),
            Interactive
        );
        assert_eq!(
            check("--dev-server ws://localhost --background", true),
            Block
        );
        assert_eq!(
            check("--dev-server ws://localhost --headless", true),
            Isolated
        );
    }

    #[test]
    fn virtual_display_requires_matching_identity_and_isolated_storage() {
        let cmd = "--bundle app --data-dir tmp --background --display 2 --app-id local.automation.Agent-abc";
        assert_eq!(check(cmd, true), Isolated);
        for part in [
            "--background",
            "--data-dir tmp",
            "--bundle app",
            "--display 2",
            "Agent-abc",
        ] {
            assert_eq!(check(&cmd.replace(part, ""), true), Block);
        }
        for display in ["1", "3", "secondary", "0"] {
            assert_eq!(
                check(
                    &cmd.replace("display 2", &format!("display {display}")),
                    true
                ),
                Block
            );
        }
    }
}
