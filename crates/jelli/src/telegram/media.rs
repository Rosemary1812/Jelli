use super::*;
use image::{ImageFormat, ImageReader};
use std::io::Cursor;
use std::path::Path;

const MB: usize = 1024 * 1024;

fn invalid() -> ApiError {
    ApiError {
        code: 400,
        retry_after: 0,
        message: "无法导入图片，请发送 20 MB 以内的 JPEG、PNG 或 WebP".into(),
    }
}

fn decode(bytes: &[u8]) -> Result<(image::DynamicImage, ImageFormat), ApiError> {
    let format = image::guess_format(bytes).map_err(|_| invalid())?;
    if !matches!(
        format,
        ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP
    ) {
        return Err(invalid());
    }
    let (width, height) = ImageReader::with_format(Cursor::new(bytes), format)
        .into_dimensions()
        .map_err(|_| invalid())?;
    if width == 0
        || height == 0
        || width.max(height) > 16384
        || u64::from(width) * u64::from(height) > 32_000_000
    {
        return Err(invalid());
    }
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(160 * 1024 * 1024);
    reader.limits(limits);
    Ok((reader.decode().map_err(|_| invalid())?, format))
}

pub(super) fn import(
    bot: &dyn Bot,
    root: &Path,
    msg: &Value,
    generation: &str,
    uid: i64,
) -> Result<Option<PathBuf>, ApiError> {
    let selected = if let Some(sizes) = msg["photo"].as_array() {
        sizes
            .iter()
            .max_by_key(|s| {
                s["width"]
                    .as_u64()
                    .unwrap_or(0)
                    .saturating_mul(s["height"].as_u64().unwrap_or(0))
            })
            .ok_or_else(invalid)?
    } else if let Some(doc) = msg.get("document") {
        if !matches!(
            doc["mime_type"].as_str(),
            Some("image/jpeg" | "image/png" | "image/webp")
        ) {
            return Err(invalid());
        }
        doc
    } else {
        return Ok(None);
    };
    if selected["file_size"].as_u64().unwrap_or(0) > 20 * MB as u64 {
        return Err(invalid());
    }
    let id = selected["file_id"].as_str().ok_or_else(invalid)?;
    let info = bot.call("getFile", json!({"file_id":id}))?;
    if info["file_size"].as_u64().unwrap_or(0) > 20 * MB as u64 {
        return Err(invalid());
    }
    let bytes = bot.download(info["file_path"].as_str().ok_or_else(invalid)?)?;
    let (picture, format) = decode(&bytes)?;
    let (data, extension) = if bytes.len() > 5 * MB {
        // The existing attachment_read tool only inlines up to five MiB.
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 85)
            .encode_image(&picture.thumbnail(2048, 2048).to_rgb8())
            .map_err(|_| invalid())?;
        if jpeg.len() > 5 * MB {
            return Err(invalid());
        }
        (jpeg, "jpg")
    } else {
        (
            bytes,
            match format {
                ImageFormat::Png => "png",
                ImageFormat::WebP => "webp",
                _ => "jpg",
            },
        )
    };
    let dir = root.join("attachments");
    fs::create_dir_all(&dir).map_err(|_| invalid())?;
    if dir.is_symlink()
        || dir.canonicalize().ok() != root.canonicalize().ok().map(|p| p.join("attachments"))
    {
        return Err(invalid());
    }
    let path = dir.join(format!("telegram-{generation}-{uid}.{extension}"));
    let mut temp = tempfile::NamedTempFile::new_in(&dir).map_err(|_| invalid())?;
    temp.write_all(&data).map_err(|_| invalid())?;
    temp.as_file().sync_all().map_err(|_| invalid())?;
    temp.persist(&path).map_err(|_| invalid())?;
    Ok(Some(path))
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Output {
    presentation: String,
    filename: String,
}
impl Output {
    pub(super) fn from_file(group: &Presentation, item: &Value) -> Option<Self> {
        // Accept only explicitly archived result copies. Never upload arbitrary
        // local paths from Markdown, tool output, picker entries or old inputs.
        if group.kind != "files"
            || group.version != 1
            || item["origin"] == "attachment"
            || item["kind"] != "image"
        {
            return None;
        }
        let source = Path::new(item["path"].as_str()?);
        let filename = source.file_name()?.to_str()?;
        let file_id = item["id"].as_str()?;
        Uuid::parse_str(file_id).ok()?;
        Uuid::parse_str(&group.id).ok()?;
        if !filename.starts_with(&format!("{file_id}-"))
            || source.parent()?.file_name()?.to_str()? != group.id
        {
            return None;
        }
        Some(Self {
            presentation: group.id.clone(),
            filename: filename.to_owned(),
        })
    }

    pub(super) fn send(&self, bot: &dyn Bot, root: &Path, args: Value) -> Result<Value, ApiError> {
        let unavailable = || ApiError {
            code: 400,
            retry_after: 0,
            message: "结果图片无法发送，请在电脑上查看".into(),
        };
        let base = root
            .canonicalize()
            .map_err(|_| unavailable())?
            .join("presentations");
        if Uuid::parse_str(&self.presentation).is_err()
            || Path::new(&self.filename)
                .file_name()
                .and_then(|f| f.to_str())
                != Some(&self.filename)
        {
            return Err(unavailable());
        }
        let path = base.join(&self.presentation).join(&self.filename);
        if !path.is_file() || path.canonicalize().ok().as_ref() != Some(&path) {
            return Err(unavailable());
        }
        let mut data = Vec::new();
        File::open(path)
            .and_then(|f| f.take((50 * MB + 1) as u64).read_to_end(&mut data))
            .map_err(|_| unavailable())?;
        if data.len() > 50 * MB {
            return Err(unavailable());
        }
        let (img, format) = decode(&data).map_err(|_| unavailable())?;
        let (w, h) = (img.width(), img.height());
        let name = match format {
            ImageFormat::Png => "result.png",
            ImageFormat::Jpeg => "result.jpg",
            _ => "result.webp",
        };
        if data.len() <= 10 * MB
            && w + h <= 10000
            && w.max(h) <= 20 * w.min(h)
            && format != ImageFormat::WebP
        {
            bot.upload("sendPhoto", args, "photo", name, data)
        } else {
            bot.upload("sendDocument", args, "document", name, data)
        }
    }
}
