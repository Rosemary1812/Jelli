use crate::{
    connection,
    engine::probe::{self, Prepared},
};
use jelli::Settings;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    path::PathBuf,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};

const FRESH: Duration = Duration::from_secs(60);
const EXPIRES: Duration = Duration::from_secs(15 * 60);
const LIMIT: usize = 64;
type Reply = Result<Value, String>;

// Only include inputs affecting the catalog. Pi's selected model also affects effort levels.
#[derive(Hash, Eq, PartialEq, Clone, serde::Serialize)]
struct Key {
    workspace: String,
    kernel: String,
    command: String,
    args: Vec<String>,
}

impl From<&Settings> for Key {
    fn from(s: &Settings) -> Self {
        let (command, args) = match s.kernel.as_str() {
            "custom" => (s.acp_command.clone(), s.acp_args.clone()),
            "pi" => (s.pi_path.clone(), vec![s.provider.clone(), s.model.clone()]),
            "codex" => (s.codex_path.clone(), vec![]),
            _ => Default::default(),
        };
        Self {
            workspace: s.workspace.clone(),
            kernel: s.kernel.clone(),
            command,
            args,
        }
    }
}

// A snapshot is a display hint only. Each built-in has one slot (two for
// Pi, whose selected model changes effort levels). Never store commands,
// workspace paths, custom engine data, credentials or connection proofs.
struct Snapshot {
    path: PathBuf,
    fingerprint: String,
}

impl Snapshot {
    fn new(key: &Key, settings: &Settings) -> Option<Self> {
        if !reusable(settings) || settings.kernel == "custom" {
            return None;
        }
        let identity = probe::catalog_identity(settings)?;
        let bytes = serde_json::to_vec(&(key, identity)).ok()?;
        let slot = if key.kernel == "pi" && !settings.model.is_empty() {
            "pi-selected"
        } else {
            &key.kernel
        };
        Some(Self {
            path: jelli::data_dir()
                .join("model-catalogs")
                .join(format!("{slot}.json")),
            fingerprint: format!("{:x}", Sha256::digest(bytes)),
        })
    }

    fn read(&self) -> Option<(Instant, Value)> {
        let file = fs::File::open(&self.path).ok()?;
        let meta = file.metadata().ok()?;
        let age = meta.modified().ok()?.elapsed().ok()?;
        if age >= EXPIRES || !meta.is_file() || meta.len() > 2_000_000 {
            return None;
        }
        let (fingerprint, rows): (String, Vec<jelli::EngineModel>) =
            serde_json::from_reader(std::io::BufReader::new(file)).ok()?;
        if fingerprint != self.fingerprint || rows.is_empty() {
            return None;
        }
        // Always refresh from a live process on the first read after restart.
        Some((
            Instant::now().checked_sub(age.max(FRESH))?,
            serde_json::json!(rows),
        ))
    }

    fn save(&self, rows: &Value) -> std::io::Result<()> {
        if rows.as_array().is_none_or(Vec::is_empty) {
            return Ok(());
        }
        let dir = self.path.parent().unwrap();
        fs::create_dir_all(dir)?;
        let mut file = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&mut file, &(&self.fingerprint, rows))?;
        file.persist(&self.path)?;
        Ok(())
    }
}

fn reusable(s: &Settings) -> bool {
    match s.kernel.as_str() {
        "claude" => false,
        "pi" => !matches!(s.provider.as_str(), "openai" | "openai-codex"),
        _ => true,
    }
}

#[derive(Default)]
struct Entry {
    cached: Option<(Instant, Value)>,
    // Some even when a background refresh has no waiting callers.
    loading: Option<Vec<mpsc::Sender<Reply>>>,
}

#[derive(Default)]
pub struct Catalogs {
    entries: Mutex<HashMap<Key, Entry>>,
    prepared: Mutex<VecDeque<(Key, Prepared)>>,
}

impl Catalogs {
    pub fn read(self: &Arc<Self>, settings: Settings) -> Reply {
        let key = Key::from(&settings);
        let catalogs = Arc::clone(self);
        let snapshot = Snapshot::new(&key, &settings);
        let saved = if !self.entries.lock().unwrap().contains_key(&key) {
            snapshot.as_ref().and_then(Snapshot::read)
        } else {
            None
        };
        self.get(key.clone(), saved, move || {
            if reusable(&settings) {
                let (rows, prepared) = probe::prepare(settings)?;
                if let Some(file) = snapshot {
                    let _ = file.save(&rows);
                }
                // Keep recent engines independent so browsing another engine
                // doesn't throw away a live handshake. Each expires in 60 s.
                let mut recent = catalogs.prepared.lock().unwrap();
                recent.retain(|(other, _)| {
                    other != &key && !(other.kernel == "custom" && key.kernel == "custom")
                });
                recent.push_front((key, prepared));
                recent.truncate(6);
                return Ok((rows, true));
            }
            let (rows, complete) = connection::models(&settings)?;
            Ok((serde_json::json!(rows), complete))
        })
    }

    pub fn verify_switch(self: &Arc<Self>, settings: &Settings) -> Result<(), String> {
        // The client gives this RPC 30s. Discovery, verification and any
        // fallback share ONE budget. A late result cannot reach the save.
        let (tx, rx) = mpsc::channel();
        let catalogs = self.clone();
        let settings = settings.clone();
        std::thread::spawn(move || {
            let _ = tx.send(catalogs.verify(&settings));
        });
        rx.recv_timeout(Duration::from_secs(28))
            .map_err(|_| "本地 Agent 连接超时，请稍后重试".to_owned())?
    }

    fn verify(&self, settings: &Settings) -> Result<(), String> {
        let key = Key::from(settings);
        if !reusable(settings) {
            return connection::probe(settings);
        }
        // The user may apply while discovery is still opening the session.
        let pending = {
            let mut entries = self.entries.lock().unwrap();
            entries
                .get_mut(&key)
                .and_then(|entry| entry.loading.as_mut())
                .map(|waiters| {
                    let (tx, rx) = mpsc::channel();
                    waiters.push(tx);
                    rx
                })
        };
        if let Some(rx) = pending {
            // A default connection can still work if listing models failed.
            if !matches!(rx.recv(), Ok(Ok(_))) {
                return connection::probe(settings);
            }
        }
        let prepared = self
            .prepared
            .lock()
            .unwrap()
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, p)| p.clone());
        if let Some(peer) = prepared
            && let Some(result) = peer.check(settings)
        {
            return result;
        }
        connection::probe(settings)
    }

    fn get(
        self: &Arc<Self>,
        key: Key,
        saved: Option<(Instant, Value)>,
        load: impl FnOnce() -> Result<(Value, bool), String> + Send + 'static,
    ) -> Reply {
        let mut entries = self.entries.lock().unwrap();
        entries.retain(|_, e| {
            e.loading.is_some()
                || e.cached
                    .as_ref()
                    .is_some_and(|(at, _)| at.elapsed() < EXPIRES)
        });
        if entries.len() >= LIMIT && !entries.contains_key(&key) {
            let oldest = entries
                .iter()
                .filter(|(_, e)| e.loading.is_none())
                .min_by_key(|(_, e)| e.cached.as_ref().map(|c| c.0))
                .map(|(k, _)| k.clone());
            if let Some(k) = oldest {
                entries.remove(&k);
            } else {
                return Err("正在读取的模型列表过多，请稍后重试".into());
            }
        }
        let entry = entries.entry(key.clone()).or_insert_with(|| Entry {
            cached: saved,
            loading: None,
        });
        let stale = match &entry.cached {
            Some((at, rows)) if at.elapsed() < EXPIRES => {
                if at.elapsed() < FRESH || entry.loading.is_some() {
                    return Ok(rows.clone());
                }
                Some(rows.clone())
            }
            _ => None,
        };
        if let Some(waiters) = &mut entry.loading {
            let (tx, rx) = mpsc::channel();
            waiters.push(tx);
            drop(entries);
            return rx.recv().map_err(|_| "模型查询已停止".to_owned())?;
        }
        entry.loading = Some(vec![]);
        drop(entries);

        let catalogs = Arc::clone(self);
        let run = move || {
            let result = load();
            let mut entries = catalogs.entries.lock().unwrap();
            let entry = entries.get_mut(&key).unwrap();
            if let Ok((rows, true)) = &result {
                entry.cached = Some((Instant::now(), rows.clone()));
            }
            let result = result.map(|(rows, _)| rows);
            let waiters = entry.loading.take().unwrap();
            if entry.cached.is_none() {
                entries.remove(&key);
            }
            drop(entries);
            for waiter in waiters {
                let _ = waiter.send(result.clone());
            }
            result
        };
        if let Some(rows) = stale {
            std::thread::spawn(run);
            Ok(rows)
        } else {
            run()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stale_read_returns_immediately_then_refreshes_once() {
        let cache = Arc::new(Catalogs::default());
        let key = Key::from(&Settings::default());
        cache
            .get(key.clone(), None, || Ok((json!(1), true)))
            .unwrap();
        cache
            .entries
            .lock()
            .unwrap()
            .get_mut(&key)
            .unwrap()
            .cached
            .as_mut()
            .unwrap()
            .0 -= FRESH;
        let (send, wait) = mpsc::channel();
        let first = cache.get(key.clone(), None, move || {
            wait.recv_timeout(Duration::from_secs(5)).unwrap();
            Ok((json!(2), true))
        });
        assert_eq!(first, Ok(json!(1)));
        assert_eq!(
            cache.get(key.clone(), None, || unreachable!()),
            Ok(json!(1))
        );
        send.send(()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while cache.entries.lock().unwrap()[&key].loading.is_some() {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            cache.get(key.clone(), None, || unreachable!()),
            Ok(json!(2))
        );
        cache
            .entries
            .lock()
            .unwrap()
            .get_mut(&key)
            .unwrap()
            .cached
            .as_mut()
            .unwrap()
            .0 -= EXPIRES;
        assert_eq!(
            cache.get(key.clone(), None, || Ok((json!(3), false))),
            Ok(json!(3))
        );
        assert_eq!(cache.get(key, None, || Ok((json!(4), true))), Ok(json!(4)));
    }
}
