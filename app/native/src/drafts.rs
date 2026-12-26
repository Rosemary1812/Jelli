use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
};

pub static DRAFTS: LazyLock<Drafts> = LazyLock::new(Drafts::default);

#[derive(Default)]
pub struct Drafts {
    pending: Mutex<HashMap<PathBuf, Arc<String>>>,
    writer: Mutex<()>,
}

impl Drafts {
    pub fn stage(&self, path: PathBuf, text: String) {
        self.pending.lock().unwrap().insert(path, Arc::new(text));
    }

    pub fn read(&self, path: PathBuf) -> String {
        let pending = self.pending.lock().unwrap().get(&path).cloned();
        match pending {
            Some(text) => (*text).clone(),
            None => fs::read_to_string(path).unwrap_or_default(),
        }
    }

    pub fn flush(&self) -> Result<(), String> {
        self.write_batch(replace).map_err(|e| e.to_string())
    }

    fn write_batch(&self, mut write: impl FnMut(&Path, &str) -> io::Result<()>) -> io::Result<()> {
        // A quit flush waits for earlier writes. Typing never takes this lock.
        let _writer = self.writer.lock().unwrap();
        let batch = self.pending.lock().unwrap().clone();
        let mut result = Ok(());
        for (path, text) in batch {
            if let Err(e) = write(&path, &text) {
                result = Err(e);
                continue;
            }
            // An edit (including clearing a sent draft) may have arrived during I/O.
            let mut pending = self.pending.lock().unwrap();
            if pending.get(&path).is_some_and(|v| Arc::ptr_eq(v, &text)) {
                pending.remove(&path);
            }
        }
        result
    }
}

fn replace(path: &Path, text: &str) -> io::Result<()> {
    let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = fs::write(&temp, text).and_then(|_| jelli::replace_file(&temp, path));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coalesces_reads_pending_edits_and_retries_failed_keys() {
        let drafts = Drafts::default();
        let a = PathBuf::from("a");
        let b = PathBuf::from("b");
        drafts.stage(a.clone(), "first".into());
        drafts.stage(a.clone(), "latest".into());
        drafts.stage(b.clone(), "other".into());
        let mut calls = 0;
        let result = drafts.write_batch(|path, text| {
            calls += 1;
            if path == a {
                assert_eq!(text, "latest");
                drafts.stage(a.clone(), String::new());
                assert_eq!(drafts.read(a.clone()), "");
                Ok(())
            } else {
                Err(io::Error::other("disk full"))
            }
        });
        assert!(result.is_err());
        assert_eq!(calls, 2);
        assert_eq!(drafts.read(b.clone()), "other");
        let mut saved = HashMap::new();
        drafts
            .write_batch(|path, text| {
                saved.insert(path.to_owned(), text.to_owned());
                Ok(())
            })
            .unwrap();
        assert_eq!(saved[&a], "");
        assert_eq!(saved[&b], "other");
        assert!(drafts.pending.lock().unwrap().is_empty());
    }

    #[test]
    fn quit_waits_for_an_inflight_write_and_persists_new_input() {
        let path = std::env::temp_dir().join(format!("draft-{}.txt", uuid::Uuid::new_v4()));
        let drafts = Drafts::default();
        drafts.stage(path.clone(), "old".into());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                drafts
                    .write_batch(|p, text| {
                        tx.send(()).unwrap();
                        replace(p, text)
                    })
                    .unwrap()
            });
            rx.recv().unwrap();
            drafts.stage(path.clone(), "新草稿".into());
            drafts.flush().unwrap();
        });
        assert_eq!(Drafts::default().read(path.clone()), "新草稿");
        fs::remove_file(path).unwrap();
    }
}
