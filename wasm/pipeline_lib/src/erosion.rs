//! Pipeline stage 4: hydraulic erosion with droplets, then thermal erosion (ADR 0021).
//! Parameters and method in `app/core/effects/erosion.ts`. f64 arithmetic, heights stored as f32, brush weights
//! stored as f32, sqrt instead of hypot; THERMAL_REACH_M there follows the thermal constants here.
//! Two shortcuts that do not change a bit: the droplet brush skips its bounds test when it is wholly inside, and
//! the thermal step skips cells whose neighborhood did not change (see `ThermalRelaxer::changed`).

use wasm_bindgen::prelude::*;

use crate::hash::pcg;

const MAX_TRAVEL_LIMIT: f64 = 500.0;
const BRUSH_RADIUS_LIMIT: f64 = 30.0;
const TALUS_ANGLE_MIN: f64 = 10.0;
const TALUS_ANGLE_MAX: f64 = 60.0;

/// Grid spacing (m) where the constants were calibrated (REFERENCE_SPACING_M)
const REFERENCE_SPACING_M: f64 = 14.0;
const INERTIA: f64 = 0.05;
const CAPACITY_M: f64 = 4.0;
const MIN_CAPACITY: f64 = 0.01;
const ERODE_SPEED: f64 = 0.3;
const DEPOSIT_SPEED: f64 = 0.3;
const GRAVITY: f64 = 4.0;
const EVAPORATION_PER_10M: f64 = 0.01;

const THERMAL_ITERATIONS_AT_REFERENCE: f64 = 20.0;
const THERMAL_MIN_ITERATIONS: u32 = 8;
const THERMAL_FACTOR: f64 = 0.5;

#[inline]
fn is_water(mask: &Option<Box<[u8]>>, i: usize) -> bool {
    match mask {
        Some(m) => m[i] & 3 != 0,
        None => false,
    }
}

/// Math.min / Math.max for values that are never NaN. Rust's f64::min / max must ignore NaN, which compiles to a
/// longer sequence than the Wasm instruction; these match JS for every non-NaN input except the sign of a zero
#[inline(always)]
fn fmin(a: f64, b: f64) -> f64 {
    if a < b {
        a
    } else {
        b
    }
}

#[inline(always)]
fn fmax(a: f64, b: f64) -> f64 {
    if a > b {
        a
    } else {
        b
    }
}

/// JS Math.round for the non-negative values used here
#[inline]
fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

#[wasm_bindgen]
pub struct DropletEroder {
    heights: Vec<f32>,
    width: usize,
    height: usize,
    spacing: f64,
    seed: u32,
    mask: Option<Box<[u8]>>,
    total: u32,
    steps: u32,
    evaporation: f64,
    erode_speed: f64,
    capacity: f64,
    min_capacity: f64,
    deposit_speed: f64,
    gravity: f64,
    floor_steps: f64,
    border: isize,
    brush_dx: Vec<isize>,
    brush_dy: Vec<isize>,
    brush_w: Vec<f32>,
    /// brush_w as f64 (exact), the brush offsets dy × width + dx, and the brush reach in samples
    brush_w64: Vec<f64>,
    brush_off: Vec<isize>,
    brush_reach: isize,
    /// k = spacing / REFERENCE_SPACING_M and rain (%), for the droplet count of set_frame
    k: f64,
    rain: f64,
    /// Spawn frame (set_frame): positions are drawn over [0, frame_max_x] × [0, frame_max_y] of the frame, then shifted by (−ox, −oy)
    frame_max_x: f64,
    frame_max_y: f64,
    ox: f64,
    oy: f64,
}

#[wasm_bindgen]
impl DropletEroder {
    /// Parameters as ErosionParams in app/core/effects/erosion.ts (rain, maxTravel, brushRadius, strength, carry in their units)
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        input: &[f32],
        width: usize,
        height: usize,
        spacing: f64,
        rain: f64,
        max_travel: f64,
        brush_radius: f64,
        strength: f64,
        carry: f64,
        seed: u32,
        mask: Option<Box<[u8]>>,
    ) -> DropletEroder {
        let k = spacing / REFERENCE_SPACING_M;
        let (sx, sy) = ((width - 1) as f64, (height - 1) as f64);
        let total = js_round(sx * sy * k * k * rain / 100.0) as u32;
        let steps = (js_round(max_travel.min(MAX_TRAVEL_LIMIT) / spacing) as u32).max(1);
        let evaporation = (EVAPORATION_PER_10M * spacing / 10.0).min(0.5);
        let erode_speed = (ERODE_SPEED * strength / 100.0 * k).min(1.0);
        let deposit_speed = (DEPOSIT_SPEED * k).min(1.0);
        let capacity = CAPACITY_M * carry / 100.0 / (k * k);
        let min_capacity = MIN_CAPACITY / (k * k);
        let gravity = GRAVITY * k;
        let floor_steps = (1.0 / k).max(1.0);
        let r = (brush_radius.min(BRUSH_RADIUS_LIMIT) / spacing).max(1.0);
        let reach = r.ceil() as isize;
        let border = reach + floor_steps.ceil() as isize;
        let mut brush_dx = Vec::new();
        let mut brush_dy = Vec::new();
        let mut w = Vec::new();
        let mut sum = 0.0;
        for y in -reach..=reach {
            for x in -reach..=reach {
                let (fx, fy) = (x as f64, y as f64);
                let d = (fx * fx + fy * fy).sqrt();
                if d >= r {
                    continue;
                }
                brush_dx.push(x);
                brush_dy.push(y);
                w.push(r - d);
                sum += r - d;
            }
        }
        let brush_w: Vec<f32> = w.iter().map(|v| (v / sum) as f32).collect();
        let brush_w64 = brush_w.iter().map(|v| *v as f64).collect();
        let brush_off = brush_dx
            .iter()
            .zip(&brush_dy)
            .map(|(x, y)| y * width as isize + x)
            .collect();
        DropletEroder {
            heights: input.to_vec(),
            width,
            height,
            spacing,
            seed,
            mask,
            total,
            steps,
            evaporation,
            erode_speed,
            capacity,
            min_capacity,
            deposit_speed,
            gravity,
            floor_steps,
            border,
            brush_dx,
            brush_dy,
            brush_w,
            brush_w64,
            brush_off,
            brush_reach: reach,
            k,
            rain,
            frame_max_x: sx,
            frame_max_y: sy,
            ox: 0.0,
            oy: 0.0,
        }
    }

    /// DL chunks (ADR 0009 / 0021): draw the droplets over the whole grid (`whole_width` × `whole_height` samples,
    /// padding included) whose sample (ox, oy) is this grid's sample (0, 0). Droplets that start outside this grid are
    /// skipped, so every chunk runs the same droplets as the undivided grid, in the same order. Sets `total` to the
    /// whole grid's count (the same expression as new(), so a frame equal to the grid changes nothing)
    pub fn set_frame(&mut self, whole_width: usize, whole_height: usize, ox: usize, oy: usize) {
        let k = self.k;
        let (sx, sy) = ((whole_width - 1) as f64, (whole_height - 1) as f64);
        self.total = js_round(sx * sy * k * k * self.rain / 100.0) as u32;
        self.frame_max_x = sx;
        self.frame_max_y = sy;
        self.ox = ox as f64;
        self.oy = oy as f64;
    }

    /// Number of droplets
    #[wasm_bindgen(getter)]
    pub fn total(&self) -> u32 {
        self.total
    }

    /// Current heights (a copy)
    pub fn heights(&self) -> Vec<f32> {
        self.heights.clone()
    }

    /// Run droplets [from, to)
    pub fn run(&mut self, from: u32, to: u32) {
        let width = self.width;
        let spacing = self.spacing;
        let (max_x, max_y) = ((width - 1) as f64, (self.height - 1) as f64);
        let (maxi_x, maxi_y) = (width as isize - 1, self.height as isize - 1);
        let seed = pcg(self.seed);
        for n in from..to {
            let r1 = pcg(n ^ seed);
            let r2 = pcg(r1 ^ 0x9E37_79B9);
            let mut x = (r1 as f64 / 4_294_967_296.0) * self.frame_max_x - self.ox;
            let mut y = (r2 as f64 / 4_294_967_296.0) * self.frame_max_y - self.oy;
            if x < 0.0 || y < 0.0 || x > max_x || y > max_y {
                continue;
            }
            if is_water(
                &self.mask,
                js_round(y) as usize * width + js_round(x) as usize,
            ) {
                continue;
            }
            let mut dir_x = 0.0;
            let mut dir_y = 0.0;
            let mut speed = 1.0f64;
            let mut water = 1.0;
            let mut sediment = 0.0;
            for _ in 0..self.steps {
                let cxf = x.floor();
                let cyf = y.floor();
                let fx = x - cxf;
                let fy = y - cyf;
                let (cx, cy) = (cxf as isize, cyf as isize);
                let i = cy as usize * width + cx as usize;
                if is_water(&self.mask, i) {
                    break;
                }
                let h = &mut self.heights;
                let h00 = h[i] as f64;
                let h10 = h[i + 1] as f64;
                let h01 = h[i + width] as f64;
                let h11 = h[i + width + 1] as f64;
                let gx = (h10 - h00) * (1.0 - fy) + (h11 - h01) * fy;
                let gy = (h01 - h00) * (1.0 - fx) + (h11 - h10) * fx;
                let height = h00 * (1.0 - fx) * (1.0 - fy)
                    + h10 * fx * (1.0 - fy)
                    + h01 * (1.0 - fx) * fy
                    + h11 * fx * fy;
                dir_x = dir_x * INERTIA - gx * (1.0 - INERTIA);
                dir_y = dir_y * INERTIA - gy * (1.0 - INERTIA);
                let len = (dir_x * dir_x + dir_y * dir_y).sqrt();
                if len < 1e-12 {
                    break;
                }
                dir_x /= len;
                dir_y /= len;
                let nx = x + dir_x;
                let ny = y + dir_y;
                if nx < 0.0 || ny < 0.0 || nx >= max_x || ny >= max_y {
                    break;
                }
                let ncxf = nx.floor();
                let ncyf = ny.floor();
                let nfx = nx - ncxf;
                let nfy = ny - ncyf;
                let j = ncyf as usize * width + ncxf as usize;
                let new_height = h[j] as f64 * (1.0 - nfx) * (1.0 - nfy)
                    + h[j + 1] as f64 * nfx * (1.0 - nfy)
                    + h[j + width] as f64 * (1.0 - nfx) * nfy
                    + h[j + width + 1] as f64 * nfx * nfy;
                let dh = new_height - height;
                let slope = -dh / spacing;
                let capacity = fmax(slope * speed * water * self.capacity, self.min_capacity);
                if sediment > capacity || dh > 0.0 {
                    let amount = if dh > 0.0 {
                        fmin(dh, sediment)
                    } else {
                        (sediment - capacity) * self.deposit_speed
                    };
                    sediment -= amount;
                    if dh <= 0.0 && spacing < REFERENCE_SPACING_M {
                        self.deposit_cone(x, y, amount);
                    } else {
                        let h = &mut self.heights;
                        h[i] = (h00 + amount * (1.0 - fx) * (1.0 - fy)) as f32;
                        h[i + 1] = (h10 + amount * fx * (1.0 - fy)) as f32;
                        h[i + width] = (h01 + amount * (1.0 - fx) * fy) as f32;
                        h[i + width + 1] = (h11 + amount * fx * fy) as f32;
                    }
                } else {
                    let drop = -dh * self.floor_steps;
                    let floor = height - drop;
                    let amount = fmin((capacity - sediment) * self.erode_speed, drop);
                    let mut taken = 0.0;
                    let border = self.border;
                    let reach = self.brush_reach;
                    if cx - reach >= border
                        && cy - reach >= border
                        && cx + reach <= maxi_x - border
                        && cy + reach <= maxi_y - border
                    {
                        // The whole brush is inside the border: no bounds test per sample (same samples, same order)
                        let base = cy as usize * width + cx as usize;
                        for b in 0..self.brush_w.len() {
                            let k = (base as isize + self.brush_off[b]) as usize;
                            if is_water(&self.mask, k) {
                                continue;
                            }
                            let hk = self.heights[k] as f64;
                            let e = fmin(amount * self.brush_w64[b], fmax(hk - floor, 0.0));
                            self.heights[k] = (hk - e) as f32;
                            taken += e;
                        }
                    } else {
                        for b in 0..self.brush_w.len() {
                            let bx = cx + self.brush_dx[b];
                            let by = cy + self.brush_dy[b];
                            if bx < border
                                || by < border
                                || bx > maxi_x - border
                                || by > maxi_y - border
                            {
                                continue;
                            }
                            let k = by as usize * width + bx as usize;
                            if is_water(&self.mask, k) {
                                continue;
                            }
                            let hk = self.heights[k] as f64;
                            let e = fmin(amount * self.brush_w[b] as f64, fmax(hk - floor, 0.0));
                            self.heights[k] = (hk - e) as f32;
                            taken += e;
                        }
                    }
                    sediment += taken;
                }
                speed = fmax(speed * speed + slope * self.gravity, 0.0).sqrt();
                water *= 1.0 - self.evaporation;
                x = nx;
                y = ny;
            }
        }
    }
}

impl DropletEroder {
    /// Deposit over a cone of radius REFERENCE_SPACING_M around (x, y) (weights normalized)
    fn deposit_cone(&mut self, x: f64, y: f64, amount: f64) {
        let (width, height) = (self.width as isize, self.height as isize);
        let rad = REFERENCE_SPACING_M / self.spacing;
        let reach = rad.ceil() as isize;
        let cx = js_round(x) as isize;
        let cy = js_round(y) as isize;
        let x0 = (cx - reach).max(0);
        let x1 = (cx + reach).min(width - 1);
        let y0 = (cy - reach).max(0);
        let y1 = (cy + reach).min(height - 1);
        let mut sum = 0.0;
        for by in y0..=y1 {
            for bx in x0..=x1 {
                let (dx, dy) = (bx as f64 - x, by as f64 - y);
                sum += fmax(rad - (dx * dx + dy * dy).sqrt(), 0.0);
            }
        }
        if sum <= 0.0 {
            return;
        }
        let scale = amount / sum;
        for by in y0..=y1 {
            for bx in x0..=x1 {
                let (dx, dy) = (bx as f64 - x, by as f64 - y);
                let w = rad - (dx * dx + dy * dy).sqrt();
                if w > 0.0 {
                    let i = (by * width + bx) as usize;
                    self.heights[i] = (self.heights[i] as f64 + w * scale) as f32;
                }
            }
        }
    }
}

const NEIGHBOR_DX: [isize; 8] = [1, -1, 0, 0, 1, -1, 1, -1];
const NEIGHBOR_DY: [isize; 8] = [0, 0, 1, -1, 1, 1, -1, -1];

/// Thermal iterations for a grid spacing
pub fn thermal_iterations(spacing: f64) -> u32 {
    ((THERMAL_ITERATIONS_AT_REFERENCE * REFERENCE_SPACING_M / spacing).ceil() as u32)
        .max(THERMAL_MIN_ITERATIONS)
}

/// Talus relaxation: Jacobi update, allowed difference
/// max(tan(talus) × distance, the pair's difference in the reference DEM); water neither gives nor receives
#[wasm_bindgen]
pub struct ThermalRelaxer {
    a: Vec<f32>,
    b: Vec<f32>,
    reference: Vec<f32>,
    width: usize,
    height: usize,
    mask: Option<Box<[u8]>>,
    iterations: u32,
    tan: f64,
    dist: [f64; 8],
    /// Cells whose height changed in the last step or that had excess in it (all before the first step). A cell with
    /// none of these in its 3 × 3 neighborhood has the same excess as in the last step, which was none, so the step
    /// skips it: the result is the same bit for bit as visiting every cell
    changed: Vec<u8>,
    /// Cells with excess in the current step (they may move less than one f32 step and still feed their neighbors)
    active: Vec<u8>,
    first: bool,
}

#[wasm_bindgen]
impl ThermalRelaxer {
    #[wasm_bindgen(constructor)]
    pub fn new(
        heights: &[f32],
        reference: &[f32],
        width: usize,
        height: usize,
        spacing: f64,
        talus_angle: f64,
        mask: Option<Box<[u8]>>,
    ) -> ThermalRelaxer {
        let angle = talus_angle.clamp(TALUS_ANGLE_MIN, TALUS_ANGLE_MAX);
        let mut dist = [0.0; 8];
        for k in 0..8 {
            let (x, y) = (NEIGHBOR_DX[k] as f64, NEIGHBOR_DY[k] as f64);
            dist[k] = (x * x + y * y).sqrt() * spacing;
        }
        ThermalRelaxer {
            a: heights.to_vec(),
            b: vec![0.0; heights.len()],
            reference: reference.to_vec(),
            width,
            height,
            mask,
            iterations: thermal_iterations(spacing),
            tan: (angle * std::f64::consts::PI / 180.0).tan(),
            dist,
            changed: vec![0; heights.len()],
            active: vec![0; heights.len()],
            first: true,
        }
    }

    #[wasm_bindgen(getter)]
    pub fn iterations(&self) -> u32 {
        self.iterations
    }

    /// Current heights (a copy)
    pub fn heights(&self) -> Vec<f32> {
        self.a.clone()
    }

    /// One iteration
    pub fn step(&mut self) {
        let width = self.width;
        let s = width as isize;
        let mut offsets = [0isize; 8];
        for k in 0..8 {
            offsets[k] = NEIGHBOR_DY[k] * s + NEIGHBOR_DX[k];
        }
        let mut limit = [0.0f64; 8];
        for k in 0..8 {
            limit[k] = self.tan * self.dist[k];
        }
        self.b.copy_from_slice(&self.a);
        self.active.fill(0);
        let first = self.first;
        let (a, b, rf, ch, act) = (
            &self.a,
            &mut self.b,
            &self.reference,
            &self.changed,
            &mut self.active,
        );
        let mut excess = [0.0f64; 8];
        for y in 1..self.height - 1 {
            for x in 1..width - 1 {
                let i = y * width + x;
                if !first {
                    let (u, d) = (i - width, i + width);
                    if ch[u - 1]
                        | ch[u]
                        | ch[u + 1]
                        | ch[i - 1]
                        | ch[i]
                        | ch[i + 1]
                        | ch[d - 1]
                        | ch[d]
                        | ch[d + 1]
                        == 0
                    {
                        continue;
                    }
                }
                if is_water(&self.mask, i) {
                    continue;
                }
                let hi = a[i] as f64;
                let mut sum = 0.0;
                let mut largest = 0.0;
                for k in 0..8 {
                    let j = (i as isize + offsets[k]) as usize;
                    let mut e = 0.0;
                    if !is_water(&self.mask, j) {
                        e = hi - a[j] as f64 - fmax(limit[k], rf[i] as f64 - rf[j] as f64);
                        if e < 0.0 {
                            e = 0.0;
                        }
                    }
                    excess[k] = e;
                    sum += e;
                    if e > largest {
                        largest = e;
                    }
                }
                if largest <= 0.0 {
                    continue;
                }
                act[i] = 1;
                let mv = THERMAL_FACTOR * largest;
                b[i] = (b[i] as f64 - mv) as f32;
                for k in 0..8 {
                    if excess[k] > 0.0 {
                        let j = (i as isize + offsets[k]) as usize;
                        b[j] = (b[j] as f64 + mv * excess[k] / sum) as f32;
                    }
                }
            }
        }
        for (i, c) in self.changed.iter_mut().enumerate() {
            *c = (self.a[i].to_bits() != self.b[i].to_bits()) as u8 | self.active[i];
        }
        self.first = false;
        std::mem::swap(&mut self.a, &mut self.b);
    }
}
