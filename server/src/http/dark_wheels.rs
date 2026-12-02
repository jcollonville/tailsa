// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! The local wheel `local-gemini19-black`: Tesla's official Gemini 19" render
//! with the rims darkened on our side.
//!
//! Tesla draws no black Gemini 19". The server asks the compositor twice, with
//! the same model, trim, paint, view and size: once with `WY19B` (Gemini 19) and
//! once with `WY0S`, a code the compositor does not know, which answers with the
//! same car without wheels. The pixels that differ are the wheels. There the
//! Gemini render is desaturated and its luminance multiplied by
//! [`DARKEN_FACTOR`], so the reflections stay. The code of this local wheel is
//! never sent to Tesla.
//!
//! The mask is the grey-level difference of the two renders (over a white
//! background) at or above [`DIFF_THRESHOLD`], grown by one pixel (3×3 maximum)
//! and softened by a Gaussian blur of [`BLUR_SIGMA`]. If it covers less than
//! [`MIN_COVERAGE_PERCENT`] or more than [`MAX_COVERAGE_PERCENT`] of the image,
//! Tesla changed its renders: no image is produced and the option is not offered.

use std::io::Cursor;

/// Code stored in `vehicles.wheel_render` and used in `?wheel=`. Not a Tesla code.
pub(crate) const LOCAL_GEMINI19_BLACK: &str = "local-gemini19-black";
/// Tesla wheel the dark version starts from.
pub(crate) const BASE_WHEEL: &str = "WY19B";
/// Unknown to the compositor, which draws the car without wheels.
pub(crate) const NO_WHEEL: &str = "WY0S";
/// Smallest grey-level difference (out of 255) that counts as a wheel pixel.
pub(crate) const DIFF_THRESHOLD: u8 = 18;
/// Radius of the dilation of the binary mask: 1 pixel is a 3×3 maximum.
pub(crate) const DILATE_RADIUS: usize = 1;
/// Standard deviation, in pixels, of the Gaussian blur that softens the mask edges.
pub(crate) const BLUR_SIGMA: f32 = 1.0;
/// Luminance of the darkened rims relative to the Gemini render.
pub(crate) const DARKEN_FACTOR: f32 = 0.28;
/// Half-width of the blur kernel: three standard deviations.
const KERNEL_RADIUS: u8 = 3;
/// The mask must cover at least this share of the image, in percent.
pub(crate) const MIN_COVERAGE_PERCENT: usize = 1;
/// The mask must cover at most this share of the image, in percent.
pub(crate) const MAX_COVERAGE_PERCENT: usize = 15;
/// Largest image accepted, in pixels. A render of size 800 holds about 300 000.
const MAX_PIXELS: usize = 4 * 1024 * 1024;

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub(crate) enum DarkenError {
    #[error("not a decodable PNG")]
    Decode,
    #[error("the two renders differ in size")]
    SizeMismatch,
    #[error("image too large")]
    TooLarge,
    #[error("the wheel mask covers {0}% of the image")]
    Coverage(usize),
    #[error("PNG encoding failed")]
    Encode,
}

/// A decoded 8-bit RGBA image.
struct Image {
    width: usize,
    height: usize,
    pixels: Vec<[u8; 4]>,
}

fn decode(bytes: &[u8]) -> Result<Image, DarkenError> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(|_| DarkenError::Decode)?;
    let info = reader.info();
    let (width, height) = (info.width as usize, info.height as usize);
    if width
        .checked_mul(height)
        .is_none_or(|n| n == 0 || n > MAX_PIXELS)
    {
        return Err(DarkenError::TooLarge);
    }
    let size = reader.output_buffer_size().ok_or(DarkenError::TooLarge)?;
    let mut raw = vec![0; size];
    let frame = reader
        .next_frame(&mut raw)
        .map_err(|_| DarkenError::Decode)?;
    let raw = &raw[..frame.buffer_size()];
    let pixels: Vec<[u8; 4]> = match frame.color_type {
        png::ColorType::Rgba => raw.as_chunks::<4>().0.to_vec(),
        png::ColorType::Rgb => raw
            .as_chunks::<3>()
            .0
            .iter()
            .map(|p| [p[0], p[1], p[2], 255])
            .collect(),
        png::ColorType::GrayscaleAlpha => raw
            .as_chunks::<2>()
            .0
            .iter()
            .map(|p| [p[0], p[0], p[0], p[1]])
            .collect(),
        png::ColorType::Grayscale => raw.iter().map(|&g| [g, g, g, 255]).collect(),
        png::ColorType::Indexed => return Err(DarkenError::Decode),
    };
    if pixels.len() != width * height {
        return Err(DarkenError::Decode);
    }
    Ok(Image {
        width,
        height,
        pixels,
    })
}

fn encode(image: &Image) -> Result<Vec<u8>, DarkenError> {
    let (width, height) = (
        u32::try_from(image.width).map_err(|_| DarkenError::Encode)?,
        u32::try_from(image.height).map_err(|_| DarkenError::Encode)?,
    );
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(|_| DarkenError::Encode)?;
    let data: Vec<u8> = image.pixels.iter().flatten().copied().collect();
    writer
        .write_image_data(&data)
        .map_err(|_| DarkenError::Encode)?;
    writer.finish().map_err(|_| DarkenError::Encode)?;
    Ok(bytes)
}

/// Grey level of a pixel composited over a white background, 0 to 255.
fn grey_over_white(pixel: [u8; 4]) -> u32 {
    let alpha = u32::from(pixel[3]);
    let over = |channel: u8| u32::from(channel) * alpha + 255 * (255 - alpha);
    (299 * over(pixel[0]) + 587 * over(pixel[1]) + 114 * over(pixel[2])) / (1000 * 255)
}

/// Pixels whose grey level differs by [`DIFF_THRESHOLD`] or more.
fn difference(with: &Image, without: &Image) -> Vec<bool> {
    with.pixels
        .iter()
        .zip(&without.pixels)
        .map(|(a, b)| {
            grey_over_white(*a).abs_diff(grey_over_white(*b)) >= u32::from(DIFF_THRESHOLD)
        })
        .collect()
}

/// Maximum filter of side `2 * DILATE_RADIUS + 1`.
fn dilate(mask: &[bool], width: usize, height: usize) -> Vec<bool> {
    let reach = |centre: usize, limit: usize| {
        centre.saturating_sub(DILATE_RADIUS)..=(centre + DILATE_RADIUS).min(limit - 1)
    };
    (0..width * height)
        .map(|i| {
            let (x, y) = (i % width, i / width);
            reach(y, height).any(|ny| reach(x, width).any(|nx| mask[ny * width + nx]))
        })
        .collect()
}

/// Share of the image the mask covers, rounded down, in percent.
fn coverage_percent(mask: &[bool]) -> usize {
    mask.iter().filter(|&&on| on).count() * 100 / mask.len().max(1)
}

/// Normalised Gaussian weights from `-KERNEL_RADIUS` to `KERNEL_RADIUS`.
fn gaussian_kernel() -> Vec<f32> {
    let weights: Vec<f32> = (0..=2 * KERNEL_RADIUS)
        .map(|k| {
            let distance = f32::from(k) - f32::from(KERNEL_RADIUS);
            (-(distance * distance) / (2.0 * BLUR_SIGMA * BLUR_SIGMA)).exp()
        })
        .collect();
    let sum: f32 = weights.iter().sum();
    weights.into_iter().map(|w| w / sum).collect()
}

/// Separable Gaussian blur of a 0 to 1 mask, edges repeated.
fn soften(mask: &[bool], width: usize, height: usize) -> Vec<f32> {
    let kernel = gaussian_kernel();
    let radius = kernel.len() / 2;
    let blur = |source: &[f32], along_x: bool| -> Vec<f32> {
        (0..width * height)
            .map(|i| {
                let (x, y) = (i % width, i / width);
                kernel
                    .iter()
                    .enumerate()
                    .map(|(k, weight)| {
                        let (nx, ny) = if along_x {
                            ((x + k).saturating_sub(radius).min(width - 1), y)
                        } else {
                            (x, (y + k).saturating_sub(radius).min(height - 1))
                        };
                        source[ny * width + nx] * weight
                    })
                    .sum()
            })
            .collect()
    };
    let start: Vec<f32> = mask.iter().map(|&on| f32::from(u8::from(on))).collect();
    blur(&blur(&start, true), false)
}

/// `value` rounded and clamped to 0 to 255.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn to_u8(value: f32) -> u8 {
    // The clamp keeps the value in 0..=255, so the cast is exact; NaN casts to 0.
    value.round().clamp(0.0, 255.0) as u8
}

/// Desaturates `pixel`, scales its luminance by [`DARKEN_FACTOR`] and mixes the
/// result in by `weight` (0 keeps the pixel, 1 replaces it).
fn darkened(pixel: [u8; 4], weight: f32) -> [u8; 4] {
    let luma =
        0.299 * f32::from(pixel[0]) + 0.587 * f32::from(pixel[1]) + 0.114 * f32::from(pixel[2]);
    let target = luma * DARKEN_FACTOR;
    let mix = |channel: u8| {
        let channel = f32::from(channel);
        to_u8(channel + (target - channel) * weight)
    };
    [mix(pixel[0]), mix(pixel[1]), mix(pixel[2]), pixel[3]]
}

/// The Gemini 19" render (`with`) with its wheels darkened, `without` being the
/// same render without wheels. Both are PNG bytes of the same size.
pub(crate) fn darken_wheels(with: &[u8], without: &[u8]) -> Result<Vec<u8>, DarkenError> {
    let (mut gemini, bare) = (decode(with)?, decode(without)?);
    if (gemini.width, gemini.height) != (bare.width, bare.height) {
        return Err(DarkenError::SizeMismatch);
    }
    let mask = dilate(&difference(&gemini, &bare), gemini.width, gemini.height);
    let percent = coverage_percent(&mask);
    if !(MIN_COVERAGE_PERCENT..=MAX_COVERAGE_PERCENT).contains(&percent) {
        return Err(DarkenError::Coverage(percent));
    }
    let weights = soften(&mask, gemini.width, gemini.height);
    for (pixel, weight) in gemini.pixels.iter_mut().zip(weights) {
        if weight > 0.0 {
            *pixel = darkened(*pixel, weight);
        }
    }
    encode(&gemini)
}

/// Synthetic renders shared by the tests of this module and of the render cache.
#[cfg(test)]
pub(crate) mod sample {
    use std::io::Cursor;

    pub(crate) const W: usize = 40;
    pub(crate) const H: usize = 40;
    pub(crate) const BODY: [u8; 4] = [235, 235, 235, 255];
    pub(crate) const WELL: [u8; 4] = [0, 0, 0, 255];
    pub(crate) const CAP: [u8; 4] = [180, 150, 120, 255];

    pub(crate) fn png(f: impl Fn(usize, usize) -> [u8; 4]) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, 40, 40);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        let data: Vec<u8> = (0..W * H).flat_map(|i| f(i % W, i / W)).collect();
        writer.write_image_data(&data).unwrap();
        writer.finish().unwrap();
        bytes
    }

    pub(crate) fn pixels(bytes: &[u8]) -> Vec<[u8; 4]> {
        let mut reader = png::Decoder::new(Cursor::new(bytes)).read_info().unwrap();
        let mut buffer = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut buffer).unwrap();
        buffer.chunks(4).map(|p| [p[0], p[1], p[2], p[3]]).collect()
    }

    pub(crate) fn inside(x: usize, y: usize, radius: usize) -> bool {
        let (dx, dy) = (x.abs_diff(20), y.abs_diff(20));
        dx * dx + dy * dy <= radius * radius
    }

    /// A body with a wheel of radius 6 (about 7% of the image), then the same
    /// body with an empty wheel well.
    pub(crate) fn renders() -> (Vec<u8>, Vec<u8>) {
        let with = png(|x, y| if inside(x, y, 6) { CAP } else { BODY });
        let without = png(|x, y| if inside(x, y, 6) { WELL } else { BODY });
        (with, without)
    }
}

#[cfg(test)]
mod tests {
    use super::sample::{BODY, CAP, W, WELL, inside, pixels, png, renders};
    use super::*;

    #[test]
    fn the_blur_kernel_spans_three_sigma_and_sums_to_one() {
        assert!(f32::from(KERNEL_RADIUS) >= 3.0 * BLUR_SIGMA);
        let kernel = gaussian_kernel();
        assert_eq!(kernel.len(), 2 * usize::from(KERNEL_RADIUS) + 1);
        assert!((kernel.iter().sum::<f32>() - 1.0).abs() < 1e-5);
        assert!(kernel[usize::from(KERNEL_RADIUS)] > kernel[0]);
    }

    #[test]
    fn the_constants_are_the_agreed_recipe() {
        assert_eq!(LOCAL_GEMINI19_BLACK, "local-gemini19-black");
        assert_eq!(BASE_WHEEL, "WY19B");
        assert_eq!(NO_WHEEL, "WY0S");
        assert_eq!(DIFF_THRESHOLD, 18);
        assert_eq!(DILATE_RADIUS, 1);
        assert_eq!(BLUR_SIGMA, 1.0);
        assert_eq!(DARKEN_FACTOR, 0.28);
        assert_eq!((MIN_COVERAGE_PERCENT, MAX_COVERAGE_PERCENT), (1, 15));
    }

    #[test]
    fn the_rim_is_darkened_and_the_body_is_untouched() {
        let (with, without) = renders();
        let out = pixels(&darken_wheels(&with, &without).unwrap());
        assert_eq!(out[20 * W + 20][3], 255, "alpha is kept");
        let [r, g, b, _] = out[20 * W + 20];
        let luma = 0.299 * 180.0 + 0.587 * 150.0 + 0.114 * 120.0;
        let expected = i32::from(to_u8(luma * DARKEN_FACTOR));
        for channel in [r, g, b] {
            assert!(
                (i32::from(channel) - expected).abs() <= 1,
                "{channel} vs {expected}"
            );
        }
        assert_eq!(out[0], BODY, "far from the wheel nothing changes");
        assert_eq!(out[39 * W + 39], BODY);
    }

    #[test]
    fn reflections_survive_because_luminance_is_scaled_not_flattened() {
        let with = png(|x, y| match (inside(x, y, 6), x < 20) {
            (false, _) => BODY,
            (true, true) => [220, 220, 220, 255],
            (true, false) => [90, 90, 90, 255],
        });
        let (_, without) = renders();
        let out = pixels(&darken_wheels(&with, &without).unwrap());
        let (bright, dim) = (out[20 * W + 17][0], out[20 * W + 23][0]);
        assert!(bright > dim + 20, "{bright} vs {dim}");
        assert!(bright < 80, "still dark: {bright}");
    }

    #[test]
    fn edges_are_softened_between_the_rim_and_the_body() {
        let (with, without) = renders();
        let out = pixels(&darken_wheels(&with, &without).unwrap());
        let row = &out[20 * W..21 * W];
        let ring = &row[20 + 7..20 + 11];
        assert!(
            ring.iter().any(|p| p[0] > 70 && p[0] < 235),
            "an intermediate step exists: {ring:?}"
        );
    }

    fn grey_wheel(level: u8) -> Vec<u8> {
        png(|x, y| {
            if inside(x, y, 6) {
                [level, level, level, 255]
            } else {
                BODY
            }
        })
    }

    #[test]
    fn a_difference_below_the_threshold_is_not_a_wheel() {
        let below = grey_wheel(152 - (DIFF_THRESHOLD - 1));
        assert_eq!(
            darken_wheels(&grey_wheel(152), &below),
            Err(DarkenError::Coverage(0))
        );
    }

    #[test]
    fn a_difference_at_the_threshold_is_a_wheel() {
        let at = grey_wheel(152 - DIFF_THRESHOLD);
        let out = pixels(&darken_wheels(&grey_wheel(152), &at).unwrap());
        assert!(out[20 * W + 20][0] < 60, "{:?}", out[20 * W + 20]);
    }

    #[test]
    fn identical_renders_are_refused() {
        let (with, _) = renders();
        assert_eq!(darken_wheels(&with, &with), Err(DarkenError::Coverage(0)));
    }

    #[test]
    fn a_mask_over_fifteen_percent_is_refused() {
        let with = png(|x, y| if inside(x, y, 12) { CAP } else { BODY });
        let without = png(|x, y| if inside(x, y, 12) { WELL } else { BODY });
        assert!(matches!(
            darken_wheels(&with, &without),
            Err(DarkenError::Coverage(percent)) if percent > MAX_COVERAGE_PERCENT
        ));
    }

    #[test]
    fn a_mask_under_one_percent_is_refused() {
        let with = png(|x, y| if inside(x, y, 0) { CAP } else { BODY });
        let without = png(|x, y| if inside(x, y, 0) { WELL } else { BODY });
        assert!(matches!(
            darken_wheels(&with, &without),
            Err(DarkenError::Coverage(percent)) if percent < MIN_COVERAGE_PERCENT
        ));
    }

    #[test]
    fn the_garbage_and_mismatched_images_are_errors_not_panics() {
        let (with, without) = renders();
        assert_eq!(darken_wheels(b"nope", &without), Err(DarkenError::Decode));
        assert_eq!(darken_wheels(&with, b""), Err(DarkenError::Decode));
        let mut small = Vec::new();
        let mut encoder = png::Encoder::new(&mut small, 4, 4);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[0; 64]).unwrap();
        writer.finish().unwrap();
        assert_eq!(darken_wheels(&with, &small), Err(DarkenError::SizeMismatch));
    }

    #[test]
    fn transparent_pixels_are_compared_over_white() {
        let with = png(|x, y| if inside(x, y, 6) { CAP } else { [0, 0, 0, 0] });
        let without = png(|x, y| if inside(x, y, 6) { WELL } else { [0, 0, 0, 0] });
        let out = pixels(&darken_wheels(&with, &without).unwrap());
        assert_eq!(out[0], [0, 0, 0, 0]);
        assert!(out[20 * W + 20][0] < 60);
    }
}
