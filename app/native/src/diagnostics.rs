//! Local, bounded, structural diagnostics. No calls to the daemon, UI or database
//! from the writer: evidence must survive a wedged window or an unavailable daemon.
use serde_json::{Value, json};
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
        mpsc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

static WRITER: OnceLock<mpsc::SyncSender<Command>> = OnceLock::new();
static ACTIVE: AtomicBool = AtomicBool::new(false);
static MISSED: AtomicU64 = AtomicU64::new(0);
const LIMIT: u64 = 256 * 1024;
const CURRENT: &str = "interaction.jsonl";
const PREVIOUS: &str = "interaction.previous.jsonl";
const OFF: &str = "interaction.disabled";

enum Command {
    Event(Value),
    Control(String, mpsc::Sender<Result<String, String>>),
}

pub fn active() -> bool {
    ACTIVE.load(Relaxed)
}

pub fn start() {
    WRITER.get_or_init(|| {
        let root = jelli::data_dir().join("diagnostics");
        let (tx, rx) = mpsc::sync_channel(1024);
        ACTIVE.store(!root.join(OFF).try_exists().unwrap_or(true), Relaxed);
        let _ = std::thread::Builder::new()
            .name("Jelli diagnostics".into())
            .spawn(move || writer(root, rx));
        tx
    });
    #[cfg(target_os = "macos")]
    crate::interaction_macos::install();
}

fn writer(root: PathBuf, rx: mpsc::Receiver<Command>) {
    for cmd in rx {
        match cmd {
            Command::Event(row) if active() => {
                if append(&root, &row).is_err() {
                    MISSED.fetch_add(1, Relaxed);
                }
            }
            Command::Event(_) => (),
            Command::Control(action, reply) => {
                let result = control(&root, &action).map_err(|e| e.kind().to_string());
                let _ = reply.send(result);
            }
        }
    }
}

// Serialize rotation, opt-out and deletion across clients sharing one workspace.
// This is always performed on the writer thread, never on the main queue.
fn lock(root: &Path) -> io::Result<fs::File> {
    fs::create_dir_all(root)?;
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(root.join("interaction.lock"))?;
    file.lock()?;
    Ok(file)
}

fn append(root: &Path, row: &Value) -> io::Result<()> {
    let _guard = lock(root)?;
    if root.join(OFF).try_exists()? {
        ACTIVE.store(false, Relaxed);
        return Ok(());
    }
    let file = root.join(CURRENT);
    if file.symlink_metadata().is_ok_and(|m| !m.is_file()) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut bytes = serde_json::to_vec(row)?;
    bytes.push(b'\n');
    if file
        .metadata()
        .is_ok_and(|m| m.len() + bytes.len() as u64 > LIMIT)
    {
        remove(root.join(PREVIOUS))?;
        jelli::replace_file(&file, &root.join(PREVIOUS))?;
    }
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
        .create(true)
        .append(true)
        .open(file)?
        .write_all(&bytes)
}

fn remove(path: PathBuf) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn control(root: &Path, action: &str) -> io::Result<String> {
    let _guard = lock(root)?;
    ACTIVE.store(!root.join(OFF).try_exists()?, Relaxed);
    match action {
        "disable" => {
            fs::write(root.join(OFF), [])?;
            ACTIVE.store(false, Relaxed);
        }
        "enable" => {
            remove(root.join(OFF))?;
            ACTIVE.store(true, Relaxed);
        }
        "clear" | "read" => (),
        _ => return Err(io::ErrorKind::InvalidInput.into()),
    }
    let mut rows = Vec::new();
    for name in [PREVIOUS, CURRENT] {
        let path = root.join(name);
        if matches!(action, "disable" | "clear") {
            remove(path)?;
            MISSED.store(0, Relaxed);
        } else if active() && path.try_exists()? {
            let meta = path.symlink_metadata()?;
            if !meta.is_file() || meta.len() > LIMIT {
                return Err(io::ErrorKind::InvalidData.into());
            }
            // Ignore a partial final line after an abrupt exit.
            let bytes = fs::read(path)?;
            rows.extend(
                bytes
                    .split(|b| *b == b'\n')
                    .filter_map(|b| serde_json::from_slice::<Value>(b).ok()),
            );
        }
    }
    rows.reverse();
    rows.truncate(500);
    Ok(json!({"enabled":active(),"missed":MISSED.load(Relaxed),"rows":rows}).to_string())
}

pub fn log(action: String) -> Result<String, String> {
    start();
    let (tx, rx) = mpsc::channel();
    WRITER
        .get()
        .unwrap()
        .try_send(Command::Control(action, tx))
        .map_err(|_| "diagnostics busy")?;
    rx.recv_timeout(Duration::from_secs(3))
        .map_err(|_| "diagnostics timeout")?
}

fn emit(stage: &str, detail: &str, ms: u64, rpc: u64) {
    if !active() {
        return;
    }
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let row =
        json!({"at":at,"pid":std::process::id(),"stage":stage,"detail":detail,"ms":ms,"rpc":rpc});
    if let Some(tx) = WRITER.get()
        && tx.try_send(Command::Event(row)).is_err()
    {
        MISSED.fetch_add(1, Relaxed);
    }
}

pub fn record(stage: &'static str, detail: &'static str, ms: u64) {
    emit(stage, detail, ms, 0);
}

pub fn interaction(stage: &str, detail: &str, ms: u32) {
    if matches!(
        stage,
        "availability"
            | "replyAvailability"
            | "press"
            | "return"
            | "throw"
            | "frame"
            | "state"
            | "blocked"
            | "failed"
            | "stale"
    ) && matches!(
        detail,
        "action"
            | "send"
            | "stop"
            | "reconnect"
            | "reply"
            | "settings"
            | "search"
            | "add"
            | "collapse"
            | "github"
            | "agent"
            | "profile"
            | "edit"
            | "channel"
            | "permission"
            | "approval"
            | "engine"
            | "task"
            | "tab"
            | "snapshot"
            | "attach"
            | "hit"
            | "refresh"
            | "sending"
            | "empty"
            | "setup"
            | "ready"
            | "loading"
    ) {
        emit(stage, detail, ms.into(), 0);
    }
}

pub fn request(method: &'static str, args: Value) -> Result<Value, String> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    if !active() {
        return jelli::request(method, args);
    }
    let id = NEXT.fetch_add(1, Relaxed);
    let start = Instant::now();
    // Publish each stage before a potentially blocking read. Long polls and
    // monitor refreshes are expected to wait; retain only their failures.
    let poll = matches!(method, "snapshot_wait" | "debug_events");
    let result = jelli::observed_request(method, args, |stage, ms| {
        if !poll {
            emit(stage, method, ms, id);
        }
    });
    if !poll || result.is_err() {
        emit(
            if result.is_ok() { "done" } else { "error" },
            method,
            start.elapsed().as_millis() as u64,
            id,
        );
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rotation_and_clear_survive_partial_writes() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join(CURRENT), vec![b'x'; LIMIT as usize]).unwrap();
        append(&root, &json!({"stage":"frame"})).unwrap();
        assert!(root.join(PREVIOUS).exists());
        let state: Value = serde_json::from_str(&control(&root, "read").unwrap()).unwrap();
        assert_eq!(state["rows"], json!([{"stage":"frame"}]));
        control(&root, "clear").unwrap();
        assert!(!root.join(CURRENT).exists() && !root.join(PREVIOUS).exists());
        fs::write(root.join(OFF), []).unwrap();
        append(&root, &json!({"stage":"frame"})).unwrap();
        assert!(!root.join(CURRENT).exists());
        fs::remove_dir_all(root).unwrap();
    }
}
