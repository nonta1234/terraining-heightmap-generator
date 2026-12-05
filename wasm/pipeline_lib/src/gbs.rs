//! Oversampling by Gradient-Based Subdivision (ADR 0011). Mirrors `gbsStep` / `cornerNoise` in
//! `app/core/proxy/gbs.ts` operation by operation.

use wasm_bindgen::prelude::*;

use crate::hash::pcg;

#[inline]
fn fmin(a: f64, b: f64) -> f64 {
    if a < b {
        a
    } else {
        b
    }
}

#[inline]
fn fmax(a: f64, b: f64) -> f64 {
    if a > b {
        a
    } else {
        b
    }
}

/// Integer world pixel as JS `x >>> 0`
#[inline]
fn to_u32(v: f64) -> u32 {
    v as i64 as u32
}

/// Bell-shaped value in [−1, 1] (σ = 1/3) from the corner's world pixel at `zoom` (cornerNoise)
pub fn corner_noise(cx: f64, cy: f64, zoom: f64) -> f64 {
    let h0 = pcg(to_u32(cx) ^ pcg(to_u32(cy) ^ pcg(to_u32(zoom + 1717.0))));
    let h1 = pcg(h0);
    let h2 = pcg(h1);
    const S: f64 = 4_294_967_296.0;
    (h0 as f64 / S + h1 as f64 / S + h2 as f64 / S - 1.5) / 1.5
}

pub struct Grid {
    pub data: Vec<f32>,
    pub width: usize,
    pub height: usize,
    pub origin_x: f64,
    pub origin_y: f64,
    pub zoom: f64,
}

/// One x2 step (gbsStep)
pub fn step(m: &Grid, margin: f64, noise: f64) -> Grid {
    let (w, h) = (m.width, m.height);
    let data = &m.data;
    let d = |i: usize| data[i] as f64;
    let ow = (w - 4) * 2;
    let oh = (h - 4) * 2;
    let gw = w - 2;
    let mut gx = vec![0f64; gw * (h - 2)];
    let mut gy = vec![0f64; gw * (h - 2)];
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let i = y * w + x;
            gx[(y - 1) * gw + x - 1] = (d(i + 1) - d(i - 1)) / 2.0;
            gy[(y - 1) * gw + x - 1] = (d(i + w) - d(i - w)) / 2.0;
        }
    }
    let vw = w - 3;
    let vh = h - 3;
    let mut vertices = vec![0f32; vw * vh];
    for y in 0..vh {
        for x in 0..vw {
            let i = (y + 1) * w + x + 1;
            let g = y * gw + x;
            let d00 = d(i);
            let d01 = d(i + 1);
            let d10 = d(i + w);
            let d11 = d(i + w + 1);
            let e00 = d00 + gx[g] * 0.5 + gy[g] * 0.5;
            let e01 = d01 - gx[g + 1] * 0.5 + gy[g + 1] * 0.5;
            let e10 = d10 + gx[g + gw] * 0.5 - gy[g + gw] * 0.5;
            let e11 = d11 - gx[g + gw + 1] * 0.5 - gy[g + gw + 1] * 0.5;
            let tri = ((d01 - d00).abs()
                + (d11 - d01).abs()
                + (d00 - d10).abs()
                + (d10 - d11).abs()
                + (d10 - d01).abs()
                + (d11 - d00).abs())
                / 6.0;
            let lo = fmin(fmin(e00, e01), fmin(e10, e11)) - tri * margin;
            let hi = fmax(fmax(e00, e01), fmax(e10, e11)) + tri * margin;
            let mean = (e00 + e01 + e10 + e11) * 0.25;
            let n = if noise > 0.0 && tri > 0.0 {
                corner_noise(
                    m.origin_x + x as f64 + 2.0,
                    m.origin_y + y as f64 + 2.0,
                    m.zoom,
                ) * 0.5
                    * tri
                    * noise
            } else {
                0.0
            };
            let v = mean + n;
            vertices[y * vw + x] = (if v < lo {
                lo
            } else if v > hi {
                hi
            } else {
                v
            }) as f32;
        }
    }
    let mut out = vec![0f32; ow * oh];
    for y in 0..oh / 2 {
        for x in 0..ow / 2 {
            let c = d((y + 2) * w + x + 2);
            let v = y * vw + x;
            let o = y * 2 * ow + x * 2;
            out[o] = ((vertices[v] as f64 + c) * 0.5) as f32;
            out[o + 1] = ((vertices[v + 1] as f64 + c) * 0.5) as f32;
            out[o + ow] = ((vertices[v + vw] as f64 + c) * 0.5) as f32;
            out[o + ow + 1] = ((vertices[v + vw + 1] as f64 + c) * 0.5) as f32;
        }
    }
    Grid {
        data: out,
        width: ow,
        height: oh,
        origin_x: (m.origin_x + 2.0) * 2.0,
        origin_y: (m.origin_y + 2.0) * 2.0,
        zoom: m.zoom + 1.0,
    }
}

/// Wasm entry: `steps` x2 steps of a filled mosaic (subdivideMosaic). Returns the data; the new size is
/// (w − 4) × 2 per step and the origin (o + 2) × 2 per step (computed in TS)
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn subdivide_mosaic(
    data: Vec<f32>,
    width: usize,
    height: usize,
    origin_x: f64,
    origin_y: f64,
    zoom: f64,
    steps: u32,
    margin: f64,
    enhance: f64,
    damping: f64,
) -> Vec<f32> {
    let mut g = Grid {
        data,
        width,
        height,
        origin_x,
        origin_y,
        zoom,
    };
    let mut decay = 1.0;
    for _ in 0..steps {
        g = step(&g, margin / 100.0, (enhance / 100.0) * decay);
        decay *= 1.0 - damping / 100.0;
    }
    g.data
}
