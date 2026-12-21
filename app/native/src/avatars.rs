use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, imageops::FilterType};
use std::{
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

const FORMAT_ERROR: &str = "请选择有效的 PNG、JPEG 或 WebP 图片";
const SIZE_ERROR: &str = "头像图片过大，请缩小后重试";
const INVALID: &str = "头像已失效，请重新选择图片";

fn io_error(e: std::io::Error) -> String {
    e.to_string()
}
fn valid(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|v| v.to_string() == id)
}

pub(super) fn path(root: &Path, id: &str) -> String {
    if !valid(id) {
        return String::new();
    }
    root.join("avatars")
        .join(format!("{id}.png"))
        .to_string_lossy()
        .into_owned()
}

fn staging(root: &Path) -> PathBuf {
    root.join("avatars").join("pending")
}

fn stage(root: &Path, image: DynamicImage) -> Result<String, String> {
    let dir = staging(root);
    fs::create_dir_all(&dir).map_err(io_error)?;
    let file = dir.join(format!("{}.png", Uuid::new_v4()));
    if let Err(e) = image.save(&file) {
        let _ = fs::remove_file(&file);
        return Err(e.to_string());
    }
    Ok(file.to_string_lossy().into_owned())
}

fn staged_id<'a>(root: &Path, file: &'a Path) -> Result<&'a str, String> {
    let id = file
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|id| valid(id))
        .ok_or(INVALID)?;
    if file != staging(root).join(format!("{id}.png"))
        || !file.symlink_metadata().is_ok_and(|m| m.is_file())
    {
        return Err(INVALID.into());
    }
    Ok(id)
}

pub(super) fn prepare(root: &Path, file: &Path) -> Result<String, String> {
    let f = fs::File::open(file).map_err(io_error)?;
    let meta = f.metadata().map_err(io_error)?;
    if !meta.is_file() || meta.len() > 20 * 1024 * 1024 {
        return Err("请选择不超过 20 MB 的普通文件".into());
    }
    let mut reader = ImageReader::new(std::io::BufReader::new(f))
        .with_guessed_format()
        .map_err(io_error)?;
    if !matches!(
        reader.format(),
        Some(ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP)
    ) {
        return Err(FORMAT_ERROR.into());
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| FORMAT_ERROR)?;
    if decoder.total_bytes() > 192 * 1024 * 1024 {
        return Err(SIZE_ERROR.into());
    }
    let orientation = decoder.orientation().map_err(|_| FORMAT_ERROR)?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| FORMAT_ERROR)?;
    image.apply_orientation(orientation);
    if image.width().max(image.height()) > 1536 {
        image = image.thumbnail(1536, 1536)
    }
    stage(root, image)
}

pub(super) fn crop(root: &Path, file: &Path, x: u32, y: u32, side: u32) -> Result<String, String> {
    staged_id(root, file)?;
    let image = image::open(file).map_err(|_| INVALID)?;
    if side == 0
        || side > image.width().saturating_sub(x)
        || side > image.height().saturating_sub(y)
    {
        return Err("请在图片内裁剪头像".into());
    }
    let size = side.min(512);
    stage(
        root,
        image
            .crop_imm(x, y, side, side)
            .resize_exact(size, size, FilterType::Lanczos3),
    )
}

pub(super) fn discard(root: &Path, file: &Path) -> Result<(), String> {
    staged_id(root, file)?;
    fs::remove_file(file).map_err(io_error)
}

// The daemon promotes a pending crop when it accepts the identity change.
pub(super) fn pending_id(root: &Path, photo: &str) -> Result<String, String> {
    if photo.is_empty() {
        return Ok(String::new());
    }
    staged_id(root, Path::new(photo)).map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_crop_survives_source_removal_and_can_be_discarded() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir_all(&root).unwrap();
        let source = root.join("source.png");
        let mut image = image::RgbaImage::new(900, 600);
        image.put_pixel(45, 10, image::Rgba([128, 40, 77, 255]));
        image.save(&source).unwrap();
        let preview = prepare(&root, &source).unwrap();
        assert!(discard(&root, &source).is_err());
        fs::remove_file(&source).unwrap();
        assert!(crop(&root, Path::new(&preview), u32::MAX, 2, 3).is_err());
        let photo = crop(&root, Path::new(&preview), 45, 10, 200).unwrap();
        let id = pending_id(&root, &photo).unwrap();
        assert_eq!(pending_id(&root, &photo).unwrap(), id);
        discard(&root, Path::new(&preview)).unwrap();

        let saved = path(&root, &id);
        assert!(discard(&root, Path::new(&saved)).is_err());
        assert_eq!(path(&root, "../source"), "");
        assert!(!Path::new(&saved).exists());
        let pixels = image::open(&photo).unwrap().to_rgba8();
        assert_eq!(pixels.dimensions(), (200, 200));
        assert_eq!(pixels.get_pixel(0, 0).0, [128, 40, 77, 255]);
        discard(&root, Path::new(&photo)).unwrap();
        assert!(pending_id(&root, &photo).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
