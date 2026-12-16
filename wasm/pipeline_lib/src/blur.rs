//! Pipeline stage 2: Blur / Sharpen (ADR 0019). Same formulas as the preview shaders in
//! `app/core/preview/effectPasses.ts` (header of `app/core/effects/blurSharpen.ts`): every pass stored as f32.

use wasm_bindgen::prelude::*;

const EFFECT_MAX_RADIUS_M: f64 = 200.0;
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
fn alpha_below(v: f64, threshold: f64, fade: f64) -> f64 {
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
}

/// sharpen = false: mix(a, b, amount × α_below(a)); true: a + amount × α_above(a) × (a − b)
pub fn combine(a: &[f32], b: &[f32], sharpen: bool, p: &BlurSharpenParams) -> Vec<f32> {
    let amount = p.amount / 100.0;
    let fade = if p.fade > 0.0 { p.fade } else { 0.0 };
    a.iter()
        .zip(b)
        .map(|(&av, &bv)| {
            let (av, bv) = (av as f64, bv as f64);
            if sharpen {
                (av + amount * alpha_above(av, p.threshold, fade) * (av - bv)) as f32
            } else {
                let t = amount * alpha_below(av, p.threshold, fade);
                (av * (1.0 - t) + bv * t) as f32
            }
        })
        .collect()
}

/// The whole stage: Blur, then Sharpen on the blurred result
pub fn apply(
    input: &[f32],
    width: usize,
    height: usize,
    spacing: f64,
    blur: &BlurSharpenParams,
    sharpen: &BlurSharpenParams,
) -> Vec<f32> {
    let mut current = input.to_vec();
    for (p, is_sharpen) in [(blur, false), (sharpen, true)] {
        if !p.enabled || p.amount <= 0.0 {
            continue;
        }
        let sigma = sigma_px(p.radius, spacing);
        if sigma <= 0.0 {
            continue;
        }
        let g = gaussian_pass(
            &gaussian_pass(&current, width, height, true, sigma),
            width,
            height,
            false,
            sigma,
        );
        current = combine(&current, &g, is_sharpen, p);
    }
    current
}

/// Wasm entry: Blur / Sharpen on a width × height grid (parameters as BlurSharpenParams in blurSharpen.ts)
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn apply_blur_sharpen(
    input: &[f32],
    width: usize,
    height: usize,
    spacing: f64,
    blur_enabled: bool,
    blur_amount: f64,
    blur_radius: f64,
    blur_threshold: f64,
    blur_fade: f64,
    sharpen_enabled: bool,
    sharpen_amount: f64,
    sharpen_radius: f64,
    sharpen_threshold: f64,
    sharpen_fade: f64,
) -> Vec<f32> {
    let blur = BlurSharpenParams {
        enabled: blur_enabled,
        amount: blur_amount,
        radius: blur_radius,
        threshold: blur_threshold,
        fade: blur_fade,
    };
    let sharpen = BlurSharpenParams {
        enabled: sharpen_enabled,
        amount: sharpen_amount,
        radius: sharpen_radius,
        threshold: sharpen_threshold,
        fade: sharpen_fade,
    };
    apply(input, width, height, spacing, &blur, &sharpen)
}
