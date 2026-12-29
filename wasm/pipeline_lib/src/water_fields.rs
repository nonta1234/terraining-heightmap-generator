//! Water distance fields (ADR 0005 §16 / §18 / §19 / §21 / §22; method and result type in
//! `app/core/water/distance.ts`). f64 arithmetic, f32 storage, fixed loop orders and tie breaks.
//! Index loops are kept on purpose (the grid indices are the algorithm's).
#![allow(clippy::needless_range_loop)]

use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    /// A JS function that takes the share done (0–1)
    #[wasm_bindgen(typescript_type = "(share: number) => void")]
    pub type Report;
    #[wasm_bindgen(method)]
    fn call(this: &Report, this_arg: &JsValue, share: f64);
}

// Mask bits (app/core/water/rasterize.ts)
const WATER_OCEAN: u8 = 1;
const WATER_FRESH: u8 = 2;
const WATER_UNKNOWN: u8 = 4;
const WATER: u8 = WATER_OCEAN | WATER_FRESH;

/// ESTUARY_LIMIT_M = PROFILE_LIMITS.ocean.water (app/core/water/profile.ts)
const ESTUARY_LIMIT_M: f64 = 500.0;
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

/// Squared distance to the nearest seed and its index
fn transform(seeds: &[u8], w: usize, h: usize) -> (Vec<f64>, Vec<i32>) {
    let mut col_dist = vec![0f64; w * h];
    let mut col_row = vec![0i32; w * h];
    let long = w.max(h);
    let mut f = vec![0f64; long];
    let mut d = vec![0f64; long];
    let mut arg = vec![0i32; long];
    let mut v = vec![0usize; long];
    let mut z = vec![0f64; long + 1];
    for x in 0..w {
        for y in 0..h {
            f[y] = if seeds[y * w + x] != 0 { 0.0 } else { INF };
        }
        edt1d(&f, &mut d, &mut arg, &mut v, &mut z, h);
        for y in 0..h {
            col_dist[y * w + x] = d[y];
            col_row[y * w + x] = arg[y];
        }
    }
    let mut dist2 = vec![0f64; w * h];
    let mut nearest = vec![0i32; w * h];
    for y in 0..h {
        let row = y * w;
        f[..w].copy_from_slice(&col_dist[row..row + w]);
        edt1d(&f, &mut d, &mut arg, &mut v, &mut z, w);
        for x in 0..w {
            dist2[row + x] = d[x];
            let c = arg[x];
            nearest[row + x] = if d[x] >= INF || c < 0 {
                -1
            } else {
                col_row[row + c as usize] * w as i32 + c
            };
        }
    }
    (dist2, nearest)
}

/// Euclidean distance (px) to the nearest sample where `is_seed`; ∞ without seeds
fn edt(mask: &[u8], w: usize, h: usize, is_seed: impl Fn(u8) -> bool) -> Vec<f32> {
    let seeds: Vec<u8> = mask.iter().map(|&m| is_seed(m) as u8).collect();
    let (dist2, _) = transform(&seeds, w, h);
    dist2
        .iter()
        .map(|&d| {
            if d >= INF {
                f32::INFINITY
            } else {
                d.sqrt() as f32
            }
        })
        .collect()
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

/// Binary min-heap of (key, index) with lazy deletion
struct MinHeap {
    keys: Vec<f64>,
    vals: Vec<usize>,
}

impl MinHeap {
    fn push(&mut self, key: f64, val: usize) {
        let mut c = self.keys.len();
        self.keys.push(key);
        self.vals.push(val);
        while c > 0 {
            let p = (c - 1) >> 1;
            if self.keys[p] <= key {
                break;
            }
            self.keys[c] = self.keys[p];
            self.vals[c] = self.vals[p];
            c = p;
        }
        self.keys[c] = key;
        self.vals[c] = val;
    }

    fn pop(&mut self) -> (f64, usize) {
        let top = (self.keys[0], self.vals[0]);
        let key = self.keys.pop().unwrap();
        let val = self.vals.pop().unwrap();
        let size = self.keys.len();
        if size == 0 {
            return top;
        }
        let mut c = 0;
        loop {
            let mut k = 2 * c + 1;
            if k >= size {
                break;
            }
            if k + 1 < size && self.keys[k + 1] < self.keys[k] {
                k += 1;
            }
            if self.keys[k] >= key {
                break;
            }
            self.keys[c] = self.keys[k];
            self.vals[c] = self.vals[k];
            c = k;
        }
        self.keys[c] = key;
        self.vals[c] = val;
        top
    }
}

/// 16-neighbour steps (dx, dy, length)
const STEP_XY: [(i32, i32); 16] = [
    (1, 0),
    (-1, 0),
    (0, 1),
    (0, -1),
    (1, 1),
    (1, -1),
    (-1, 1),
    (-1, -1),
    (2, 1),
    (2, -1),
    (-2, 1),
    (-2, -1),
    (1, 2),
    (1, -2),
    (-1, 2),
    (-1, -2),
];

/// Distance within water to the ocean / fresh boundary
fn estuary_distance(mask: &[u8], w: usize, h: usize, spacing: f64, limit_m: f64) -> Vec<f32> {
    let n = w * h;
    let mut dist = vec![f64::INFINITY; n];
    let ty = |m: u8| -> u8 {
        if m & WATER_OCEAN != 0 {
            1
        } else if m & WATER_FRESH != 0 {
            2
        } else {
            0
        }
    };
    let mut heap = MinHeap {
        keys: Vec::with_capacity(1024),
        vals: Vec::with_capacity(1024),
    };
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            let t = ty(mask[i]);
            if t == 0 {
                continue;
            }
            let other = 3 - t;
            if (x > 0 && ty(mask[i - 1]) == other)
                || (x < w - 1 && ty(mask[i + 1]) == other)
                || (y > 0 && ty(mask[i - w]) == other)
                || (y < h - 1 && ty(mask[i + w]) == other)
            {
                dist[i] = 0.5;
                heap.push(0.5, i);
            }
        }
    }
    let steps: Vec<(i32, i32, f64)> = STEP_XY
        .iter()
        .map(|&(dx, dy)| (dx, dy, ((dx * dx + dy * dy) as f64).sqrt()))
        .collect();
    let limit = limit_m / spacing;
    let (s, rows) = (w as i32, h as i32);
    while !heap.keys.is_empty() {
        let (d, i) = heap.pop();
        if d > dist[i] || d > limit {
            continue;
        }
        let x = (i % w) as i32;
        let y = (i / w) as i32;
        for &(dx, dy, len) in &steps {
            let nx = x + dx;
            let ny = y + dy;
            if nx < 0 || nx >= s || ny < 0 || ny >= rows {
                continue;
            }
            let j = (ny * s + nx) as usize;
            if ty(mask[j]) == 0 {
                continue;
            }
            // Knight moves pass between two samples: both must be water. Diagonal moves are not tested on purpose: a
            // river one sample wide on a diagonal is rasterized as samples joined at their corners only, the same shape
            // as two land samples touching at a corner, and testing would cut such rivers off from the estuary (user
            // decision 2026-12-11: the shortcut of a few samples between corner-touching water bodies is accepted)
            if dx.abs() == 2
                && (ty(mask[(y * s + x + dx / 2) as usize]) == 0
                    || ty(mask[(ny * s + x + dx / 2) as usize]) == 0)
            {
                continue;
            }
            if dy.abs() == 2
                && (ty(mask[((y + dy / 2) * s + x) as usize]) == 0
                    || ty(mask[((y + dy / 2) * s + nx) as usize]) == 0)
            {
                continue;
            }
            let nd = d + len;
            if nd < dist[j] {
                dist[j] = nd;
                heap.push(nd, j);
            }
        }
    }
    dist.iter()
        .map(|&d| {
            if d <= limit {
                (d * spacing) as f32
            } else {
                NO_SHORE_M as f32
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
    let (_, nearest_seed) = transform(&seed, n, rows);
    let mut assigned = vec![-1i32; n * rows];
    for i in 0..n * rows {
        let k = nearest_seed[i];
        if k >= 0 {
            assigned[i] = seg_of[k as usize];
        }
    }
    let refine = |assigned: &mut Vec<i32>, x: usize, y: usize| {
        let i = y * n + x;
        let mut best = assigned[i];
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
            for _ in 0..256 {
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
            }
        }
        assigned[i] = best;
    };
    for y in 0..rows {
        for x in 0..n {
            refine(&mut assigned, x, y);
        }
    }
    for y in (0..rows).rev() {
        for x in (0..n).rev() {
            refine(&mut assigned, x, y);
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

/// sdf, toOcean, toFresh, estuary. `report`: called with the share done after each part (by its usual time)
pub fn build(
    mask: &[u8],
    w: usize,
    h: usize,
    spacing: f64,
    segments: Option<&[f32]>,
    report: &dyn Fn(f64),
) -> [Vec<f32>; 4] {
    let mut to_ocean = to_meters(&edt(mask, w, h, |m| m & WATER_OCEAN != 0), spacing);
    report(0.1);
    let mut to_fresh = to_meters(&edt(mask, w, h, |m| m & WATER_FRESH != 0), spacing);
    report(0.2);
    let to_land = to_meters(&edt(mask, w, h, is_land), spacing);
    let mut sdf: Vec<f32> = (0..mask.len())
        .map(|i| {
            if mask[i] & WATER != 0 {
                -to_land[i]
            } else if to_ocean[i] < to_fresh[i] {
                to_ocean[i]
            } else {
                to_fresh[i]
            }
        })
        .collect();
    report(0.3);
    let estuary = estuary_distance(mask, w, h, spacing, ESTUARY_LIMIT_M);
    report(0.4);
    let xy = match segments {
        Some(s) if !s.is_empty() => s,
        _ => return [sdf, to_ocean, to_fresh, estuary],
    };
    let segs = classify_segments(mask, w, h, xy);
    let index = SegmentIndex::new(&segs, w, h);
    let count = w * h;
    let limit_sdf = EXACT_LIMIT_SDF_M / spacing;
    let limit_land = EXACT_LIMIT_LAND_M / spacing;

    // Union shoreline: signed exact distance
    let active: Vec<u8> = sdf
        .iter()
        .map(|&v| ((v.abs() as f64) / spacing <= limit_sdf) as u8)
        .collect();
    let assigned = exact_assign(
        mask,
        w,
        h,
        &segs,
        &index,
        SEG_OCEAN | SEG_FRESH,
        |m| m & WATER != 0,
        &active,
    );
    for i in 0..count {
        if let Some(d) = exact_px(&assigned, &active, xy, w, i) {
            sdf[i] = ((if mask[i] & WATER != 0 { -d } else { d }) * spacing) as f32;
        }
    }
    report(0.7);
    // Land side of each water type
    for (types, bit, field, share) in [
        (SEG_OCEAN, WATER_OCEAN, &mut to_ocean, 0.85),
        (SEG_FRESH, WATER_FRESH, &mut to_fresh, 1.0),
    ] {
        let active: Vec<u8> = (0..count)
            .map(|i| ((field[i] as f64) / spacing <= limit_land && is_land(mask[i])) as u8)
            .collect();
        let assigned = exact_assign(mask, w, h, &segs, &index, types, |m| m & bit != 0, &active);
        for i in 0..count {
            if let Some(d) = exact_px(&assigned, &active, xy, w, i) {
                if is_land(mask[i]) {
                    field[i] = (d * spacing) as f32;
                }
            }
        }
        report(share);
    }
    [sdf, to_ocean, to_fresh, estuary]
}

/// Wasm entry: the four fields concatenated (sdf, toOcean, toFresh, estuary; width × height each).
/// `segments`: polygon edges in grid coordinates (x0, y0, x1, y1 per edge), or omitted for the binary version.
/// `report`: called with the share done on the way
#[wasm_bindgen]
pub fn build_water_fields(
    mask: &[u8],
    width: usize,
    height: usize,
    spacing: f64,
    segments: Option<Box<[f32]>>,
    report: Option<Report>,
) -> Vec<f32> {
    let report = |share: f64| {
        if let Some(r) = &report {
            r.call(&JsValue::UNDEFINED, share);
        }
    };
    let [sdf, to_ocean, to_fresh, estuary] =
        build(mask, width, height, spacing, segments.as_deref(), &report);
    let mut out = Vec::with_capacity(4 * width * height);
    out.extend_from_slice(&sdf);
    out.extend_from_slice(&to_ocean);
    out.extend_from_slice(&to_fresh);
    out.extend_from_slice(&estuary);
    out
}

/// Samples this close (px) to a waterway line or to a thin water centerline link the channel (any line width: a line
/// always has a sample within 0.5 px in every step along it, so these samples form an 8-connected path)
const CHANNEL_LINK_PX: f64 = 0.75;

/// Channel estuary distance (m, ADR 0005 §28) on land samples near thin water and waterway line channels: the
/// distance from the ocean measured through fresh water and the channels, so only channels that reach the sea are
/// pulled to the ocean profile. Steps (8 neighbours) go from the ocean into "links" (fresh water, or land within
/// the channel core) and from links into "banks" (other land samples the channel distances reach: the channel
/// walls), and banks pass on only to banks, so a channel does not connect to the sea through the walls of another.
/// NO_SHORE_M on water samples, farther than ESTUARY_LIMIT_M, or unconnected.
pub fn channel_estuary(
    mask: &[u8],
    thin_dist: &[f32],
    thin_half: &[f32],
    line_dist: &[f32],
    w: usize,
    h: usize,
    spacing: f64,
) -> Vec<f32> {
    const BLOCKED: u8 = 0;
    const LINK: u8 = 1;
    const BANK: u8 = 2;
    const OCEAN: u8 = 3;
    let n = w * h;
    let link = CHANNEL_LINK_PX * spacing;
    let class: Vec<u8> = (0..n)
        .map(|i| {
            let m = mask[i];
            if m & WATER_OCEAN != 0 {
                return OCEAN;
            }
            if m & WATER_FRESH != 0 {
                return LINK;
            }
            let t = thin_dist[i] as f64;
            let l = line_dist[i] as f64;
            if l <= link || (t < 1e5 && t <= link.max(thin_half[i] as f64)) {
                LINK
            } else if (l < 1e5 || t < 1e5) && m & WATER_UNKNOWN == 0 {
                BANK
            } else {
                BLOCKED
            }
        })
        .collect();
    let mut dist = vec![f64::INFINITY; n];
    let mut heap = MinHeap {
        keys: Vec::with_capacity(1024),
        vals: Vec::with_capacity(1024),
    };
    for (i, &c) in class.iter().enumerate() {
        if c == OCEAN {
            dist[i] = 0.0;
            heap.push(0.0, i);
        }
    }
    let limit = ESTUARY_LIMIT_M / spacing;
    let (s, rows) = (w as i32, h as i32);
    while !heap.keys.is_empty() {
        let (d, i) = heap.pop();
        if d > dist[i] || d > limit {
            continue;
        }
        let from = class[i];
        let x = (i % w) as i32;
        let y = (i / w) as i32;
        for &(dx, dy) in &STEP_XY[..8] {
            let nx = x + dx;
            let ny = y + dy;
            if nx < 0 || nx >= s || ny < 0 || ny >= rows {
                continue;
            }
            let j = (ny * s + nx) as usize;
            let to = class[j];
            let ok = match from {
                OCEAN => to == LINK,
                LINK => to == LINK || to == BANK,
                _ => to == BANK,
            };
            if !ok {
                continue;
            }
            let nd = d + if dx != 0 && dy != 0 {
                std::f64::consts::SQRT_2
            } else {
                1.0
            };
            if nd < dist[j] {
                dist[j] = nd;
                heap.push(nd, j);
            }
        }
    }
    (0..n)
        .map(|i| {
            if is_land(mask[i]) && dist[i] <= limit {
                (dist[i] * spacing) as f32
            } else {
                NO_SHORE_M as f32
            }
        })
        .collect()
}

/// Wasm entry: channel_estuary (width × height)
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn build_channel_estuary(
    mask: &[u8],
    thin_dist: &[f32],
    thin_half: &[f32],
    line_dist: &[f32],
    width: usize,
    height: usize,
    spacing: f64,
) -> Vec<f32> {
    channel_estuary(
        mask, thin_dist, thin_half, line_dist, width, height, spacing,
    )
}
