//! Water distance fields (ADR 0005 §16 / §18 / §22; method and result type in
//! `app/core/water/distance.ts`). f64 arithmetic, f32 storage, fixed loop orders and tie breaks.
//! Index loops are kept on purpose (the grid indices are the algorithm's).
#![allow(clippy::needless_range_loop)]

use wasm_bindgen::prelude::*;

// Mask bits (app/core/water/rasterize.ts)
const WATER_OCEAN: u8 = 1;
const WATER_FRESH: u8 = 2;
const WATER_UNKNOWN: u8 = 4;
const WATER: u8 = WATER_OCEAN | WATER_FRESH;

const NO_SHORE_M: f64 = 1e6;
const EXACT_LIMIT_SDF_M: f64 = 600.0;
const EXACT_LIMIT_LAND_M: f64 = 200.0;
const SEG_OCEAN: u8 = 1;
const SEG_FRESH: u8 = 2;
const INF: f64 = 1e20;
const CELL: f64 = 4.0;

#[inline]
fn is_land(m: u8) -> bool {
    m & (WATER | WATER_UNKNOWN) == 0
}

/// JS Math.round (halves towards +∞)
#[inline]
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// 1D squared distance transform with the argmin
fn edt1d(f: &[f64], d: &mut [f64], arg: &mut [i32], v: &mut [usize], z: &mut [f64], n: usize) {
    let mut start = 0;
    while start < n && f[start] >= INF {
        start += 1;
    }
    if start == n {
        d[..n].fill(INF);
        arg[..n].fill(-1);
        return;
    }
    let mut k = 0usize;
    v[0] = start;
    z[0] = f64::NEG_INFINITY;
    z[1] = f64::INFINITY;
    for q in start + 1..n {
        if f[q] >= INF {
            continue;
        }
        let qf = q as f64;
        let mut vk = v[k] as f64;
        let mut s = ((f[q] + qf * qf) - (f[v[k]] + vk * vk)) / (2.0 * qf - 2.0 * vk);
        while s <= z[k] {
            k -= 1;
            vk = v[k] as f64;
            s = ((f[q] + qf * qf) - (f[v[k]] + vk * vk)) / (2.0 * qf - 2.0 * vk);
        }
        k += 1;
        v[k] = q;
        z[k] = s;
        z[k + 1] = f64::INFINITY;
    }
    k = 0;
    for q in 0..n {
        while z[k + 1] < q as f64 {
            k += 1;
        }
        let dq = q as f64 - v[k] as f64;
        d[q] = dq * dq + f[v[k]];
        arg[q] = v[k] as i32;
    }
}

/// Row of the nearest seed in the column of every sample, the upper one of two as near; -1 in columns without seeds.
/// Row by row, so that the memory is read in its order
fn nearest_in_column(is_seed: impl Fn(usize) -> bool, w: usize, h: usize) -> Vec<i32> {
    let mut row_of = vec![-1i32; w * h];
    let mut last = vec![-1i32; w];
    for y in 0..h {
        let row = &mut row_of[y * w..(y + 1) * w];
        for x in 0..w {
            if is_seed(y * w + x) {
                last[x] = y as i32;
            }
            row[x] = last[x];
        }
    }
    last.fill(-1);
    for y in (0..h).rev() {
        let row = &mut row_of[y * w..(y + 1) * w];
        let y = y as i32;
        for (up, down) in row.iter_mut().zip(&mut last) {
            *down = if *up == y { y } else { *down };
            *up = if *down >= 0 && (*up < 0 || *down - y < y - *up) {
                *down
            } else {
                *up
            };
        }
    }
    row_of
}

/// Nearest seed of every sample: visit(first sample of the row, squared distances, columns of the seeds, rows of the seeds by
/// column); the distance is INF without seeds
fn transform(
    is_seed: impl Fn(usize) -> bool,
    w: usize,
    h: usize,
    mut visit: impl FnMut(usize, &[f64], &[i32], &[i32]),
) {
    let row_of = nearest_in_column(is_seed, w, h);
    let mut f = vec![0f64; w];
    let mut d = vec![0f64; w];
    let mut arg = vec![0i32; w];
    let mut v = vec![0usize; w];
    let mut z = vec![0f64; w + 1];
    for y in 0..h {
        let rows = &row_of[y * w..(y + 1) * w];
        for (f, &r) in f.iter_mut().zip(rows) {
            let up = (y as i32 - r) as f64;
            *f = if r < 0 { INF } else { up * up };
        }
        edt1d(&f, &mut d, &mut arg, &mut v, &mut z, w);
        visit(y * w, &d, &arg, rows);
    }
}

/// Euclidean distance (px) to the nearest sample where `is_seed`; ∞ without seeds
fn edt(mask: &[u8], w: usize, h: usize, is_seed: impl Fn(u8) -> bool) -> Vec<f32> {
    let mut out = vec![0f32; w * h];
    transform(
        |i| is_seed(mask[i]),
        w,
        h,
        |at, d, _, _| {
            for (o, &d) in out[at..at + w].iter_mut().zip(d) {
                *o = if d >= INF {
                    f32::INFINITY
                } else {
                    d.sqrt() as f32
                };
            }
        },
    );
    out
}

/// Half a sample to meters
fn to_meters(edt_px: &[f32], spacing: f64) -> Vec<f32> {
    edt_px
        .iter()
        .map(|&d| {
            if d == f32::INFINITY {
                NO_SHORE_M as f32
            } else if d > 0.0 {
                ((d as f64 - 0.5) * spacing) as f32
            } else {
                0.0
            }
        })
        .collect()
}

struct Segments<'a> {
    xy: &'a [f32],
    ty: Vec<u8>,
    count: usize,
}

/// Part [t0, t1] of the segment (x0, y0) + t (dx, dy), t in [0, 1], inside the rectangle
/// [lo, hi.0] × [lo, hi.1] (Liang-Barsky); None when it misses the rectangle
fn clip_to_rect(x0: f64, y0: f64, dx: f64, dy: f64, lo: f64, hi: (f64, f64)) -> Option<(f64, f64)> {
    let mut t0 = 0.0f64;
    let mut t1 = 1.0f64;
    for (p, q) in [
        (-dx, x0 - lo),
        (dx, hi.0 - x0),
        (-dy, y0 - lo),
        (dy, hi.1 - y0),
    ] {
        if p == 0.0 {
            if q < 0.0 {
                return None;
            }
        } else {
            let r = q / p;
            if p < 0.0 {
                t0 = t0.max(r);
            } else {
                t1 = t1.min(r);
            }
        }
    }
    (t0 <= t1).then_some((t0, t1))
}

/// Edges with water on one side and land on the other, probed on both sides of the edge's middle. The edges are
/// clipped to their tiles only, so a long edge that enters the grid may have its middle outside it: it is probed at
/// the middle of its part inside instead, as it must still count where it runs inside (the distance uses the whole edge)
fn classify_segments<'a>(mask: &[u8], w: usize, h: usize, xy: &'a [f32]) -> Segments<'a> {
    let count = xy.len() / 4;
    let mut ty = vec![0u8; count];
    let at = |x: f64, y: f64| -> i32 {
        let i = js_round(x);
        let j = js_round(y);
        if i < 0.0 || j < 0.0 || i >= w as f64 || j >= h as f64 {
            return -1;
        }
        mask[j as usize * w + i as usize] as i32
    };
    for s in 0..count {
        let x0 = xy[s * 4] as f64;
        let y0 = xy[s * 4 + 1] as f64;
        let x1 = xy[s * 4 + 2] as f64;
        let y1 = xy[s * 4 + 3] as f64;
        let len = ((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0)).sqrt();
        if len == 0.0 {
            continue;
        }
        let nx = -(y1 - y0) / len * 0.75;
        let ny = (x1 - x0) / len * 0.75;
        // The rectangle `at` reads (samples round to 0 … w − 1, 0 … h − 1). An edge whose middle is inside is probed there as
        // before; otherwise at the middle of its part inside
        let hi = (w as f64 - 0.5, h as f64 - 0.5);
        let inside = |x: f64, y: f64| x >= -0.5 && y >= -0.5 && x < hi.0 && y < hi.1;
        let (mut mx, mut my) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
        if !inside(mx, my) {
            let Some((t0, t1)) = clip_to_rect(x0, y0, x1 - x0, y1 - y0, -0.5, hi) else {
                continue;
            };
            let tm = (t0 + t1) / 2.0;
            mx = x0 + tm * (x1 - x0);
            my = y0 + tm * (y1 - y0);
        }
        let a = at(mx + nx, my + ny);
        let b = at(mx - nx, my - ny);
        if a < 0 || b < 0 || (a | b) & WATER_UNKNOWN as i32 != 0 {
            continue;
        }
        let (a, b) = (a as u8, b as u8);
        let water = if is_land(a) {
            b
        } else if is_land(b) {
            a
        } else {
            0
        };
        if water == 0 || (is_land(a) && is_land(b)) {
            continue;
        }
        ty[s] = if water & WATER_OCEAN != 0 {
            SEG_OCEAN
        } else {
            SEG_FRESH
        };
    }
    Segments { xy, ty, count }
}

/// Squared distance from (x, y) to segment s
#[inline]
fn point_segment2(xy: &[f32], s: usize, x: f64, y: f64) -> f64 {
    let x0 = xy[s * 4] as f64;
    let y0 = xy[s * 4 + 1] as f64;
    let dx = xy[s * 4 + 2] as f64 - x0;
    let dy = xy[s * 4 + 3] as f64 - y0;
    let l2 = dx * dx + dy * dy;
    let mut t = if l2 > 0.0 {
        ((x - x0) * dx + (y - y0) * dy) / l2
    } else {
        0.0
    };
    t = t.clamp(0.0, 1.0); // same as t < 0 ? 0 : t > 1 ? 1 : t (no NaN)
    let ex = x0 + t * dx - x;
    let ey = y0 + t * dy - y;
    ex * ex + ey * ey
}

/// Uniform grid of shoreline segments
struct SegmentIndex {
    cols: i64,
    rows: i64,
    start: Vec<i32>,
    items: Vec<i32>,
}

impl SegmentIndex {
    fn new(segs: &Segments, w: usize, h: usize) -> SegmentIndex {
        let cols = (w as f64 / CELL).ceil() as i64 + 1;
        let rows = (h as f64 / CELL).ceil() as i64 + 1;
        let clamp = |c: f64, count: i64| -> i64 {
            let c = c as i64;
            if c < 0 {
                0
            } else if c >= count {
                count - 1
            } else {
                c
            }
        };
        let cells = |s: usize| {
            let xy = segs.xy;
            let (a, b, c, d) = (
                xy[s * 4] as f64,
                xy[s * 4 + 1] as f64,
                xy[s * 4 + 2] as f64,
                xy[s * 4 + 3] as f64,
            );
            let cx0 = clamp((a.min(c) / CELL).floor(), cols);
            let cx1 = clamp((a.max(c) / CELL).floor(), cols);
            let cy0 = clamp((b.min(d) / CELL).floor(), rows);
            let cy1 = clamp((b.max(d) / CELL).floor(), rows);
            (cx0, cx1, cy0, cy1)
        };
        let nc = (cols * rows) as usize;
        let mut counts = vec![0i32; nc + 1];
        for s in 0..segs.count {
            if segs.ty[s] == 0 {
                continue;
            }
            let (cx0, cx1, cy0, cy1) = cells(s);
            for cy in cy0..=cy1 {
                for cx in cx0..=cx1 {
                    counts[(cy * cols + cx) as usize + 1] += 1;
                }
            }
        }
        for c in 0..nc {
            counts[c + 1] += counts[c];
        }
        let mut fill: Vec<i32> = counts[..nc].to_vec();
        let mut items = vec![0i32; counts[nc] as usize];
        for s in 0..segs.count {
            if segs.ty[s] == 0 {
                continue;
            }
            let (cx0, cx1, cy0, cy1) = cells(s);
            for cy in cy0..=cy1 {
                for cx in cx0..=cx1 {
                    let c = (cy * cols + cx) as usize;
                    items[fill[c] as usize] = s as i32;
                    fill[c] += 1;
                }
            }
        }
        SegmentIndex {
            cols,
            rows,
            start: counts,
            items,
        }
    }

    /// Nearest segment of `types` within one cell around (x, y); -1 if none
    fn nearest(&self, segs: &Segments, types: u8, x: f64, y: f64) -> i32 {
        let cx = (x / CELL).floor() as i64;
        let cy = (y / CELL).floor() as i64;
        let mut best = -1i32;
        let mut best_d = f64::INFINITY;
        for j in cy - 1..=cy + 1 {
            if j < 0 || j >= self.rows {
                continue;
            }
            for i in cx - 1..=cx + 1 {
                if i < 0 || i >= self.cols {
                    continue;
                }
                let c = (j * self.cols + i) as usize;
                for k in self.start[c]..self.start[c + 1] {
                    let s = self.items[k as usize] as usize;
                    if segs.ty[s] & types == 0 {
                        continue;
                    }
                    let d = point_segment2(segs.xy, s, x, y);
                    if d < best_d {
                        best_d = d;
                        best = s as i32;
                    }
                }
            }
        }
        best
    }
}

/// Segment assigned to every sample (`n` columns × `rows`) for the exact distance (as the exact distance, without the writes):
/// the caller writes sqrt(point_segment2) for active samples with a segment
#[allow(clippy::too_many_arguments)]
fn exact_assign(
    mask: &[u8],
    n: usize,
    rows: usize,
    segs: &Segments,
    index: &SegmentIndex,
    types: u8,
    is_a: impl Fn(u8) -> bool,
    active: &[u8],
) -> Vec<i32> {
    let cls: Vec<u8> = mask
        .iter()
        .map(|&m| {
            if is_a(m) {
                1
            } else if is_land(m) {
                2
            } else {
                0
            }
        })
        .collect();
    let mut seg_of = vec![-1i32; n * rows];
    let mut seed = vec![0u8; n * rows];
    for y in 0..rows {
        for x in 0..n {
            let i = y * n + x;
            let c = cls[i];
            if c == 0 {
                continue;
            }
            let o = 3 - c;
            if (x > 0 && cls[i - 1] == o)
                || (x < n - 1 && cls[i + 1] == o)
                || (y > 0 && cls[i - n] == o)
                || (y < rows - 1 && cls[i + n] == o)
            {
                let s = index.nearest(segs, types, x as f64, y as f64);
                if s >= 0 {
                    seed[i] = 1;
                    seg_of[i] = s;
                }
            }
        }
    }
    let mut assigned = vec![-1i32; n * rows];
    transform(
        |i| seed[i] != 0,
        n,
        rows,
        |at, d, column, row_of| {
            for x in 0..n {
                if d[x] < INF {
                    let c = column[x] as usize;
                    assigned[at + x] = seg_of[row_of[c] as usize * n + c];
                }
            }
        },
    );
    // Samples whose neighbors have changed since they were looked at: for the others the way back finds the same again
    let mut stale = vec![false; n * rows];
    let refine = |assigned: &mut Vec<i32>, stale: &mut Vec<bool>, x: usize, y: usize| {
        let i = y * n + x;
        let before = assigned[i];
        let mut best = before;
        if best < 0 || active[i] == 0 {
            return;
        }
        let (xf, yf) = (x as f64, y as f64);
        let mut best_d = point_segment2(segs.xy, best as usize, xf, yf);
        for dy in -1i64..=1 {
            let yy = y as i64 + dy;
            if yy < 0 || yy >= rows as i64 {
                continue;
            }
            for dx in -1i64..=1 {
                let xx = x as i64 + dx;
                if (dx == 0 && dy == 0) || xx < 0 || xx >= n as i64 {
                    continue;
                }
                let s = assigned[yy as usize * n + xx as usize];
                if s < 0 || s == best {
                    continue;
                }
                let d = point_segment2(segs.xy, s as usize, xf, yf);
                if d < best_d {
                    best_d = d;
                    best = s;
                }
            }
        }
        for step in [-1i32, 1] {
            for k in 0..256 {
                let s = best + step;
                if s < 0 || s as usize >= segs.count || segs.ty[s as usize] & types == 0 {
                    break;
                }
                let d = point_segment2(segs.xy, s as usize, xf, yf);
                if d >= best_d {
                    break;
                }
                best_d = d;
                best = s;
                stale[i] |= k == 255;
            }
        }
        if best != before {
            assigned[i] = best;
            for yy in y.saturating_sub(1)..(y + 2).min(rows) {
                for xx in x.saturating_sub(1)..(x + 2).min(n) {
                    stale[yy * n + xx] |= yy != y || xx != x;
                }
            }
        }
    };
    for y in 0..rows {
        for x in 0..n {
            stale[y * n + x] = false;
            refine(&mut assigned, &mut stale, x, y);
        }
    }
    for y in (0..rows).rev() {
        for x in (0..n).rev() {
            if stale[y * n + x] {
                refine(&mut assigned, &mut stale, x, y);
            }
        }
    }
    assigned
}

/// Exact distance (px) of sample i to its assigned segment, if active and assigned
#[inline]
fn exact_px(assigned: &[i32], active: &[u8], xy: &[f32], n: usize, i: usize) -> Option<f64> {
    let s = assigned[i];
    if s >= 0 && active[i] != 0 {
        Some(point_segment2(xy, s as usize, (i % n) as f64, (i / n) as f64).sqrt())
    } else {
        None
    }
}

/// The edges as shoreline for the exact distances; none for the binary version
struct Shore<'a> {
    segs: Segments<'a>,
    index: SegmentIndex,
}

impl<'a> Shore<'a> {
    fn new(mask: &[u8], w: usize, h: usize, segments: Option<&'a [f32]>) -> Option<Shore<'a>> {
        let xy = segments.filter(|s| !s.is_empty())?;
        let segs = classify_segments(mask, w, h, xy);
        let index = SegmentIndex::new(&segs, w, h);
        Some(Shore { segs, index })
    }
}

/// Binary distance (m) to the water with one of `bits`
fn to_water(mask: &[u8], w: usize, h: usize, spacing: f64, bits: u8) -> Vec<f32> {
    to_meters(&edt(mask, w, h, |m| m & bits != 0), spacing)
}

/// Signed distance (m) to the shoreline of all water; `sdf`: the binary distance to all water
fn signed(
    mask: &[u8],
    w: usize,
    h: usize,
    spacing: f64,
    shore: Option<&Shore>,
    mut sdf: Vec<f32>,
) -> Vec<f32> {
    let to_land = to_meters(&edt(mask, w, h, is_land), spacing);
    for i in 0..mask.len() {
        if mask[i] & WATER != 0 {
            sdf[i] = -to_land[i];
        }
    }
    drop(to_land);
    let Some(Shore { segs, index }) = shore else {
        return sdf;
    };
    let limit = EXACT_LIMIT_SDF_M / spacing;
    let active: Vec<u8> = sdf
        .iter()
        .map(|&v| ((v.abs() as f64) / spacing <= limit) as u8)
        .collect();
    let types = SEG_OCEAN | SEG_FRESH;
    let assigned = exact_assign(mask, w, h, segs, index, types, |m| m & WATER != 0, &active);
    for i in 0..mask.len() {
        if let Some(d) = exact_px(&assigned, &active, segs.xy, w, i) {
            sdf[i] = ((if mask[i] & WATER != 0 { -d } else { d }) * spacing) as f32;
        }
    }
    sdf
}

/// The land side of one type of water, exact near it; `field`: the binary distance to it
fn land_side(
    mask: &[u8],
    w: usize,
    h: usize,
    spacing: f64,
    shore: Option<&Shore>,
    (types, bit): (u8, u8),
    mut field: Vec<f32>,
) -> Vec<f32> {
    let Some(Shore { segs, index }) = shore else {
        return field;
    };
    let limit = EXACT_LIMIT_LAND_M / spacing;
    let active: Vec<u8> = (0..mask.len())
        .map(|i| ((field[i] as f64) / spacing <= limit && is_land(mask[i])) as u8)
        .collect();
    let assigned = exact_assign(mask, w, h, segs, index, types, |m| m & bit != 0, &active);
    for i in 0..mask.len() {
        if let Some(d) = exact_px(&assigned, &active, segs.xy, w, i) {
            if is_land(mask[i]) {
                field[i] = (d * spacing) as f32;
            }
        }
    }
    field
}

const OCEAN_SIDE: (u8, u8) = (SEG_OCEAN, WATER_OCEAN);
const FRESH_SIDE: (u8, u8) = (SEG_FRESH, WATER_FRESH);

/// sdf, toOcean, toFresh
pub fn build(
    mask: &[u8],
    w: usize,
    h: usize,
    spacing: f64,
    segments: Option<&[f32]>,
) -> [Vec<f32>; 3] {
    let shore = Shore::new(mask, w, h, segments);
    let to_ocean = to_water(mask, w, h, spacing, WATER_OCEAN);
    let to_fresh = to_water(mask, w, h, spacing, WATER_FRESH);
    let nearer: Vec<f32> = to_ocean
        .iter()
        .zip(&to_fresh)
        .map(|(&o, &f)| if o < f { o } else { f })
        .collect();
    [
        signed(mask, w, h, spacing, shore.as_ref(), nearer),
        land_side(mask, w, h, spacing, shore.as_ref(), OCEAN_SIDE, to_ocean),
        land_side(mask, w, h, spacing, shore.as_ref(), FRESH_SIDE, to_fresh),
    ]
}

/// One of the three alone (0: sdf, 1: toOcean, 2: toFresh), the same to the bit: they do not need each other, so the
/// Preview makes them side by side
#[wasm_bindgen]
pub fn build_water_field(
    mask: &[u8],
    width: usize,
    height: usize,
    spacing: f64,
    segments: &[f32],
    field: u8,
) -> Vec<f32> {
    let (w, h) = (width, height);
    let shore = Shore::new(mask, w, h, Some(segments));
    if field == 0 {
        // The nearer of the two waters
        let nearer = to_water(mask, w, h, spacing, WATER);
        return signed(mask, w, h, spacing, shore.as_ref(), nearer);
    }
    let side = if field == 1 { OCEAN_SIDE } else { FRESH_SIDE };
    let binary = to_water(mask, w, h, spacing, side.1);
    land_side(mask, w, h, spacing, shore.as_ref(), side, binary)
}

/// Wasm entry: the three fields concatenated (sdf, toOcean, toFresh; width × height each).
/// `segments`: polygon edges in grid coordinates (x0, y0, x1, y1 per edge), or omitted for the binary version
#[wasm_bindgen]
pub fn build_water_fields(
    mask: &[u8],
    width: usize,
    height: usize,
    spacing: f64,
    segments: Option<Box<[f32]>>,
) -> Vec<f32> {
    let fields = build(mask, width, height, spacing, segments.as_deref());
    let mut out = Vec::with_capacity(3 * width * height);
    for f in fields {
        out.extend_from_slice(&f);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_field_alone_is_the_same() {
        let (w, h) = (40, 30);
        // Sea on the left, a river across, a pond; land and an unknown corner
        let mask: Vec<u8> = (0..w * h)
            .map(|i| match (i % w, i / w) {
                (x, y) if x < 6 + y / 6 => WATER_OCEAN,
                (_, 12..=14) => WATER_FRESH,
                (30..=33, 20..=24) => WATER_FRESH,
                (36.., 26..) => WATER_UNKNOWN,
                _ => 0,
            })
            .collect();
        let edges = [
            5.6, -0.5, 10.3, 29.5, 8.0, 11.6, 39.5, 11.4, 39.5, 14.6, 8.4, 14.5, 29.7, 19.6, 33.4,
            19.5, 33.4, 24.4, 29.6, 24.5,
        ];
        let all = build(&mask, w, h, 10.0, Some(&edges));
        for (k, f) in all.iter().enumerate() {
            assert!(*f == build_water_field(&mask, w, h, 10.0, &edges, k as u8));
            assert!(f.iter().any(|&d| d != 0.0 && d.abs() < 100.0));
        }
    }
}
