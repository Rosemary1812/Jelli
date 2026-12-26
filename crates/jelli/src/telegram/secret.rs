//! Bot credentials never enter the workspace database, subprocess arguments or environment.
use std::path::Path;

const STORAGE: &str = "无法访问 Telegram 凭据，请检查系统凭据存储";

#[cfg(any(windows, target_os = "macos"))]
fn workspace(root: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let path = root.canonicalize().map_err(|_| STORAGE)?;
    Ok(format!(
        "{:x}",
        Sha256::digest(path.as_os_str().as_encoded_bytes())
    ))
}

pub(super) fn save(root: &Path, token: &str) -> Result<(), String> {
    if token.is_empty() || token.len() > 1024 {
        return Err("Telegram Token 无效".into());
    }
    vault::save(root, token.as_bytes())
}

pub(super) fn load(root: &Path) -> Result<Option<String>, String> {
    vault::load(root)?
        .map(|data| String::from_utf8(data).map_err(|_| STORAGE.into()))
        .transpose()
}

pub(super) fn remove(root: &Path) -> Result<(), String> {
    vault::remove(root)
}

#[cfg(target_os = "macos")]
mod vault {
    use super::*;
    use security_framework::passwords::{
        PasswordOptions, delete_generic_password, generic_password, set_generic_password,
    };

    const SERVICE: &str = "Jelli Telegram Bot";
    const ITEM_NOT_FOUND: i32 = -25300; // errSecItemNotFound

    pub(super) fn save(root: &Path, token: &[u8]) -> Result<(), String> {
        set_generic_password(SERVICE, &workspace(root)?, token).map_err(|_| STORAGE.into())
    }

    pub(super) fn load(root: &Path) -> Result<Option<Vec<u8>>, String> {
        let options = PasswordOptions::new_generic_password(SERVICE, &workspace(root)?);
        match generic_password(options) {
            Ok(data) => Ok(Some(data)),
            Err(e) if e.code() == ITEM_NOT_FOUND => Ok(None),
            Err(_) => Err(STORAGE.into()),
        }
    }

    pub(super) fn remove(root: &Path) -> Result<(), String> {
        match delete_generic_password(SERVICE, &workspace(root)?) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == ITEM_NOT_FOUND => Ok(()),
            Err(_) => Err(STORAGE.into()),
        }
    }

    #[test]
    #[ignore = "writes a temporary test item to the macOS login keychain"]
    fn keychain_workspace_lifecycle() {
        struct Cleanup<'a>(&'a Path);
        impl Drop for Cleanup<'_> {
            fn drop(&mut self) {
                let _ = super::remove(self.0);
            }
        }

        let first = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let root = first.path();
        assert!(super::load(root).unwrap().is_none());
        let _cleanup = Cleanup(root);
        super::save(root, "test-only").unwrap();
        assert_eq!(super::load(root).unwrap().as_deref(), Some("test-only"));
        assert!(super::load(other.path()).unwrap().is_none());
        super::save(root, "replacement").unwrap();
        assert_eq!(super::load(root).unwrap().as_deref(), Some("replacement"));
        super::remove(root).unwrap();
        super::remove(root).unwrap();
        assert!(super::load(root).unwrap().is_none());
    }
}

#[cfg(windows)]
mod vault {
    use super::*;
    use std::{
        fs::{self, OpenOptions},
        io::{ErrorKind, Read, Write},
        os::windows::fs::{MetadataExt, OpenOptionsExt},
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
        },
        Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT},
    };

    const FILE: &str = "telegram.dpapi";
    const LIMIT: u64 = 64 * 1024;

    fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr().cast_mut(),
        }
    }

    fn dpapi(root: &Path, input: &[u8], protect: bool) -> Result<Vec<u8>, String> {
        // Bind to this workspace in addition to DPAPI's default current-user scope.
        let account = workspace(root)?;
        let entropy = blob(account.as_bytes());
        let source = blob(input);
        let mut out = CRYPT_INTEGER_BLOB::default();
        // SAFETY: DPAPI reads the two bounded input buffers synchronously and allocates
        // the output with LocalAlloc. No plaintext description or UI is requested.
        unsafe {
            let ok = if protect {
                CryptProtectData(
                    &source,
                    null(),
                    &entropy,
                    null(),
                    null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut out,
                )
            } else {
                CryptUnprotectData(
                    &source,
                    null_mut(),
                    &entropy,
                    null(),
                    null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut out,
                )
            };
            if ok == 0 || out.pbData.is_null() {
                return Err(STORAGE.into());
            }
            let result = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
            let copy = result.to_vec();
            if !protect {
                for byte in result {
                    std::ptr::write_volatile(byte, 0);
                }
            }
            LocalFree(out.pbData.cast());
            Ok(copy)
        }
    }

    pub(super) fn save(root: &Path, token: &[u8]) -> Result<(), String> {
        // The daemon restricts the root ACL to this user before starting any workers.
        let data = dpapi(root, token, true)?;
        let mut temp = tempfile::NamedTempFile::new_in(root).map_err(|_| STORAGE)?;
        temp.write_all(&data).map_err(|_| STORAGE)?;
        temp.as_file().sync_all().map_err(|_| STORAGE)?;
        temp.persist(root.join(FILE)).map_err(|_| STORAGE)?;
        Ok(())
    }

    pub(super) fn load(root: &Path) -> Result<Option<Vec<u8>>, String> {
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(root.join(FILE))
        {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(STORAGE.into()),
        };
        let meta = file.metadata().map_err(|_| STORAGE)?;
        if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(STORAGE.into());
        }
        let mut data = Vec::new();
        file.take(LIMIT + 1)
            .read_to_end(&mut data)
            .map_err(|_| STORAGE)?;
        if data.is_empty() || data.len() as u64 > LIMIT {
            return Err(STORAGE.into());
        }
        dpapi(root, &data, false).map(Some)
    }

    pub(super) fn remove(root: &Path) -> Result<(), String> {
        match fs::remove_file(root.join(FILE)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(_) => Err(STORAGE.into()),
        }
    }

    #[test]
    fn credentials_are_encrypted_bound_replaceable_and_revocable() {
        let first = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let root = first.path();
        assert!(super::load(root).unwrap().is_none());
        let fake = "telegram-storage-test-only";
        super::save(root, fake).unwrap();
        let encrypted = fs::read(root.join(FILE)).unwrap();
        assert!(!encrypted.windows(fake.len()).any(|b| b == fake.as_bytes()));
        assert_eq!(super::load(root).unwrap().as_deref(), Some(fake));
        fs::write(other.path().join(FILE), &encrypted).unwrap();
        assert_eq!(super::load(other.path()).unwrap_err(), STORAGE);
        super::save(root, "replacement").unwrap();
        assert_eq!(super::load(root).unwrap().as_deref(), Some("replacement"));
        fs::write(root.join(FILE), fake).unwrap();
        assert_eq!(super::load(root).unwrap_err(), STORAGE);
        super::remove(root).unwrap();
        super::remove(root).unwrap();
        assert!(super::load(root).unwrap().is_none());
    }
}

// No plaintext fallback on platforms without an implemented secure store.
#[cfg(not(any(windows, target_os = "macos")))]
mod vault {
    use super::*;
    pub(super) fn save(_: &Path, _: &[u8]) -> Result<(), String> {
        Err(STORAGE.into())
    }
    pub(super) fn load(_: &Path) -> Result<Option<Vec<u8>>, String> {
        Ok(None)
    }
    pub(super) fn remove(_: &Path) -> Result<(), String> {
        Ok(())
    }
}
