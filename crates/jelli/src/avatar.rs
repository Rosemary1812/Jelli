use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, imageops::FilterType};
use std::{fs, path::Path};

const FORMAT_ERROR: &str = "请选择有效的 PNG、JPEG 或 WebP 图片";
const SIZE_ERROR: &str = "头像图片过大，请缩小后重试";

fn io_error(e: std::io::Error) -> String {
    e.to_string()
}

pub fn decode(file: &Path) -> Result<DynamicImage, String> {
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
    Ok(image)
}

pub fn crop(image: DynamicImage, x: u32, y: u32, side: u32) -> Result<DynamicImage, String> {
    if side == 0
        || side > image.width().saturating_sub(x)
        || side > image.height().saturating_sub(y)
    {
        return Err("请在图片内裁剪头像".into());
    }
    let size = side.min(512);
    Ok(image
        .crop_imm(x, y, side, side)
        .resize_exact(size, size, FilterType::Lanczos3))
}
