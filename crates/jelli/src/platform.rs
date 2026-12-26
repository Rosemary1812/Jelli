//! Process groups and private storage shared by the daemon and adapters.
use std::{fs, io, path::Path, process::Command};

#[cfg(windows)]
pub mod windows;
#[cfg(windows)]
pub use windows::spawn as spawn_adapter;
#[cfg(windows)]
pub use windows::{ManagedChild, private_dir, spawn, terminate, workspace_dir};
#[cfg(unix)]
pub use private_dir as workspace_dir;

pub fn command(binary: impl AsRef<Path>) -> io::Result<Command> {
    let path = binary.as_ref();
    #[cfg(windows)]
    let path = windows::resolve(path, &std::env::current_dir()?).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::NotFound,
            format!("未找到可执行文件 {}", path.display()),
        )
    })?;
    Ok(Command::new(path))
}

#[cfg(unix)]
pub type ManagedChild = std::process::Child;

#[cfg(unix)]
pub fn spawn(cmd: &mut Command) -> io::Result<ManagedChild> {
    use std::os::unix::process::CommandExt;
    cmd.process_group(0).spawn()
}

#[cfg(unix)]
pub fn spawn_adapter(cmd: &mut Command) -> io::Result<ManagedChild> {
    cmd.spawn()
}

#[cfg(unix)]
pub fn terminate(child: &mut ManagedChild) {
    // Only called on an unreaped group leader.
    unsafe {
        libc::killpg(child.id() as i32, libc::SIGKILL);
    }
    let _ = child.wait();
}

#[cfg(unix)]
pub fn private_dir(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
}
