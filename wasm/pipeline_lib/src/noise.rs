//! Pipeline stage 3: Noise (ADR 0020). Mirrors `simplex2` and `fbm` in `app/core/effects/noise.ts` and the whole
//! stage of the preview shader in `app/core/preview/effectPasses.ts`.

use wasm_bindgen::prelude::*;

use crate::hash::pcg;

/// Multiplier that brings the simplex sum to [−1, 1] (SIMPLEX_SCALE in noise.ts)
const SIMPLEX_SCALE: f64 = 99.2;
const F2: f64 = 0.366_025_403_784_438_65; // (√3 − 1) / 2
const G2: f64 = 0.211_324_865_405_187_13; // (3 − √3) / 6
const S: f64 = std::f64::consts::FRAC_1_SQRT_2;
const GRAD_X: [f64; 8] = [1.0, -1.0, 0.0, 0.0, S, -S, S, -S];
const GRAD_Y: [f64; 8] = [0.0, 0.0, 1.0, -1.0, S, S, -S, -S];

/// Integer cell coordinate as JS `x >>> 0` (two's complement for negative values)
#[inline]
fn to_u32(v: f64) -> u32 {
    v as i64 as u32
}

#[inline]
fn hash2(ix: f64, iy: f64, seed: u32) -> u32 {
    pcg(to_u32(ix) ^ pcg(to_u32(iy) ^ pcg(seed)))
}

#[inline]
fn corner(ix: f64, iy: f64, x: f64, y: f64, seed: u32) -> f64 {
    let mut t = 0.5 - x * x - y * y;
    if t <= 0.0 {
        return 0.0;
    }
    t *= t;
    let h = (hash2(ix, iy, seed) & 7) as usize;
    t * t * (GRAD_X[h] * x + GRAD_Y[h] * y)
}

/// 2D simplex noise, about [−1, 1]
pub fn simplex2(x: f64, y: f64, seed: u32) -> f64 {
    let sk = (x + y) * F2;
    let i = (x + sk).floor();
    let j = (y + sk).floor();
    let t = (i + j) * G2;
    let x0 = x - i + t;
    let y0 = y - j + t;
    let (oi, oj) = if x0 > y0 { (1.0, 0.0) } else { (0.0, 1.0) };
    let x1 = x0 - oi + G2;
    let y1 = y0 - oj + G2;
    let x2 = x0 - 1.0 + 2.0 * G2;
    let y2 = y0 - 1.0 + 2.0 * G2;
    SIMPLEX_SCALE
        * (corner(i, j, x0, y0, seed)
            + corner(i + oi, j + oj, x1, y1, seed)
            + corner(i + 1.0, j + 1.0, x2, y2, seed))
}

/// fBm at map-frame meters (mx, my) for a grid with the given spacing (m), about [−1, 1]
pub fn fbm(mx: f64, my: f64, scale: f64, octaves: u32, seed: u32, spacing: f64) -> f64 {
    let mut sum = 0.0;
    let mut norm = 0.0;
    let mut amp = 1.0;
    let mut wavelength = scale;
    for k in 0..octaves {
        let fade = ((wavelength / spacing - 2.0) / 2.0).clamp(0.0, 1.0);
        if fade > 0.0 {
            sum += amp
                * fade
                * simplex2(
                    mx / wavelength,
                    my / wavelength,
                    seed.wrapping_add(k.wrapping_mul(1013)),
                );
        }
        norm += amp;
        amp *= 0.5;
        wavelength *= 0.5;
    }
    if norm > 0.0 {
        sum / norm
    } else {
        0.0
    }
}

/// Weight near the shoreline: smoothstep from 0 at the shoreline to 1 at `fade` m inland; 1 when fade ≤ 0
pub fn shore_weight(sdf: f64, fade: f64) -> f64 {
    if fade <= 0.0 {
        return 1.0;
    }
    let t = (sdf / fade).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Stage parameters (NoiseParams in noise.ts, without `enabled`)
#[derive(Clone, Copy)]
pub struct NoiseParams {
    pub amplitude: f64,
    pub scale: f64,
    pub octaves: u32,
    pub seed: u32,
    pub threshold: f64,
    pub fade: f64,
    pub slope: f64,
    pub slope_fade: f64,
    pub shore_fade: f64,
}

/// Placement of the grid in the whole range: `padding` samples around the core, core index 0 at global core index
/// (origin_i, origin_j), `nx` × `ny` core samples of the whole grid
#[derive(Clone, Copy)]
pub struct NoiseGrid {
    pub width: usize,
    pub height: usize,
    pub padding: f64,
    pub nx: f64,
    pub ny: f64,
    pub spacing: f64,
    pub origin_i: f64,
    pub origin_j: f64,
}

/// The whole stage (as the preview shader). `water` = (mask, signed distance to the shoreline) or None
pub fn apply(
    input: &[f32],
    g: &NoiseGrid,
    p: &NoiseParams,
    water: Option<(&[u8], &[f32])>,
) -> Vec<f32> {
    let NoiseGrid {
        width,
        height,
        padding,
        nx,
        ny,
        spacing,
        origin_i,
        origin_j,
    } = *g;
    let mut out = vec![0f32; input.len()];
    let (half_x, half_y) = ((nx - 1.0) / 2.0, (ny - 1.0) / 2.0);
    let (last_x, last_y) = (width as isize - 1, height as isize - 1);
    let at = |x: isize, y: isize| {
        input[(y.clamp(0, last_y) as usize) * width + x.clamp(0, last_x) as usize] as f64
    };
    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            let h = input[i] as f64;
            let mut a = 1.0;
            if let Some((mask, sdf)) = water {
                if mask[i] != 0 {
                    a = 0.0;
                }
                if p.shore_fade > 0.0 {
                    a *= shore_weight(sdf[i] as f64, p.shore_fade);
                }
            }
            if h >= p.threshold + p.fade {
                a *= 1.0;
            } else if h <= p.threshold {
                a = 0.0;
            } else {
                a *= (h - p.threshold) / p.fade;
            }
            if a > 0.0 && p.slope > 0.0 {
                let (xi, yi) = (x as isize, y as isize);
                let gx = (at(xi + 1, yi) - at(xi - 1, yi)) / (2.0 * spacing);
                let gy = (at(xi, yi + 1) - at(xi, yi - 1)) / (2.0 * spacing);
                let deg = (gx * gx + gy * gy).sqrt().atan() * 180.0 / std::f64::consts::PI;
                if deg >= p.slope + p.slope_fade {
                    a *= 1.0;
                } else if deg <= p.slope {
                    a = 0.0;
                } else {
                    a *= (deg - p.slope) / p.slope_fade;
                }
            }
            let mut v = h;
            if a > 0.0 {
                let mx = (x as f64 - padding + origin_i - half_x) * spacing;
                let my = (y as f64 - padding + origin_j - half_y) * spacing;
                v += p.amplitude * a * fbm(mx, my, p.scale, p.octaves, p.seed, spacing);
            }
            out[i] = v as f32;
        }
    }
    out
}

/// Wasm entry: the Noise stage on a width × height grid. `mask` and `sdf` are both given (water data) or both omitted
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn apply_noise(
    input: &[f32],
    width: usize,
    height: usize,
    padding: f64,
    nx: f64,
    ny: f64,
    spacing: f64,
    origin_i: f64,
    origin_j: f64,
    amplitude: f64,
    scale: f64,
    octaves: u32,
    seed: u32,
    threshold: f64,
    fade: f64,
    slope: f64,
    slope_fade: f64,
    shore_fade: f64,
    mask: Option<Box<[u8]>>,
    sdf: Option<Box<[f32]>>,
) -> Vec<f32> {
    let p = NoiseParams {
        amplitude,
        scale,
        octaves,
        seed,
        threshold,
        fade,
        slope,
        slope_fade,
        shore_fade,
    };
    let water = match (&mask, &sdf) {
        (Some(m), Some(s)) => Some((&m[..], &s[..])),
        _ => None,
    };
    apply(
        input,
        &NoiseGrid {
            width,
            height,
            padding,
            nx,
            ny,
            spacing,
            origin_i,
            origin_j,
        },
        &p,
        water,
    )
}
