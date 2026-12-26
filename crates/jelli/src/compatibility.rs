use std::{
    env::{self, VarError},
    ffi::OsString,
    path::{Path, PathBuf},
};

fn lookup(key: &str, get: impl Fn(&str) -> Option<OsString>) -> Option<OsString> {
    get(key).or_else(|| match key {
        "JELLI_ENGINE" => get("TIDEPOOL_ENGINE"),
        _ => get(&format!("PERSONAL_{}", key.strip_prefix("JELLI_")?)),
    })
}

pub fn env_os(key: &str) -> Option<OsString> {
    lookup(key, |name| env::var_os(name))
}

pub fn env_var(key: &str) -> Result<String, VarError> {
    env_os(key)
        .ok_or(VarError::NotPresent)?
        .into_string()
        .map_err(VarError::NotUnicode)
}

const DB: &str = "jelli.sqlite";
const LEGACY_DB: &str = "personal.sqlite";

// Keep the database, SQLite sidecars, daemon lock and absolute attachment paths
// together. Never copy or rename a workspace during startup.
pub fn database_path(root: &Path) -> PathBuf {
    let current = root.join(DB);
    let legacy = root.join(LEGACY_DB);
    if !current.exists() && legacy.exists() {
        legacy
    } else {
        current
    }
}

pub fn is_database_file(name: &str) -> bool {
    name.starts_with(DB) || name.starts_with(LEGACY_DB)
}

fn default_dir(support: &Path) -> PathBuf {
    let current = support.join("Jelli");
    let legacy = support.join("PersonalNSH");
    if !database_path(&current).exists() && database_path(&legacy).exists() {
        legacy
    } else {
        current
    }
}

pub fn data_dir() -> PathBuf {
    env_os("JELLI_HOME").map(PathBuf::from).unwrap_or_else(|| {
        #[cfg(windows)]
        let support = env::var_os("LOCALAPPDATA").map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| std::env::home_dir().expect("Missing user profile").join("AppData/Local"));
        #[cfg(not(windows))]
        let support = PathBuf::from(env::var_os("HOME").unwrap_or_default()).join("Library/Application Support");
        default_dir(&support)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn existing_database_wins_over_empty_new_directory() {
        let temp = tempfile::tempdir().unwrap();
        let support = temp.path();
        let current = support.join("Jelli");
        let legacy = support.join("PersonalNSH");
        assert_eq!(default_dir(support), current);
        assert_eq!(database_path(&current), current.join(DB));
        fs::create_dir(&current).unwrap();
        fs::create_dir(&legacy).unwrap();
        fs::write(legacy.join(LEGACY_DB), "old").unwrap();
        assert_eq!(default_dir(support), legacy);
        assert_eq!(database_path(&legacy), legacy.join(LEGACY_DB));
        fs::write(current.join(DB), "new").unwrap();
        assert_eq!(default_dir(support), current);
        assert_eq!(fs::read(legacy.join(LEGACY_DB)).unwrap(), b"old");
    }

    #[test]
    fn aliases_only_apply_when_the_new_variable_is_absent() {
        let old = |key: &str| match key {
            "PERSONAL_HOME" => Some(OsString::from("old")),
            "TIDEPOOL_ENGINE" => Some(OsString::from("1")),
            _ => None,
        };
        assert_eq!(lookup("JELLI_HOME", old), Some("old".into()));
        assert_eq!(lookup("JELLI_ENGINE", old), Some("1".into()));
        assert_eq!(
            lookup("JELLI_HOME", |key| Some(key.into())),
            Some("JELLI_HOME".into())
        );
    }
}
