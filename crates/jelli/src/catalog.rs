use crate::connection;
use jelli::Settings;
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};

const FRESH: Duration = Duration::from_secs(60);
const EXPIRES: Duration = Duration::from_secs(15 * 60);
const LIMIT: usize = 64;
type Reply = Result<Value, String>;

// Only include inputs affecting the catalog. Pi's selected model also affects effort levels.
#[derive(Hash, Eq, PartialEq, Clone)]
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

#[derive(Default)]
struct Entry {
    cached: Option<(Instant, Value)>,
    // Some even when a background refresh has no waiting callers.
    loading: Option<Vec<mpsc::Sender<Reply>>>,
}

#[derive(Default)]
pub struct Catalogs {
    entries: Mutex<HashMap<Key, Entry>>,
    prepared: Mutex<Option<(Key, crate::engine::probe::Prepared)>>,
}

impl Catalogs {
    pub fn read(self: &Arc<Self>, settings: Settings) -> Reply {
        let key = Key::from(&settings);
        let catalogs = Arc::clone(self);
        self.get(key.clone(), move || {
            if !matches!(settings.kernel.as_str(), "pi" | "codex" | "claude") {
                let (rows, prepared) = crate::engine::probe::prepare(settings)?;
                // Keep at most one idle CLI, independently of the larger list cache.
                *catalogs.prepared.lock().unwrap() = Some((key, prepared));
                return Ok((rows, true));
            }
            let (rows, complete) = connection::models(&settings)?;
            Ok((serde_json::json!(rows), complete))
        })
    }

    pub fn verify_switch(&self, settings: &Settings) -> Result<(), String> {
        let key = Key::from(settings);
        if matches!(settings.kernel.as_str(), "pi" | "codex" | "claude") || !settings.thinking_effort.is_empty() {
            return connection::probe(settings);
        }
        // The user may apply while discovery is still opening the session.
        let pending = {
            let mut entries = self.entries.lock().unwrap();
            entries.get_mut(&key).and_then(|entry| entry.loading.as_mut()).map(|waiters| {
                let (tx, rx) = mpsc::channel();
                waiters.push(tx);
                rx
            })
        };
        if let Some(rx) = pending {
            rx.recv().map_err(|_| "模型查询已停止")??;
        }
        let prepared = self.prepared.lock().unwrap().as_ref()
            .filter(|(k, _)| *k == key).map(|(_, p)| p.clone());
        if let Some(peer) = prepared
            && let Some(result) = peer.check(&settings.acp_model)
        {
            return result;
        }
        connection::probe(settings)
    }

    fn get(
        self: &Arc<Self>,
        key: Key,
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
        let entry = entries.entry(key.clone()).or_default();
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
        cache.get(key.clone(), || Ok((json!(1), true))).unwrap();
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
        let first = cache.get(key.clone(), move || {
            wait.recv_timeout(Duration::from_secs(5)).unwrap();
            Ok((json!(2), true))
        });
        assert_eq!(first, Ok(json!(1)));
        assert_eq!(cache.get(key.clone(), || unreachable!()), Ok(json!(1)));
        send.send(()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while cache.entries.lock().unwrap()[&key].loading.is_some() {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(cache.get(key.clone(), || unreachable!()), Ok(json!(2)));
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
            cache.get(key.clone(), || Ok((json!(3), false))),
            Ok(json!(3))
        );
        assert_eq!(cache.get(key, || Ok((json!(4), true))), Ok(json!(4)));
    }
}
