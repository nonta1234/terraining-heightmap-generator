//! Slope limit of Blur and Sharpen (stage 2, ADR 0027). Same formulas as the preview shaders in
//! `app/core/preview/effectPasses.ts` (method and constants: `app/core/effects/slopeLimit.ts`); every stage stored as f32.

use crate::blur::{alpha_below, gaussian_pass, sigma_px, EFFECT_MAX_RADIUS_M};

pub const SLOPE_LIMIT_MAX: f64 = 100.0;
pub const SLOPE_FADE: f64 = 0.03;
const WIDE_REACH_M: f64 = 50.0;
const FINE_REACH_M: f64 = 14.0;
const FINE_BLUR_M: f64 = 30.0;
const PARTS: usize = 4;
const STEP: f64 = 0.24;
const STRIDE_SHARE: f64 = 1.0 / 50.0;
/// Ocean and fresh water in the mask
const WATER_TYPES: u8 = 3;

/// Slope (m per m) over `reach_m` to each side (at least one sample), edges clamped
fn slope(h: &[f32], width: usize, height: usize, x: usize, y: usize, reach: f64, d: f64) -> f64 {
    let near = reach.floor() as usize;
    let f = reach - near as f64;
    let (lx, ly) = (width - 1, height - 1);
    let at = |x: usize, y: usize| h[y * width + x] as f64;
    let mix = |a: f64, b: f64| a * (1.0 - f) + b * f;
    let right = mix(at((x + near).min(lx), y), at((x + near + 1).min(lx), y));
    let left = mix(
        at(x.saturating_sub(near), y),
        at(x.saturating_sub(near + 1), y),
    );
    let down = mix(at(x, (y + near).min(ly)), at(x, (y + near + 1).min(ly)));
    let up = mix(
        at(x, y.saturating_sub(near)),
        at(x, y.saturating_sub(near + 1)),
    );
    let (gx, gy) = ((right - left) / d, (down - up) / d);
    (gx * gx + gy * gy).sqrt()
}

/// Flat share 0..1 of each sample; limit in %
pub fn flat_shares(h: &[f32], width: usize, height: usize, spacing: f64, limit: f64) -> Vec<f32> {
    let limit = limit / 100.0;
    let sigma = sigma_px(FINE_BLUR_M, spacing);
    let fine = gaussian_pass(
        &gaussian_pass(h, width, height, true, sigma),
        width,
        height,
        false,
        sigma,
    );
    let wide_reach = (WIDE_REACH_M / spacing).max(1.0);
    let fine_reach = (FINE_REACH_M / spacing).max(1.0);
    let mut out = vec![0f32; h.len()];
    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            let s = slope(
                h,
                width,
                height,
                x,
                y,
                wide_reach,
                2.0 * wide_reach * spacing,
            )
            .max(slope(
                &fine,
                width,
                height,
                x,
                y,
                fine_reach,
                2.0 * fine_reach * spacing,
            ));
            let t = ((s - limit) / SLOPE_FADE).clamp(0.0, 1.0);
            out[i] = (1.0 - t * t * (3.0 - 2.0 * t)) as f32;
        }
    }
    out
}

struct Stage {
    /// Distance to the neighbors (samples)
    stride: usize,
    momentum: f64,
    step: f64,
}

/// Stages that spread the heights by a Gaussian of `variance` (in strides²)
fn spread(variance: f64, stride: usize) -> impl Iterator<Item = Stage> {
    let time = variance / 2.0;
    let count = (((1.0 + 8.0 * time / STEP).sqrt() - 1.0) / 2.0)
        .ceil()
        .max(1.0);
    let first = 2.0 * time / (count * count + count);
    (0..count as usize).map(move |k| {
        let k = k as f64;
        Stage {
            stride,
            momentum: k / (k + 1.0),
            step: first * (2.0 * k + 1.0) / (k + 1.0),
        }
    })
}

/// Stages in the order they run, as spreadStages in slopeLimit.ts
fn plan(radius: f64, spacing: f64) -> Vec<Stage> {
    let stride = (radius * STRIDE_SHARE / spacing).floor().max(1.0);
    let sigma = radius / 3.0 / spacing / stride;
    let last = if stride > 1.0 { 1.0 } else { 0.0 };
    let part = (sigma * sigma - last) / PARTS as f64;
    let mut stages: Vec<_> = (0..PARTS)
        .flat_map(|_| spread(part, stride as usize))
        .collect();
    if last > 0.0 {
        stages.extend(spread(stride * stride, 1));
    }
    stages
}

/// One stage: out = last + momentum × (last − before) + step × flow(last), written over `before`
fn stage(
    last: &[f32],
    before: &mut [f32],
    w: &[f32],
    width: usize,
    &Stage {
        stride,
        momentum,
        step,
    }: &Stage,
) {
    let len = last.len();
    let down = stride * width;
    for (row, out) in before.chunks_exact_mut(width).enumerate() {
        let start = row * width;
        for (x, o) in out.iter_mut().enumerate() {
            let i = start + x;
            let wi = w[i];
            let h = last[i];
            // Untouched to the last bit
            if wi <= 0.0 {
                *o = h;
                continue;
            }
            let mut flow = 0.0;
            let mut add = |n: usize| flow += wi.min(w[n]) as f64 * (last[n] as f64 - h as f64);
            if x >= stride {
                add(i - stride);
            }
            if x + stride < width {
                add(i + stride);
            }
            if i >= down {
                add(i - down);
            }
            if i + down < len {
                add(i + down);
            }
            let h = h as f64;
            *o = (h + momentum * (h - *o as f64) + step * flow) as f32;
        }
    }
}

/// Blur with a slope limit, at full amount. mask: the water types of the samples (empty: no water)
#[allow(clippy::too_many_arguments)]
pub fn spread_flat(
    input: &[f32],
    mask: &[u8],
    width: usize,
    height: usize,
    spacing: f64,
    slope_limit: f64,
    radius: f64,
    threshold: f64,
    fade: f64,
) -> Vec<f32> {
    let mut w = flat_shares(input, width, height, spacing, slope_limit);
    for (i, (w, &h)) in w.iter_mut().zip(input).enumerate() {
        *w = if mask.get(i).is_some_and(|m| m & WATER_TYPES != 0) {
            0.0
        } else {
            (*w as f64 * alpha_below(h as f64, threshold, fade)) as f32
        };
    }
    let mut last = input.to_vec();
    let mut before = input.to_vec();
    for s in plan(radius.min(EFFECT_MAX_RADIUS_M), spacing) {
        stage(&last, &mut before, &w, width, &s);
        std::mem::swap(&mut last, &mut before);
    }
    last
}
