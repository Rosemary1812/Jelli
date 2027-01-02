use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub fn save(html: &str) -> Result<String, String> {
    let home = std::env::home_dir().ok_or("找不到用户主目录")?;
    let path = write_page(&home.join("Downloads"), html)
        .map_err(|error| format!("无法保存 HTML 文件：{error}"))?;
    Ok(path.to_string_lossy().into_owned())
}

fn write_page(directory: &Path, html: &str) -> io::Result<PathBuf> {
    fs::create_dir_all(directory)?;
    for number in 1.. {
        let path = directory.join(if number == 1 {
            "Jelli.html".into()
        } else {
            format!("Jelli ({number}).html")
        });
        let mut file = match File::create_new(&path) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            result => result?,
        };
        if let Err(error) = file.write_all(html.as_bytes()) {
            drop(file);
            let _ = fs::remove_file(&path);
            return Err(error);
        }
        return Ok(path);
    }
    unreachable!()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exports_keep_previous_files() {
        let directory = std::env::temp_dir().join(format!("jelli-html-{}", std::process::id()));
        fs::create_dir(&directory).unwrap();
        let first = write_page(&directory, "旧文件").unwrap();
        let second = write_page(&directory, "<p>新页面</p>").unwrap();
        assert_ne!(first, second);
        assert_eq!(second.extension().unwrap(), "html");
        assert_eq!(fs::read_to_string(&first).unwrap(), "旧文件");
        assert_eq!(fs::read_to_string(&second).unwrap(), "<p>新页面</p>");
        assert!(write_page(&first, "invalid").is_err());
        fs::remove_dir_all(directory).unwrap();
    }
}
