//! Resampling of the DEM mosaic to the sample grid (ADR 0008; method in `app/core/grid/resampleWasm.ts`). The affine
//! map (mosaicAffine in `app/core/grid/resample.ts`) is computed in TS and passed in, so gridToWorld stays in one
//! place.

use std::f64::consts::PI;
use wasm_bindgen::prelude::*;

/// An interpolation kernel: its weight at a distance in source pixels, 0 from `support` on
trait Kernel {
    fn support(&self) -> f64;
    fn at(&self, x: f64) -> f64;
}

/// Cubic of the Mitchell-Netravali family (bcCubic in resample.ts)
#[derive(Clone, Copy)]
struct Cubic {
    p0: f64,
    p1: f64,
    p3: f64,
    q0: f64,
    q1: f64,
    q2: f64,
    q3: f64,
}

impl Cubic {
    fn new(b: f64, c: f64) -> Self {
        Cubic {
            p0: 2.0 - 1.5 * b - c,
            p1: -3.0 + 2.0 * b + c,
            p3: 1.0 - b / 3.0,
            q0: -b / 6.0 - c,
            q1: b + 5.0 * c,
            q2: -2.0 * b - 8.0 * c,
            q3: (4.0 / 3.0) * b + 4.0 * c,
        }
    }
}

impl Kernel for Cubic {
    fn support(&self) -> f64 {
        2.0
    }

    #[inline]
    fn at(&self, x: f64) -> f64 {
        let ax = if x < 0.0 { -x } else { x };
        if ax < 1.0 {
            return ((self.p0 * ax + self.p1) * ax) * ax + self.p3;
        }
        if ax < 2.0 {
            return ((self.q0 * ax + self.q1) * ax + self.q2) * ax + self.q3;
        }
        0.0
    }
}

/// Bilinear
struct Triangle;

impl Kernel for Triangle {
    fn support(&self) -> f64 {
        1.0
    }

    #[inline]
    fn at(&self, x: f64) -> f64 {
        (1.0 - x.abs()).max(0.0)
    }
}

/// Entries per source pixel of the Lanczos table; read linearly, the weights are off by less than 1e-6
const LANCZOS_STEPS: usize = 1024;

/// Lanczos with 3 lobes, from a table: a sine per weight would take most of the time
struct Lanczos3 {
    table: Vec<f64>,
}

impl Lanczos3 {
    fn new() -> Self {
        let table = (0..=3 * LANCZOS_STEPS + 1)
            .map(|k| {
                let x = PI * k as f64 / LANCZOS_STEPS as f64;
                if k == 0 {
                    1.0
                } else if k >= 3 * LANCZOS_STEPS {
                    0.0
                } else {
                    3.0 * x.sin() * (x / 3.0).sin() / (x * x)
                }
            })
            .collect();
        Lanczos3 { table }
    }
}

impl Kernel for Lanczos3 {
    fn support(&self) -> f64 {
        3.0
    }

    #[inline]
    fn at(&self, x: f64) -> f64 {
        let ax = x.abs();
        if ax >= 3.0 {
            return 0.0;
        }
        let p = ax * LANCZOS_STEPS as f64;
        let k = p as usize;
        let t = p - k as f64;
        self.table[k] * (1.0 - t) + self.table[k + 1] * t
    }
}

/// Affine map from grid indices (i, j) to mosaic pixel coordinates centered on pixel centers (mosaicAffine)
#[derive(Clone, Copy)]
pub struct Affine {
    pub x0: f64,
    pub y0: f64,
    pub dxi: f64,
    pub dyi: f64,
    pub dxj: f64,
    pub dyj: f64,
}

#[inline]
fn clamp(v: i64, max: i64) -> i64 {
    if v < 0 {
        0
    } else if v > max {
        max
    } else {
        v
    }
}

/// Any kernel, normalized; widened by the scale when downscaling (scale > 1; kernelRadius in app/core/grid/sampleGrid.ts)
fn weighted<K: Kernel>(
    data: &[f32],
    width: usize,
    height: usize,
    size: (usize, usize),
    a: &Affine,
    scale: f64,
    kernel: &K,
) -> Vec<f32> {
    let mut out = vec![0f32; size.0 * size.1];
    let max_x = width as i64 - 1;
    let max_y = height as i64 - 1;
    let scale = scale.max(1.0);
    let radius = kernel.support() * scale;
    let inv = 1.0 / scale;
    let max_taps = (2.0 * radius).ceil() as usize + 1;
    let mut wx = vec![0f64; max_taps];
    let mut ix = vec![0usize; max_taps];
    let mut wy = vec![0f64; max_taps];
    let mut iy = vec![0usize; max_taps];
    for j in 0..size.1 {
        let row_x = a.x0 + j as f64 * a.dxj;
        let row_y = a.y0 + j as f64 * a.dyj;
        for i in 0..size.0 {
            let sx = row_x + i as f64 * a.dxi;
            let sy = row_y + i as f64 * a.dyi;
            let xa = (sx - radius).floor() as i64 + 1;
            let xb = (sx + radius).ceil() as i64 - 1;
            let ya = (sy - radius).floor() as i64 + 1;
            let yb = (sy + radius).ceil() as i64 - 1;
            let nx = (xb - xa + 1) as usize;
            let ny = (yb - ya + 1) as usize;
            let mut sum_wx = 0.0;
            for (k, w) in wx.iter_mut().enumerate().take(nx) {
                *w = kernel.at(((xa + k as i64) as f64 - sx) * inv);
                sum_wx += *w;
            }
            let mut sum_wy = 0.0;
            for (k, w) in wy.iter_mut().enumerate().take(ny) {
                *w = kernel.at(((ya + k as i64) as f64 - sy) * inv);
                sum_wy += *w;
            }
            let mut sum = 0.0;
            if xa >= 0 && xb <= max_x && ya >= 0 && yb <= max_y {
                let mut row = ya as usize * width + xa as usize;
                for &wyb in wy.iter().take(ny) {
                    let mut v = 0.0;
                    for (k, &w) in wx.iter().enumerate().take(nx) {
                        v += w * data[row + k] as f64;
                    }
                    sum += wyb * v;
                    row += width;
                }
            } else {
                for (k, x) in ix.iter_mut().enumerate().take(nx) {
                    *x = clamp(xa + k as i64, max_x) as usize;
                }
                for (k, y) in iy.iter_mut().enumerate().take(ny) {
                    *y = clamp(ya + k as i64, max_y) as usize * width;
                }
                for b in 0..ny {
                    let row = iy[b];
                    let mut v = 0.0;
                    for k in 0..nx {
                        v += wx[k] * data[row + ix[k]] as f64;
                    }
                    sum += wy[b] * v;
                }
            }
            out[j * size.0 + i] = (sum / (sum_wx * sum_wy)) as f32;
        }
    }
    out
}

/// A cubic without downscaling: its 4 × 4 weights add up to 1 already
fn bicubic(
    data: &[f32],
    width: usize,
    height: usize,
    size: (usize, usize),
    a: &Affine,
    cubic: Cubic,
) -> Vec<f32> {
    let mut out = vec![0f32; size.0 * size.1];
    let max_x = width as i64 - 1;
    let max_y = height as i64 - 1;
    let d = |k: usize| data[k] as f64;
    for j in 0..size.1 {
        let row_x = a.x0 + j as f64 * a.dxj;
        let row_y = a.y0 + j as f64 * a.dyj;
        for i in 0..size.0 {
            let sx = row_x + i as f64 * a.dxi;
            let sy = row_y + i as f64 * a.dyi;
            let fx = sx.floor();
            let fy = sy.floor();
            let tx = sx - fx;
            let ty = sy - fy;
            let (fx, fy) = (fx as i64, fy as i64);
            let wx0 = cubic.at(1.0 + tx);
            let wx1 = cubic.at(tx);
            let wx2 = cubic.at(1.0 - tx);
            let wx3 = cubic.at(2.0 - tx);
            let mut sum = 0.0;
            if fx >= 1 && fx + 2 <= max_x && fy >= 1 && fy + 2 <= max_y {
                let mut row = (fy - 1) as usize * width + fx as usize - 1;
                for k in 0..4 {
                    let v = wx0 * d(row) + wx1 * d(row + 1) + wx2 * d(row + 2) + wx3 * d(row + 3);
                    sum += cubic.at(k as f64 - 1.0 - ty) * v;
                    row += width;
                }
            } else {
                let xa = clamp(fx - 1, max_x) as usize;
                let xb = clamp(fx, max_x) as usize;
                let xc = clamp(fx + 1, max_x) as usize;
                let xd = clamp(fx + 2, max_x) as usize;
                for k in 0..4 {
                    let row = clamp(fy - 1 + k, max_y) as usize * width;
                    let v = wx0 * d(row + xa)
                        + wx1 * d(row + xb)
                        + wx2 * d(row + xc)
                        + wx3 * d(row + xd);
                    sum += cubic.at(k as f64 - 1.0 - ty) * v;
                }
            }
            out[j * size.0 + i] = sum as f32;
        }
    }
    out
}

/// Mosaic sampled at the grid positions (`size`: grid width and height). `kernel`: KERNELS in resampleWasm.ts
fn resample(
    data: &[f32],
    width: usize,
    height: usize,
    size: (usize, usize),
    a: &Affine,
    scale: f64,
    kernel: u8,
) -> Vec<f32> {
    let cubic = match kernel {
        // Cubic B-spline (bathymetry)
        1 => Cubic::new(1.0, 0.0),
        // Catmull-Rom
        2 => Cubic::new(0.0, 0.5),
        3 => return weighted(data, width, height, size, a, scale, &Triangle),
        4 => return weighted(data, width, height, size, a, scale, &Lanczos3::new()),
        // Mitchell-Netravali
        _ => Cubic::new(1.0 / 3.0, 1.0 / 3.0),
    };
    if scale > 1.0 {
        weighted(data, width, height, size, a, scale, &cubic)
    } else {
        bicubic(data, width, height, size, a, cubic)
    }
}

/// Wasm entry: resample a mosaic (width × height, NaN already filled) to a grid_width × grid_height grid. The affine map and the scale
/// come from mosaicAffine / gridToWorld in TS
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn resample_to_grid(
    data: &[f32],
    width: usize,
    height: usize,
    grid_width: usize,
    grid_height: usize,
    x0: f64,
    y0: f64,
    dxi: f64,
    dyi: f64,
    dxj: f64,
    dyj: f64,
    scale: f64,
    kernel: u8,
) -> Vec<f32> {
    resample(
        data,
        width,
        height,
        (grid_width, grid_height),
        &Affine {
            x0,
            y0,
            dxi,
            dyi,
            dxj,
            dyj,
        },
        scale,
        kernel,
    )
}
