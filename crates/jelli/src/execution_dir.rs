use super::*;
use std::path::{Path, PathBuf};

#[derive(Clone, Serialize, Deserialize)]
pub struct Binding {
    source: PathBuf,
    // An automatic checkout is pinned at dispatch. A caller-supplied checkout already exists.
    commit: Option<String>,
    #[serde(default)]
    prepared: bool,
}

fn git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let mut command = platform::command("git").map_err(|e| e.to_string())?;
    #[cfg(windows)]
    platform::windows::background(&mut command);
    let output = command.arg("-C")
        .arg(cwd)
        .args(["-c", "core.hooksPath=/dev/null"])
        .args(args)
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim_end().into())
}

// Git for Windows rejects verbatim paths (\\?\C:\...) as worktree destinations.
// Preserve canonical comparisons and use normal drive paths where equivalent.
fn repository_root(cwd: &Path) -> Option<PathBuf> {
    dunce::canonicalize(git(cwd, &["rev-parse", "--show-toplevel"]).ok()?).ok()
}

fn common_dir(cwd: &Path) -> Result<PathBuf, String> {
    dunce::canonicalize(git(
        cwd,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?)
    .map_err(|e| e.to_string())
}

fn verify(source: &Path, target: &Path) -> Result<(), String> {
    let listing = git(source, &["worktree", "list", "--porcelain", "-z"])?;
    let registered = listing
        .split('\0')
        .filter_map(|field| field.strip_prefix("worktree "))
        .any(|path| dunce::canonicalize(path).ok().as_deref() == Some(target));
    if !registered
        || dunce::canonicalize(target).ok().as_deref() != Some(target)
        || repository_root(target).as_deref() != Some(target)
        || common_dir(source)? != common_dir(target)?
    {
        return Err("请选择同一 Git 仓库的工作树根目录".into());
    }
    Ok(())
}

pub fn configure(context: &mut Member, requested: &Value, home: &Path) -> Result<(), String> {
    if !requested.is_null() {
        let source = dunce::canonicalize(&context.settings.workspace).map_err(|e| e.to_string())?;
        let raw = requested
            .as_str()
            .filter(|s| Path::new(s).is_absolute())
            .ok_or("worktree 必须是现有工作目录的绝对路径")?;
        let target = dunce::canonicalize(raw).map_err(|e| e.to_string())?;
        if target != source {
            if repository_root(&source).as_deref() != Some(&source) {
                return Err("仅可从 Git 工作树根目录切换工作树".into());
            }
            verify(&source, &target)?;
            context.worktree = Some(Binding {
                source,
                commit: None,
                prepared: true,
            });
        }
        context.settings.workspace = target.to_string_lossy().into();
    } else if context.writes_project()
        && let Ok(source) = dunce::canonicalize(&context.settings.workspace)
        && repository_root(&source).as_deref() == Some(&source)
        && let Ok(commit) = git(&source, &["rev-parse", "--verify", "HEAD^{commit}"])
    {
        let home = dunce::canonicalize(home).map_err(|e| e.to_string())?;
        context.settings.workspace = home
            .join("worktrees")
            .join(&context.id)
            .to_string_lossy()
            .into();
        context.worktree = Some(Binding {
            source,
            commit: Some(commit),
            prepared: false,
        });
    }
    Ok(())
}

pub fn prepare(app: &App, member: &Member) -> Result<(), String> {
    let Some(binding) = &member.worktree else {
        return Ok(());
    };
    let target = Path::new(&member.settings.workspace);
    if let Some(commit) = &binding.commit
        && !binding.prepared
        && !target.try_exists().map_err(|e| e.to_string())?
    {
        fs::create_dir_all(target.parent().ok_or("无效工作树目录")?).map_err(|e| e.to_string())?;
        git(
            &binding.source,
            &[
                "worktree",
                "add",
                "--detach",
                "--",
                target.to_str().ok_or("工作树路径无法编码")?,
                commit,
            ],
        )?;
    }
    verify(&binding.source, target)?;
    if !binding.prepared {
        app.edit(|w| {
            if let Some(binding) = &mut w.member_mut(&member.id)?.worktree {
                binding.prepared = true;
            }
            Ok(())
        })?;
    }
    Ok(())
}
