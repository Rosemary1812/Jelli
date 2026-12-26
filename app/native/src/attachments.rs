use std::fs;
use std::path::{Path, PathBuf};

const MAX_BYTES: u64 = 20 * 1024 * 1024;

pub(super) fn local_paths(uris: Vec<String>) -> Result<Vec<PathBuf>, String> {
    uris.into_iter()
        .map(|uri| {
            let path = nsh_core::access::file_url_path(&uri).ok_or("只能粘贴本地文件")?;
            #[cfg(windows)]
            if !matches!(path.components().next(), Some(std::path::Component::Prefix(p))
                if matches!(p.kind(), std::path::Prefix::Disk(_))) {
                return Err("只能粘贴本地文件".into());
            }
            Ok(path)
        })
        .collect()
}

pub(super) fn store(
    root: &Path,
    paths: Vec<PathBuf>,
    images: Vec<Vec<u8>>,
) -> Result<String, String> {
    let count = paths.len() + images.len();
    if count == 0 {
        return Ok(String::new());
    }
    if count > 10 {
        return Err("一次最多添加 10 个文件".into());
    }
    for path in &paths {
        let meta = fs::metadata(path).map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.len() > MAX_BYTES {
            return Err("请选择不超过 20 MB 的普通文件".into());
        }
    }
    if images
        .iter()
        .any(|image| image.is_empty() || image.len() as u64 > MAX_BYTES)
    {
        return Err("请粘贴不超过 20 MB 的非空图片".into());
    }

    let dir = root
        .join("attachments")
        .join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let result = (|| {
        let mut lines = Vec::with_capacity(count);
        for path in paths {
            let name = path.file_name().ok_or("文件没有名称")?.to_string_lossy();
            let dest = dir.join(format!("{}-{name}", lines.len()));
            fs::copy(path, &dest).map_err(|e| e.to_string())?;
            lines.push(format!("- `{}`", dest.display()));
        }
        for bytes in images {
            let image = nsh_core::PastedFile::image(bytes);
            let dest = dir.join(format!("{}-{}", lines.len(), image.name));
            fs::write(&dest, image.data).map_err(|e| e.to_string())?;
            lines.push(format!("- `{}`", dest.display()));
        }
        Ok(lines.join("\n"))
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(dir);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_local_file_urls_only() {
        #[cfg(windows)]
        {
            assert_eq!(local_paths(vec!["file:///C:/tmp/a%20b.txt".into()]).unwrap(),
                [PathBuf::from("C:/tmp/a b.txt")]);
            assert!(local_paths(vec!["file://server/share/test".into()]).is_err());
        }
        #[cfg(unix)]
        assert_eq!(
            local_paths(vec!["file:///tmp/a%20b.txt".into()]).unwrap(),
            [PathBuf::from("/tmp/a b.txt")]
        );
        assert!(local_paths(vec!["https://example.org/a".into()]).is_err());
    }

    #[test]
    fn pasted_files_and_images_share_the_draft_format_and_limits() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let file = root.join("文 档.txt");
        fs::write(&file, "text").unwrap();
        let png = b"\x89PNG\r\n\x1a\n".to_vec();
        let jpeg = vec![255, 216, 255];
        assert!(store(&root, vec![file.clone(); 10], vec![png.clone()]).is_err());
        assert!(store(&root, vec![root.clone()], vec![]).is_err());
        assert!(store(&root, vec![], vec![vec![0; MAX_BYTES as usize + 1]]).is_err());
        assert!(!root.join("attachments").exists());

        let draft = store(&root, vec![file.clone()], vec![png.clone(), jpeg.clone()]).unwrap();
        fs::remove_file(file).unwrap();
        let dir = fs::read_dir(root.join("attachments"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let names = ["0-文 档.txt", "1-image.png", "2-image.jpg"];
        assert_eq!(
            draft,
            names
                .map(|name| format!("- `{}`", dir.join(name).display()))
                .join("\n")
        );
        assert_eq!(fs::read(dir.join(names[0])).unwrap(), b"text");
        assert_eq!(fs::read(dir.join(names[1])).unwrap(), png);
        assert_eq!(fs::read(dir.join(names[2])).unwrap(), jpeg);
        fs::remove_dir_all(root).unwrap();
    }
}
