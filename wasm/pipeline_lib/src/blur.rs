//! Pipeline stage 2: Blur / Sharpen (ADR 0019). Same formulas as the preview shaders in
//! `app/core/preview/effectPasses.ts` (header of `app/core/effects/blurSharpen.ts`): every pass stored as f32.

use crate::slope_limit::{flat_shares, spread_flat, SLOPE_FADE, SLOPE_LIMIT_MAX};
use wasm_bindgen::prelude::*;

pub const EFFECT_MAX_RADIUS_M: f64 = 200.0;
const MAX_TAPS: usize = 256;

/// σ in samples for a radius (m)
pub fn sigma_px(radius_m: f64, spacing: f64) -> f64 {
    radius_m.min(EFFECT_MAX_RADIUS_M) / 3.0 / spacing
}

/// Taps on each side and their spacing (samples), as tapsFor in blurSharpen.ts: every sample up to MAX_TAPS taps,
/// beyond that every stride-th sample, so the kernel keeps its reach ceil(3σ)
fn taps_for(sigma: f64) -> (usize, usize) {
    let reach = (3.0 * sigma).ceil() as usize;
    if reach <= MAX_TAPS {
        return (reach, 1);
    }
    let stride = reach.div_ceil(MAX_TAPS);
    (reach.div_ceil(stride), stride)
}

/// One Gaussian pass along x or y, edges clamped
pub fn gaussian_pass(
    input: &[f32],
    width: usize,
    height: usize,
    along_x: bool,
    sigma: f64,
) -> Vec<f32> {
    let mut out = vec![0f32; input.len()];
    let (taps, stride) = taps_for(sigma);
    let inv = -0.5 / (sigma * sigma);
    let mut weights = vec![0f64; taps + 1];
    let mut wsum = 1.0;
    for (k, w) in weights.iter_mut().enumerate().skip(1) {
        let o = k * stride;
        *w = ((o * o) as f64 * inv).exp();
        wsum += 2.0 * *w;
    }
    let (last_x, last_y) = (width - 1, height - 1);
    for y in 0..height {
        for x in 0..width {
            let mut sum = input[y * width + x] as f64;
            for (k, w) in weights.iter().enumerate().skip(1) {
                let o = k * stride;
                let (a, b) = if along_x {
                    (
                        input[y * width + (x + o).min(last_x)],
                        input[y * width + x.saturating_sub(o)],
                    )
                } else {
                    (
                        input[(y + o).min(last_y) * width + x],
                        input[y.saturating_sub(o) * width + x],
                    )
                };
                sum += w * (a as f64 + b as f64);
            }
            out[y * width + x] = (sum / wsum) as f32;
        }
    }
    out
}

#[inline]
pub fn alpha_below(v: f64, threshold: f64, fade: f64) -> f64 {
    if v >= threshold {
        return 0.0;
    }
    if v <= threshold - fade {
        return 1.0;
    }
    (threshold - v) / fade
}

#[inline]
fn alpha_above(v: f64, threshold: f64, fade: f64) -> f64 {
    if v >= threshold + fade {
        return 1.0;
    }
    if v <= threshold {
        return 0.0;
    }
    (v - threshold) / fade
}

#[derive(Clone, Copy)]
pub struct BlurSharpenParams {
    pub enabled: bool,
    /// %
    pub amount: f64,
    /// m
    pub radius: f64,
    pub threshold: f64,
    pub fade: f64,
    /// %: Blur works up to it (100: all land), Sharpen from it on (0: all land) (ADR 0027)
    pub slope_limit: f64,
}

/// mix(a, b, amount × α_below(a))
fn mix_blur(a: &[f32], b: &[f32], amount: f64, threshold: f64, fade: f64) -> Vec<f32> {
    a.iter()
        .zip(b)
        .map(|(&av, &bv)| {
            let (av, bv) = (av as f64, bv as f64);
            let t = amount * alpha_below(av, threshold, fade);
            (av * (1.0 - t) + bv * t) as f32
        })
        .collect()
}

/// a + amount × α_above(a) × (1 − flat share) × (a − b); flat: empty without a slope limit
fn mix_sharpen(
    a: &[f32],
    b: &[f32],
    flat: &[f32],
    amount: f64,
    threshold: f64,
    fade: f64,
) -> Vec<f32> {
    a.iter()
        .zip(b)
        .enumerate()
        .map(|(i, (&av, &bv))| {
            let (av, bv) = (av as f64, bv as f64);
            let steep = 1.0 - flat.get(i).map_or(0.0, |&w| w as f64);
            (av + amount * alpha_above(av, threshold, fade) * steep * (av - bv)) as f32
        })
        .collect()
}

/// The whole stage: Blur, then Sharpen on the blurred result
pub fn apply(
    input: &[f32],
    mask: &[u8],
    width: usize,
    height: usize,
    spacing: f64,
    blur: &BlurSharpenParams,
    sharpen: &BlurSharpenParams,
) -> Vec<f32> {
    let mut current = input.to_vec();
    let blurred = |h: &[f32], sigma: f64| {
        gaussian_pass(
            &gaussian_pass(h, width, height, true, sigma),
            width,
            height,
            false,
            sigma,
        )
    };
    let on = |p: &BlurSharpenParams| p.enabled && p.amount > 0.0 && p.radius > 0.0;
    if on(blur) {
        let (amount, fade) = (blur.amount / 100.0, blur.fade.max(0.0));
        current = if blur.slope_limit < SLOPE_LIMIT_MAX {
            // The elevation limit is part of the shares
            let b = spread_flat(
                &current,
                mask,
                width,
                height,
                spacing,
                blur.slope_limit,
                blur.radius,
                blur.threshold,
                fade,
            );
            mix_blur(&current, &b, amount, f64::INFINITY, 0.0)
        } else {
            let b = blurred(&current, sigma_px(blur.radius, spacing));
            mix_blur(&current, &b, amount, blur.threshold, fade)
        };
    }
    if on(sharpen) {
        let flat = if sharpen.slope_limit > 0.0 {
            // Full from the limit on
            let limit = sharpen.slope_limit - SLOPE_FADE * 100.0;
            flat_shares(&current, width, height, spacing, limit)
        } else {
            Vec::new()
        };
        let b = blurred(&current, sigma_px(sharpen.radius, spacing));
        current = mix_sharpen(
            &current,
            &b,
            &flat,
            sharpen.amount / 100.0,
            sharpen.threshold,
            sharpen.fade.max(0.0),
        );
    }
    current
}

/// Wasm entry: Blur / Sharpen on a width × height grid (parameters as BlurSharpenParams in types/effects.ts); mask: the
/// water types of the samples (empty: no water)
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn apply_blur_sharpen(
    input: &[f32],
    mask: &[u8],
    width: usize,
    height: usize,
    spacing: f64,
    blur_enabled: bool,
    blur_amount: f64,
    blur_radius: f64,
    blur_threshold: f64,
    blur_fade: f64,
    blur_slope_limit: f64,
    sharpen_enabled: bool,
    sharpen_amount: f64,
    sharpen_radius: f64,
    sharpen_threshold: f64,
    sharpen_fade: f64,
    sharpen_slope_limit: f64,
) -> Vec<f32> {
    let blur = BlurSharpenParams {
        enabled: blur_enabled,
        amount: blur_amount,
        radius: blur_radius,
        threshold: blur_threshold,
        fade: blur_fade,
        slope_limit: blur_slope_limit,
    };
    let sharpen = BlurSharpenParams {
        enabled: sharpen_enabled,
        amount: sharpen_amount,
        radius: sharpen_radius,
        threshold: sharpen_threshold,
        fade: sharpen_fade,
        slope_limit: sharpen_slope_limit,
    };
    apply(input, mask, width, height, spacing, &blur, &sharpen)
}
