//! Removes the terraces that the rounding of a source's heights leaves on level ground. The method is in
//! `app/core/grid/heightStep.ts`.

use wasm_bindgen::prelude::*;

/// Half side (px) of the square whose heights decide whether a pixel is on a terrace
const REACH: usize = 2;
/// 1 / 34: the relaxation of the biharmonic operator that is stable (its largest eigenvalue is 64)
const RELAX: f32 = 1.0 / 34.0;
/// Halvings of the grid (coarsest cells 4 px) and relaxations at full size and at the halved ones. More of either smooths
/// no better, and a height would then depend on ones farther away (STEP_MARGIN_PX in the TS file)
const LEVELS: u32 = 2;
const SWEEPS: u32 = 10;
const COARSE_SWEEPS: u32 = 20;
/// Neighbours farther apart than this many steps are not on the same ground
const SAME_GROUND: f32 = 1.5;

/// Running maximum (sign 1) or minimum (sign −1, of the negated values) over (2 REACH + 1)² px, the edge repeated
fn dilate(q: &[f32], w: usize, h: usize, sign: f32) -> Vec<f32> {
    let mut a = vec![0f32; w * h];
    for y in 0..h {
        let row = &q[y * w..(y + 1) * w];
        for x in 0..w {
            let mut v = f32::NEG_INFINITY;
            for &s in &row[x.saturating_sub(REACH)..(x + REACH + 1).min(w)] {
                let s = s * sign;
                if s > v {
                    v = s;
                }
            }
            a[y * w + x] = v;
        }
    }
    let mut o = vec![f32::NEG_INFINITY; w * h];
    for y in 0..h {
        let out = &mut o[y * w..(y + 1) * w];
        for k in y.saturating_sub(REACH)..(y + REACH + 1).min(h) {
            for (v, &s) in out.iter_mut().zip(&a[k * w..(k + 1) * w]) {
                *v = if s > *v { s } else { *v };
            }
        }
    }
    o
}

/// How far (m) each pixel may move: half a step where the heights around it differ by one step at most, less at the
/// border of such ground (mean over 3 × 3), 0 elsewhere. None: no such ground
fn room(q: &[f32], w: usize, h: usize, step: f32) -> Option<Vec<f32>> {
    let hi = dilate(q, w, h, 1.0);
    let lo = dilate(q, w, h, -1.0);
    let open: Vec<f32> = hi
        .iter()
        .zip(&lo)
        .map(|(a, b)| if a + b <= step * 1.001 { 1.0 } else { 0.0 })
        .collect();
    if !open.iter().any(|&v| v > 0.0) {
        return None;
    }
    let mut e = vec![0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            if open[i] == 0.0 {
                continue;
            }
            let mut n = 0.0;
            for yy in [y.max(1) - 1, y, (y + 1).min(h - 1)] {
                for xx in [x.max(1) - 1, x, (x + 1).min(w - 1)] {
                    n += open[yy * w + xx];
                }
            }
            e[i] = n / 9.0 * step / 2.0;
        }
    }
    Some(e)
}

/// Mean of 2 × 2
fn halve(a: &[f32], w: usize, h: usize) -> Vec<f32> {
    let (cw, ch) = (w / 2, h / 2);
    let mut c = vec![0f32; cw * ch];
    for y in 0..ch {
        for x in 0..cw {
            let i = 2 * y * w + 2 * x;
            c[y * cw + x] = (a[i] + a[i + 1] + a[i + w] + a[i + w + 1]) * 0.25;
        }
    }
    c
}

/// Row `y` of the Laplacian of the heights. A neighbour farther than `limit` away in height is not on the same ground
/// (the bank of a lake, a wall) and does not count, nor does one beyond the edge
fn laplacian_row(a: &[f32], w: usize, h: usize, y: usize, limit: f32, r: &mut [f32]) {
    let near = |d: f32| if d.abs() <= limit { d } else { 0.0 };
    let c = &a[y * w..(y + 1) * w];
    let up = if y == 0 { c } else { &a[(y - 1) * w..y * w] };
    let dn = if y + 1 < h {
        &a[(y + 1) * w..(y + 2) * w]
    } else {
        c
    };
    let n = w - 2;
    let sides = c[..n].iter().zip(&c[2..]);
    let across = up[1..=n].iter().zip(&dn[1..=n]);
    for (((o, &v), (&left, &right)), (&up, &dn)) in
        r[1..=n].iter_mut().zip(&c[1..=n]).zip(sides).zip(across)
    {
        *o = near(left - v) + near(right - v) + near(up - v) + near(dn - v);
    }
    r[0] = near(c[1] - c[0]) + near(up[0] - c[0]) + near(dn[0] - c[0]);
    r[w - 1] = near(c[w - 2] - c[w - 1]) + near(up[w - 1] - c[w - 1]) + near(dn[w - 1] - c[w - 1]);
}

/// The smoothest surface within `e` of `q`: the halved grid's as the start, then `sweeps` relaxations, kept in range
fn solve(
    q: &[f32],
    e: &[f32],
    w: usize,
    h: usize,
    levels: u32,
    sweeps: u32,
    limit: f32,
) -> Vec<f32> {
    let mut u = q.to_vec();
    if levels > 0 && w >= 16 && h >= 16 {
        let (cw, ch) = (w / 2, h / 2);
        let c = solve(
            &halve(q, w, h),
            &halve(e, w, h),
            cw,
            ch,
            levels - 1,
            COARSE_SWEEPS,
            limit,
        );
        for y in 0..h {
            let fy = ((y as f32 - 0.5) / 2.0).clamp(0.0, ch as f32 - 1.001);
            let (b, r) = (fy as usize, fy.fract());
            for x in 0..w {
                let i = y * w + x;
                if e[i] == 0.0 {
                    continue;
                }
                let fx = ((x as f32 - 0.5) / 2.0).clamp(0.0, cw as f32 - 1.001);
                let (a, p) = (fx as usize, fx.fract());
                let k = b * cw + a;
                let v = (c[k] * (1.0 - p) + c[k + 1] * p) * (1.0 - r)
                    + (c[k + cw] * (1.0 - p) + c[k + cw + 1] * p) * r;
                u[i] = v.clamp(q[i] - e[i], q[i] + e[i]);
            }
        }
    }
    // Rows that may move: the others keep their heights, and their Laplacians are only read next to one of these
    let moving: Vec<bool> = (0..h)
        .map(|y| e[y * w..(y + 1) * w].iter().any(|&v| v > 0.0))
        .collect();
    let mut l = vec![0f32; w * h];
    let mut b = vec![0f32; w];
    for _ in 0..sweeps {
        for (y, row) in l.chunks_exact_mut(w).enumerate() {
            if moving[y.max(1) - 1..(y + 2).min(h)].contains(&true) {
                laplacian_row(&u, w, h, y, limit, row);
            }
        }
        for (y, _) in moving.iter().enumerate().filter(|(_, &m)| m) {
            laplacian_row(&l, w, h, y, f32::INFINITY, &mut b);
            let r = y * w..(y + 1) * w;
            for (((u, &q), &e), &b) in u[r.clone()]
                .iter_mut()
                .zip(&q[r.clone()])
                .zip(&e[r])
                .zip(&b)
            {
                let v = *u - b * RELAX;
                let v = if v < q - e { q - e } else { v };
                *u = if v > q + e { q + e } else { v };
            }
        }
    }
    u
}

/// Wasm entry: a filled mosaic whose heights are rounded to `step` (m), without the terraces
#[wasm_bindgen]
pub fn smooth_steps(data: Vec<f32>, width: usize, height: usize, step: f32) -> Vec<f32> {
    match room(&data, width, height, step) {
        Some(e) => solve(&data, &e, width, height, LEVELS, SWEEPS, SAME_GROUND * step),
        None => data,
    }
}
