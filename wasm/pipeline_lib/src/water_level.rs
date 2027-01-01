//! One shape and one surface for all fresh water: polygons, water narrower than the grid and waterway lines
//! (`app/core/water/level.ts`). Every river gets a level across itself that only falls towards the sea, or towards
//! the lowest place of water without a way there; steep streams follow the ground instead.
//!
//! Only the samples in and beside the water are kept (`Band`), so that the cost goes with the water, not with the area.
//! Nothing here depends on the settings of the water stage (depth, widths, profiles).

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use wasm_bindgen::prelude::*;

const OCEAN: u8 = 1;
const FRESH: u8 = 2;
/// Set in `Band::kind` for the samples of the fresh water once its shape is final
const RIVER: u8 = 128;
const NONE: u32 = u32::MAX;
/// No water near (m): NO_SHORE_M
const FAR: f32 = 1e6;

/// Narrowest water, half of it (samples): the grid holds no less with both banks
const MIN_HALF: f32 = 1.0;
/// The water ends this far (samples) beyond the mapped shoreline: the first dry sample is then level with it, and its edge does not follow the samples
const SHELF: f32 = 0.5;
/// Lines nearer than this (samples) to mapped water are that water, not a river of their own
const LINE_CLEAR: f32 = 0.75;
/// but only where the grid holds that water, at least so deep inside (samples) beside the line. A narrow polygon without
/// Thin water is not carved by itself: a line that stopped there would leave a bar across the river
const LINE_HELD: f32 = 0.95;
/// Up to how far (samples) inside the water its distance is measured again to the shore it has in the end, and how far
/// around the dry samples for that are looked for: enough that one lies about square to the shore
const INNER: f32 = 3.0;
const INNER_SEEN: isize = 4;
/// By how much (samples) the distance has to grow for that: less is only the raster
const INNER_GAIN: (f32, f32) = (0.5, 1.0);
/// A line that ends within so many m, or so many samples, of the sea runs on into it: the tiles simplify lines and coast apart
const OUTLET_M: f32 = 50.0;
const OUTLET_SAMPLES: f32 = 3.0;
/// But not from land higher than this above the sea (m)
const OUTLET_HEIGHT: f32 = 5.0;
/// A line that ends so near (samples) to mapped fresh water touches it, both being as wide as the grid holds: its bed goes on
/// into that water, or a bar would lie under the surface between them
const TOUCH: f32 = 2.0;
/// But not to water so much (m) higher or lower
const TOUCH_HEIGHT: f32 = 3.0;
/// Where a line meets the sea it goes on away from the shore, until it is so many samples out
const SEAWARD: f32 = 2.5;
/// Water connects as far out as this (samples)
const CONNECT: f32 = 0.25;
/// Land of up to so many samples enclosed by water is filled
const HOLE_SAMPLES: usize = 6;
/// The surface does not go on over a greater step (m) between two samples: a dam, a waterfall
const WALL_M: f32 = 12.0;
/// A line of up to so many samples between two waters more than WALL_M apart runs over a dam
const DAM_SAMPLES: usize = 60;
/// Fall (m per m) from which narrow water starts to follow the ground, and does so fully
const FOLLOW: (f32, f32) = (0.08, 0.2);
/// Half widths (samples) between which water stops being narrow
const FOLLOW_HALF: (f32, f32) = (1.7, 2.7);
const FALL_STEPS: usize = 8;
const LEVEL_ROUNDS: usize = 6;
const FOLLOW_ROUNDS: usize = 12;
const HALF_ROUNDS: usize = 4;
/// A levee: a crest from LEVEE_FROM to LEVEE_TO samples off the shoreline with lower land within LEVEE_LOOK samples behind it
/// (less where the band ends before). The water, widened to what the grid holds, cuts it; so its section is moved outward until
/// the crest stands LEVEE_AT samples from the shoreline
const LEVEE_FROM: f32 = -1.5;
const LEVEE_TO: f32 = 3.0;
const LEVEE_LOOK: f32 = 6.0;
const LEVEE_AT: f32 = 1.0;
const LEVEE_STEP: f32 = 0.5;
const LEVEE_PLACES: usize = ((LEVEE_TO + LEVEE_LOOK - LEVEE_FROM) / LEVEE_STEP) as usize + 1;
/// Places less than this (m) lower than the crest are its top
const LEVEE_TOP: f32 = 0.5;
/// Height (m) of the crest over the land behind from which it counts, and from which it is a dam or a hill instead
const LEVEE_LOW: (f32, f32) = (0.3, 1.0);
const LEVEE_HIGH: (f32, f32) = (7.0, 10.0);
/// So much of that height the land may rise again behind: more is the side of a valley
const LEVEE_RISE: (f32, f32) = (0.6, 0.9);
/// The levee is looked for from the samples up to so many off the shoreline
const LEVEE_SEED: f32 = 1.2;
/// Around the foot of a sample on the shore, those of so many samples along it are taken together
const LEVEE_ALONG: f32 = 4.0;
/// The section moves less from here on, and not at all from there (samples)
const LEVEE_END: (f32, f32) = (2.5, 5.0);
/// Land from here on (samples off the shoreline) holds the levee in place of the half width
const LEVEE_LAND: f32 = 0.03;
/// Water beside land that lies deeper (samples off the shoreline) than the shelf, and by how much a sample beside it has to lie
/// further in, round after round: the outermost first. No round numbers, on which samples often lie: rounding, which differs between
/// the chunks of a download, would decide about them
const BED_FROM: f32 = 0.547;
/// Samples less than this (samples) inside the shoreline count as land there
const SHELF_WET: f32 = 0.013;
const SHELF_STEPS: [f32; 3] = [0.503, 0.197, -0.013];
/// The middle of the water is looked for up to this far (m) from its edge: the widest slope (PROFILE_LIMITS.fresh.water)
const MIDDLE_MOST: f32 = 100.0;
/// By each m of the way that does not lead into the water, its middle counts so much less: a river does not take the width
/// of the lake it flows into
const MIDDLE_OFF: f32 = 4.0;
/// The steps from sample to sample go off the straight way by up to 22.5 degrees: its cosine, and a little less
const MIDDLE_SLANT: f32 = 0.91;
/// At most; it stops when nothing changes any more
const MIDDLE_SWEEPS: usize = 30;
/// How far (samples) into the sea the shape of a river is kept, for its mouth
const SEA_SAMPLES: f32 = 6.0;
/// The bed of a river runs on into the sea for up to this way (m), more than the widest slope of the sea
/// (PROFILE_LIMITS.ocean.water); over the last MOUTH_END it ends
const MOUTH_MOST: f32 = 600.0;
const MOUTH_END: f32 = 100.0;
/// Sea that far (m) or further beside the bed has nothing of it
const MOUTH_BESIDE: f32 = 1000.0;
/// It is marked as far beside the bed as its sides may go: MIDDLE_MOST, or so many samples (MOUTH_SIDE in water.rs)
const MOUTH_SIDE: f32 = 3.0;
/// Sea beside a river and nearer than this (samples) to it is at its mouth
const MOUTH_FROM: f32 = 0.7;
/// Rounds in which the way of the bed from sample to sample is straightened
const MOUTH_ROUNDS: usize = 12;

#[inline]
fn smoothstep(a: f32, b: f32, x: f32) -> f32 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// A height (m, in steps of 1/64) and a share (0..1, in steps of 1/2047) in one number that a f32 holds exactly; 0: a share
/// of 0. Read by water.rs and the preview's shader
fn levee_code(by: f32, share: f32) -> f32 {
    let part = (share * 2047.0).round();
    if part <= 0.0 {
        return 0.0;
    }
    ((by * 64.0).round().clamp(-4000.0, 4000.0) + 4096.0) * 2048.0 + part
}

/// Distance from (x, y) to a segment
#[inline]
fn segment_distance(x: f32, y: f32, s: &[f32; 4]) -> f32 {
    let (dx, dy) = (s[2] - s[0], s[3] - s[1]);
    let l2 = dx * dx + dy * dy;
    let t = if l2 > 0.0 {
        (((x - s[0]) * dx + (y - s[1]) * dy) / l2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    (x - s[0] - t * dx).hypot(y - s[1] - t * dy)
}

/// Samples within `reach` of a segment, with their distance (samples)
fn near_segment(
    s: &[f32; 4],
    reach: f32,
    width: usize,
    height: usize,
    mut f: impl FnMut(usize, f32),
) {
    let span = |a: f32, b: f32, n: usize| {
        let lo = (a.min(b) - reach).ceil().max(0.0);
        let hi = (a.max(b) + reach).floor().min(n as f32 - 1.0);
        (lo as usize, if hi < lo { 0 } else { hi as usize + 1 })
    };
    let (x0, x1) = span(s[0], s[2], width);
    let (y0, y1) = span(s[1], s[3], height);
    for y in y0..y1 {
        for x in x0..x1 {
            let d = segment_distance(x as f32, y as f32, s);
            if d <= reach {
                f(y * width + x, d);
            }
        }
    }
}

/// Samples in the order of their values, then of the grid
fn sorted_by(samples: impl Iterator<Item = u32>, values: &[f32]) -> Vec<u32> {
    // The bits of a float in the order of its value above the number of the sample
    let mut keys: Vec<u64> = samples
        .map(|k| {
            let bits = values[k as usize].to_bits();
            let key = if bits >> 31 == 1 {
                !bits
            } else {
                bits | 1 << 31
            };
            u64::from(key) << 32 | u64::from(k)
        })
        .collect();
    keys.sort_unstable();
    keys.into_iter().map(|key| key as u32).collect()
}

/// Entry of the flood: the lowest level first, then the nearest to the outlet, then by position
struct Entry(f32, f32, u32);
impl PartialEq for Entry {
    fn eq(&self, o: &Self) -> bool {
        self.cmp(o) == Ordering::Equal
    }
}
impl Eq for Entry {}
impl PartialOrd for Entry {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Entry {
    // Reversed: BinaryHeap gives the greatest
    fn cmp(&self, o: &Self) -> Ordering {
        o.0.total_cmp(&self.0)
            .then(o.1.total_cmp(&self.1))
            .then(o.2.cmp(&self.2))
    }
}

/// Side (samples) of the blocks in which levees are marked, so that the land away from them is passed over
const LEVEE_BLOCK: usize = 10;

/// What a sample beside the water sees straight off it
struct Levee {
    /// How much of a levee (0..1)
    share: f32,
    /// By how many samples it has to move
    by: f32,
    /// The way off the water
    off: (f32, f32),
    /// Of this sample among the others
    weight: f32,
}

/// Samples in and beside the water, in the order of the grid
#[derive(Default)]
struct Band {
    at: Vec<u32>,
    kind: Vec<u8>,
    dem: Vec<f32>,
    /// Signed distance (m) to the mapped shoreline, of fresh water or sea
    sdf: Vec<f32>,
    /// Signed distance (m) to the fresh water, negative inside
    shape: Vec<f32>,
    /// The same to the sea
    ocean: Vec<f32>,
    /// Real half width (m) of water narrower than the grid, FAR elsewhere
    half: Vec<f32>,
    /// As half, but wider water holds the distance from its edge to its middle, also beside the edge (middle_widths)
    middle: Vec<f32>,
}

/// A sample of the sea at the bed of a river that runs on in it: how far beside the bed (m), and the distance from the edge of
/// the river to its middle
struct Mouth {
    at: u32,
    beside: f32,
    middle: f32,
}

#[wasm_bindgen]
pub struct WaterLevel {
    width: usize,
    height: usize,
    spacing: f32,
    sea: f32,
    /// How far from the water (m) the fields reach
    reach: f32,
    lines: Vec<[f32; 4]>,
    /// Half of the width of the lines (m), and as the grid holds it (samples)
    line_half: f32,
    line_samples: f32,
    /// Bits of the samples within reach of a line
    beside_line: Vec<u64>,
    band: Band,
    /// Bits of the samples of the sea
    sea_bits: Vec<u64>,
    /// Distance to its shore (1/64 m), 0 on land; until finish_mouths
    sea_deep: Vec<u16>,
    /// Per sample of the grid: its place in the band
    place: Vec<u32>,
    /// The samples of the fresh water, between finish_shape and finish_level
    river: Vec<u32>,
    path: Vec<f32>,
    level: Vec<f32>,
    mouths: Vec<Mouth>,
}

#[wasm_bindgen]
impl WaterLevel {
    /// `lines`: x0, y0, x1, y1 per piece (grid coordinates); `reach`: how far from the water (m) the fields are needed
    #[wasm_bindgen(constructor)]
    pub fn new(
        width: usize,
        height: usize,
        spacing: f32,
        sea: f32,
        reach: f32,
        lines: &[f32],
        line_width: f32,
    ) -> WaterLevel {
        let reach = reach.max(4.0 * spacing) + SHELF * spacing;
        let lines: Vec<[f32; 4]> = lines.as_chunks::<4>().0.to_vec();
        let line_half = line_width / 2.0;
        let line_samples = (line_half / spacing).max(MIN_HALF);
        let mut beside_line = vec![0u64; (width * height).div_ceil(64)];
        for s in &lines {
            near_segment(s, reach / spacing + line_samples, width, height, |i, _| {
                beside_line[i / 64] |= 1 << (i % 64)
            });
        }
        WaterLevel {
            width,
            height,
            spacing,
            sea,
            reach,
            lines,
            line_half,
            line_samples,
            beside_line,
            band: Band::default(),
            sea_bits: vec![0u64; (width * height).div_ceil(64)],
            sea_deep: Vec::with_capacity(width * height),
            place: Vec::new(),
            river: Vec::new(),
            path: Vec::new(),
            level: Vec::new(),
            mouths: Vec::new(),
        }
    }

    /// The next rows of the grid, from the top. Fields as in WaterFields and ThinWaterFields
    #[allow(clippy::too_many_arguments)]
    pub fn add_rows(
        &mut self,
        mask: &[u8],
        dem: &[f32],
        sdf: &[f32],
        to_ocean: &[f32],
        to_fresh: &[f32],
        thin_dist: &[f32],
        thin_half: &[f32],
    ) {
        let min_half = MIN_HALF * self.spacing;
        let first = self.place.len();
        let b = &mut self.band;
        for k in 0..mask.len() {
            let i = first + k;
            let kind = mask[k] & (OCEAN | FRESH);
            if kind & OCEAN != 0 {
                self.sea_bits[i / 64] |= 1 << (i % 64);
            }
            self.sea_deep.push(if kind & OCEAN != 0 {
                (-sdf[k] * 64.0) as u16
            } else {
                0
            });
            // Of the two waters at a mouth, the shoreline distance belongs to the nearer one
            let mut shape = if kind == FRESH || (kind == 0 && to_fresh[k] <= to_ocean[k]) {
                sdf[k]
            } else {
                to_fresh[k]
            };
            // The real width (0: none) counts for the depth also where narrow water is not widened (no thin_dist: Thin water is off)
            let half = if thin_half[k] > 0.0 && thin_half[k] < 1e5 {
                thin_half[k]
            } else {
                FAR
            };
            // Without a width: beside the narrow water
            if thin_dist[k] < 1e5 && thin_half[k] < min_half {
                shape = shape.min(thin_dist[k] - min_half);
            }
            let line = self.beside_line[i / 64] >> (i % 64) & 1 != 0;
            // Of the sea only what lies at a mouth
            let limit = if kind & OCEAN != 0 {
                SEA_SAMPLES * self.spacing
            } else {
                self.reach
            };
            if shape > limit && !line {
                self.place.push(NONE);
                continue;
            }
            self.place.push(b.at.len() as u32);
            b.at.push(i as u32);
            b.kind.push(kind);
            b.dem.push(dem[k]);
            b.sdf.push(sdf[k]);
            b.shape.push(shape);
            b.ocean.push(
                if kind & OCEAN != 0 || (kind == 0 && to_ocean[k] < to_fresh[k]) {
                    sdf[k]
                } else {
                    to_ocean[k]
                },
            );
            b.half.push(half);
        }
    }

    /// After the last row: shape and half. All of it for a chunk of a download, which takes the level and the way to the sea
    /// from the Preview, since they depend on water far away
    pub fn finish_shape(&mut self) {
        self.river = self.make_shape();
        self.band.middle = self.middle_widths(&self.river);
        self.band.half = self.half_widths(&self.river);
    }

    /// What the sea has of the rivers that end in it. Not for a chunk of a download either
    pub fn finish_mouths(&mut self) {
        self.mouths = self.sea_beds();
        self.sea_deep = Vec::new();
    }

    /// Then the level and the way to the sea
    pub fn finish_level(&mut self) {
        let river = std::mem::take(&mut self.river);
        self.make_level(&river);
    }

    pub fn finish(&mut self) {
        self.finish_shape();
        self.finish_mouths();
        self.finish_level();
    }

    /// Samples kept (for the memory in tests)
    pub fn band_size(&self) -> usize {
        self.band.at.len()
    }

    /// Signed distance (m) to the edge of the fresh water, negative inside; NO_SHORE_M away from it
    pub fn shape(&self) -> Vec<f32> {
        self.spread(&self.band.shape, FAR)
    }

    /// Height of the surface (m), also beside the water; 1e6 away from it. Before it is pulled to the sea level at the mouths
    pub fn level(&self) -> Vec<f32> {
        self.spread(&self.level, FAR)
    }

    /// Way through the water to the sea (m), NO_SHORE_M without one. In the sea how far beside the
    /// bed of a river it is that runs on from a mouth (m, up to MOUTH_BESIDE), as -1 - that: always negative
    pub fn path(&self) -> Vec<f32> {
        let mut path = self.spread(&self.path, FAR);
        for (i, v) in path.iter_mut().enumerate() {
            if self.is_sea(i) {
                *v = -1.0 - MOUTH_BESIDE;
            }
        }
        for m in &self.mouths {
            path[m.at as usize] = -1.0 - m.beside;
        }
        path
    }

    /// Half width (m) of the water, for its look: the real one where it is narrower than the grid, else at least that of the water
    /// around the sample. Only in the water
    pub fn half(&self) -> Vec<f32> {
        self.spread(&self.band.half, FAR)
    }

    /// Distance (m) from the edge of the water to its middle, for the water stage; less than a sample is the real half width. On the land beside the water, which needs no width, the levee instead. How much (m) the
    /// ground there has to be higher for the levee to stand off the water, and the share of it, in one number (levee_code);
    /// 0 without a levee. In the water it is negative on the samples of the shelf beside the land (shelf()). odd_x, odd_y: whether
    /// the first column and row have an odd place in the whole output, which a chunk of a download is a part of
    pub fn half_for_stage(&self, odd_x: bool, odd_y: bool) -> Vec<f32> {
        let mut half = self.with_levees();
        for k in self.shelf(odd_x, odd_y) {
            half[k] = -half[k];
        }
        let mut out = self.spread(&half, FAR);
        for m in &self.mouths {
            out[m.at as usize] = m.middle;
        }
        out
    }
}

impl WaterLevel {
    fn spread(&self, v: &[f32], none: f32) -> Vec<f32> {
        self.place
            .iter()
            .map(|&p| if p == NONE { none } else { v[p as usize] })
            .collect()
    }

    #[inline]
    fn is_sea(&self, i: usize) -> bool {
        self.sea_bits[i / 64] >> (i % 64) & 1 != 0
    }

    /// The beds of the rivers in the sea: from every sample at a mouth on to the open sea
    fn sea_beds(&self) -> Vec<Mouth> {
        let sp = self.spacing;
        let mut beds: Vec<Mouth> = Vec::new();
        // Per sample of the grid: its place in beds
        let mut at = vec![NONE; self.place.len()];
        let mut passed = vec![0u64; self.sea_bits.len()];
        let reach = (MIDDLE_MOST / sp).max(MOUTH_SIDE);
        // Samples of the way taken together: where the grid is fine, it is straight over many of them
        let piece = (reach / 4.0).max(1.0) as usize;
        for (k, &d) in self.band.shape.iter().enumerate() {
            let from = self.band.at[k];
            if !self.is_ocean(k)
                || d >= MOUTH_FROM * sp
                || passed[from as usize / 64] >> (from % 64) & 1 != 0
                || !self.around(k).any(|(j, _)| self.is_river(j))
            {
                continue;
            }
            let way = self.to_open_sea(from, &passed);
            let mut points: Vec<(f32, f32)> = (way.iter())
                .map(|&i| {
                    passed[i as usize / 64] |= 1 << (i % 64);
                    (
                        (i as usize % self.width) as f32,
                        (i as usize / self.width) as f32,
                    )
                })
                .collect();
            if points.len() == 1 {
                points.push(points[0]);
            }
            for _ in 0..MOUTH_ROUNDS {
                let old = points.clone();
                for (p, o) in points[1..].iter_mut().zip(old.windows(3)) {
                    *p = (
                        (o[0].0 + 2.0 * o[1].0 + o[2].0) / 4.0,
                        (o[0].1 + 2.0 * o[1].1 + o[2].1) / 4.0,
                    );
                }
            }
            let mut gone = 0.0;
            let last = points.len() - 1;
            for a in (0..last).step_by(piece) {
                let (p, q) = (points[a], points[(a + piece).min(last)]);
                let s = [p.0, p.1, q.0, q.1];
                gone += (s[2] - s[0]).hypot(s[3] - s[1]) * sp;
                let end = MOUTH_BESIDE * smoothstep(MOUTH_MOST - MOUTH_END, MOUTH_MOST, gone);
                near_segment(&s, reach, self.width, self.height, |i, d| {
                    if !self.is_sea(i) {
                        return;
                    }
                    if at[i] == NONE {
                        at[i] = beds.len() as u32;
                        beds.push(Mouth {
                            at: i as u32,
                            beside: MOUTH_BESIDE,
                            middle: self.band.middle[k],
                        });
                    }
                    let b = &mut beds[at[i] as usize];
                    let beside = d * sp + end;
                    if beside < b.beside {
                        b.beside = beside;
                        b.middle = self.band.middle[k];
                    }
                });
            }
        }
        beds
    }

    /// The samples from one of the sea on to the open sea, by the way that stays as far from the shores as it can: straight off a
    /// coast, along the middle of a narrow sea. Until it meets a way already `passed`, or is MOUTH_MOST long
    fn to_open_sea(&self, from: u32, passed: &[u64]) -> Vec<u32> {
        let (w, h) = (self.width as isize, self.height as isize);
        let deep = |i: u32| f32::from(self.sea_deep[i as usize]);
        // Sample before it and the way (m) up to it
        let mut seen: HashMap<u32, (u32, f32)> = HashMap::from([(from, (NONE, 0.0))]);
        // The furthest from the shore first, then the shortest way
        let mut heap = BinaryHeap::from([Entry(-deep(from), 0.0, from)]);
        let mut best = from;
        while let Some(Entry(_, gone, i)) = heap.pop() {
            if deep(i) > deep(best) {
                best = i;
            }
            if gone >= MOUTH_MOST || passed[i as usize / 64] >> (i % 64) & 1 != 0 {
                best = i;
                break;
            }
            let (x, y) = (i as isize % w, i as isize / w);
            for dy in -1..=1isize {
                for dx in -1..=1isize {
                    let (nx, ny) = (x + dx, y + dy);
                    if nx < 0 || ny < 0 || nx >= w || ny >= h {
                        continue;
                    }
                    let j = (ny * w + nx) as u32;
                    if self.is_sea(j as usize) && !seen.contains_key(&j) {
                        let to = gone + ((dx * dx + dy * dy) as f32).sqrt() * self.spacing;
                        seen.insert(j, (i, to));
                        heap.push(Entry(-deep(j), to, j));
                    }
                }
            }
        }
        let mut way = vec![best];
        while let Some(&(before, _)) = seen.get(&way[way.len() - 1]) {
            if before == NONE {
                break;
            }
            way.push(before);
        }
        way.reverse();
        way
    }

    /// Samples of the water beside land that are to stay shallow. The ground goes straight from the last dry sample down to the
    /// first wet one: where that one is deep, the ground is under the surface before the shoreline, in a strip the map has as
    /// land. Only samples whose loss does not cut the deep water around them (side by side), so that a narrow river keeps its
    /// bed from end to end. Neighbors never decide at once, by even and odd columns and rows: the result does not depend on
    /// where the grid begins, and reaches 12 samples
    fn shelf(&self, odd_x: bool, odd_y: bool) -> Vec<usize> {
        let shape = &self.band.shape;
        let water = |k: usize| self.is_ocean(k) || shape[k] < -SHELF_WET * self.spacing;
        let mut deep: Vec<bool> = (0..shape.len())
            .map(|k| self.is_ocean(k) || shape[k] < -BED_FROM * self.spacing)
            .collect();
        // Around a sample, one after the other: its sides have the even places
        let ring = |k: usize| {
            [
                (0, -1),
                (1, -1),
                (1, 0),
                (1, 1),
                (0, 1),
                (-1, 1),
                (-1, 0),
                (-1, -1),
            ]
            .map(|(dx, dy)| self.beside(k, dx, dy))
        };
        let mut turns: [Vec<u32>; 4] = Default::default();
        for k in 0..shape.len() {
            if !deep[k] || self.is_ocean(k) {
                continue;
            }
            let i = self.band.at[k] as usize;
            let (x, y) = (i % self.width, i / self.width);
            if x == 0 || y == 0 || x + 1 == self.width || y + 1 == self.height {
                continue;
            }
            let around = ring(k);
            let is_bank = around.iter().any(|q| !q.is_some_and(water));
            // The tip of a river stays
            let is_tip = [0, 2, 4, 6]
                .iter()
                .filter(|&&a| around[a].is_some_and(|q| deep[q]))
                .count()
                < 2;
            if is_bank && !is_tip {
                let (right, low) = ((x % 2 == 1) != odd_x, (y % 2 == 1) != odd_y);
                turns[match (right, low) {
                    (false, false) => 0,
                    (true, true) => 1,
                    (true, false) => 2,
                    (false, true) => 3,
                }]
                .push(k as u32);
            }
        }
        let mut out = Vec::new();
        for step in SHELF_STEPS {
            for turn in &turns {
                for &k in turn {
                    let k = k as usize;
                    if !deep[k] {
                        continue;
                    }
                    let around = ring(k);
                    let on = around.map(|q| q.is_some_and(|q| deep[q]));
                    let inmost = around
                        .iter()
                        .flatten()
                        .filter(|&&q| deep[q])
                        .fold(0f32, |low, &q| low.min(shape[q]));
                    if shape[k] - inmost < step * self.spacing {
                        continue;
                    }
                    // Runs of deep samples around it that touch one of its sides: with two of them it joins waters
                    let runs = (0..8)
                        .step_by(2)
                        .filter(|&a| on[a] && !(on[a + 1] && on[(a + 2) % 8]))
                        .count();
                    if runs == 1 {
                        deep[k] = false;
                        out.push(k);
                    }
                }
            }
        }
        out
    }

    /// Place in the band of the sample dx, dy from k
    #[inline]
    fn beside(&self, k: usize, dx: isize, dy: isize) -> Option<usize> {
        let i = self.band.at[k] as usize;
        let x = (i % self.width) as isize + dx;
        let y = (i / self.width) as isize + dy;
        if x < 0 || y < 0 || x >= self.width as isize || y >= self.height as isize {
            return None;
        }
        let p = self.place[y as usize * self.width + x as usize];
        (p != NONE).then_some(p as usize)
    }

    /// The 8 samples around k that are in the band, with the way to them (m)
    #[inline]
    fn around(&self, k: usize) -> impl Iterator<Item = (usize, f32)> + '_ {
        let i = self.band.at[k] as usize;
        let x = i % self.width;
        let (left, right) = (x > 0, x + 1 < self.width);
        let (up, down) = (i >= self.width, i + self.width < self.place.len());
        let w = self.width;
        let slant = std::f32::consts::SQRT_2 * self.spacing;
        [
            (left, i.wrapping_sub(1), self.spacing),
            (right, i + 1, self.spacing),
            (up, i.wrapping_sub(w), self.spacing),
            (down, i + w, self.spacing),
            (up && left, i.wrapping_sub(w + 1), slant),
            (up && right, i.wrapping_sub(w).wrapping_add(1), slant),
            (down && left, (i + w).wrapping_sub(1), slant),
            (down && right, i + w + 1, slant),
        ]
        .into_iter()
        .filter_map(move |(inside, j, way)| {
            let p = if inside { self.place[j] } else { NONE };
            (p != NONE).then_some((p as usize, way))
        })
    }

    /// Shape (m), ground (m) and the share of the sea (0..1) between the samples; None out of the band
    #[inline]
    fn section_at(&self, x: f32, y: f32) -> Option<(f32, f32, f32)> {
        if x < 0.0 || y < 0.0 {
            return None;
        }
        let (i, j) = (x as usize, y as usize);
        if i + 1 >= self.width || j + 1 >= self.height {
            return None;
        }
        let (a, b) = (x - i as f32, y - j as f32);
        let k = j * self.width + i;
        let (mut shape, mut dem, mut sea, mut all) = (0.0, 0.0, 0.0, 0.0);
        for (at, share) in [
            (k, (1.0 - a) * (1.0 - b)),
            (k + 1, a * (1.0 - b)),
            (k + self.width, (1.0 - a) * b),
            (k + self.width + 1, a * b),
        ] {
            // On a line of samples rounding decides which cell it is
            if share < 1e-3 {
                continue;
            }
            let p = self.place[at];
            if p == NONE {
                return None;
            }
            let p = p as usize;
            all += share;
            shape += share * self.band.shape[p];
            dem += share * self.band.dem[p];
            if self.is_ocean(p) {
                sea += share;
            }
        }
        Some((shape / all, dem / all, sea / all))
    }

    /// The way straight off the water at a sample, of the length 1, and how sure it is (0..1): not where two shores meet
    #[inline]
    fn off_water(&self, k: usize) -> Option<(f32, f32, f32)> {
        let shape = |dx, dy| self.beside(k, dx, dy).map(|p| self.band.shape[p]);
        let x = shape(1, 0)? - shape(-1, 0)?;
        let y = shape(0, 1)? - shape(0, -1)?;
        let l = (x * x + y * y).sqrt();
        let sure = smoothstep(0.6, 1.0, l / self.spacing);
        (sure > 0.0).then(|| (x / l, y / l, sure))
    }

    /// The levee straight off the water from a sample beside it. Nothing here switches at a limit: the chunks of a download
    /// round differently, and their levees have to meet
    fn levee_from(&self, k: usize) -> Option<Levee> {
        let (dx, dy, sure) = self.off_water(k)?;
        let i = self.band.at[k] as usize;
        let (x, y) = ((i % self.width) as f32, (i / self.width) as f32);
        let sp = self.spacing;
        let t0 = self.band.shape[k] / sp;
        // From no further than the middle of the water
        let from = LEVEE_FROM.max(-self.band.middle[k] / sp);
        let place = |n: usize| from + n as f32 * LEVEE_STEP;
        // Ground on the way out, and whether the land still belongs to this shore (1 to 0)
        let mut seen = [(0f32, 0f32); LEVEE_PLACES];
        let mut own = 1f32;
        let mut count = 0;
        while count < LEVEE_PLACES {
            let t = place(count);
            let Some((shape, h, sea)) = self.section_at(x + (t - t0) * dx, y + (t - t0) * dy)
            else {
                break;
            };
            if t > t0 {
                own = own.min(smoothstep(0.0, 0.5, shape / sp - t + 1.0));
            }
            // Not into the sea
            own = own.min(1.0 - smoothstep(0.0, 0.5, sea));
            // Nor up to the end of the band, a corner of a cell away
            own = own.min(1.0 - smoothstep(self.reach - 2.5 * sp, self.reach - 1.5 * sp, shape));
            if own <= 0.0 {
                break;
            }
            seen[count] = (h, own);
            count += 1;
        }
        let seen = &seen[..count];
        // The crest, in the middle of all places about as high
        let front = || {
            seen.iter()
                .enumerate()
                .map(|(n, &(h, _))| (place(n), h))
                .take_while(|&(t, _)| t < LEVEE_TO + 0.5)
                // Less and less a crest up to there
                .map(|(t, h)| (t, h - 100.0 * smoothstep(LEVEE_TO, LEVEE_TO + 0.5, t)))
        };
        let crest = front().fold(f32::MIN, |top, (_, h)| top.max(h));
        let (mut at, mut all) = (0.0, 0.0);
        for (t, h) in front() {
            let w = smoothstep(crest - LEVEE_TOP, crest, h);
            at += w * t;
            all += w;
        }
        if all <= 0.0 {
            return None;
        }
        let at = at / all;
        // Land that belongs to it less and less, or lies too far behind, counts as if it were as high as the crest
        let (mut low, mut rise, mut behind) = (crest, 0f32, 0f32);
        for (n, &(h, own)) in seen.iter().enumerate() {
            let t = place(n) - at;
            let part =
                own * smoothstep(0.0, 1.0, t) * (1.0 - smoothstep(LEVEE_LOOK - 1.0, LEVEE_LOOK, t));
            behind = behind.max(part * smoothstep(1.0, 2.0, t));
            rise = rise.max((h - low) * part);
            low = low.min(crest + (h.min(crest) - crest) * part);
        }
        let high = crest - low;
        let share = sure
            * behind
            // Still rising at the last place for a crest: no crest
            * (1.0 - smoothstep(LEVEE_TO - 1.0, LEVEE_TO - LEVEE_STEP, at))
            * smoothstep(LEVEE_LOW.0, LEVEE_LOW.1, high)
            * (1.0 - smoothstep(LEVEE_HIGH.0, LEVEE_HIGH.1, high))
            * (1.0 - smoothstep(LEVEE_RISE.0, LEVEE_RISE.1, rise / high.max(0.01)));
        Some(Levee {
            share,
            by: (LEVEE_AT - at).max(0.0),
            off: (dx, dy),
            weight: sure
                * smoothstep(0.0, 0.2, t0)
                * (1.0 - smoothstep(LEVEE_SEED - 0.2, LEVEE_SEED + 0.2, t0)),
        })
    }

    fn with_levees(&self) -> Vec<f32> {
        let sp = self.spacing;
        let n = self.band.at.len();
        let land = |k: usize, to: f32| {
            let t = self.band.shape[k] / sp;
            !self.is_ocean(k) && t > 0.0 && t < to
        };
        let mut seeds: Vec<Levee> = Vec::new();
        // Blocks with a levee in them, and those around: further than any sample looks for its foot
        let across = self.width.div_ceil(LEVEE_BLOCK);
        let mut marked = vec![false; across * self.height.div_ceil(LEVEE_BLOCK)];
        let block = |k: usize| {
            let i = self.band.at[k] as usize;
            (i % self.width / LEVEE_BLOCK, i / self.width / LEVEE_BLOCK)
        };
        let seed: Vec<u32> = (0..n)
            .map(|k| {
                if !land(k, LEVEE_SEED + 0.2) {
                    return NONE;
                }
                self.levee_from(k).map_or(NONE, |l| {
                    if l.share > 0.0 {
                        let (x, y) = block(k);
                        for v in y.saturating_sub(1)..(y + 2).min(marked.len() / across) {
                            for u in x.saturating_sub(1)..(x + 2).min(across) {
                                marked[v * across + u] = true;
                            }
                        }
                    }
                    seeds.push(l);
                    seeds.len() as u32 - 1
                })
            })
            .collect();
        (0..n)
            .map(|k| {
                if self.is_ocean(k) || self.band.shape[k] <= LEVEE_LAND * sp {
                    self.band.middle[k]
                } else if land(k, LEVEE_END.1) && {
                    let (x, y) = block(k);
                    marked[y * across + x]
                } {
                    self.levee_at(k, &seed, &seeds)
                } else {
                    0.0
                }
            })
            .collect()
    }

    /// levee_code of a sample: the mean of the levees around its foot on the shore, so that the crest runs evenly along the river
    fn levee_at(&self, k: usize, seed: &[u32], seeds: &[Levee]) -> f32 {
        let Some((dx, dy, sure)) = self.off_water(k) else {
            return 0.0;
        };
        let i = self.band.at[k] as usize;
        let (x, y) = ((i % self.width) as f32, (i / self.width) as f32);
        let t = self.band.shape[k] / self.spacing;
        // To the middle of the samples the levees were looked for from
        let way = LEVEE_SEED / 2.0 - t;
        let (u, v) = (way * dx, way * dy);
        let (cx, cy) = ((u + 0.5).floor() as isize, (v + 0.5).floor() as isize);
        // Wide enough whichever way the foot is rounded
        let wide = LEVEE_ALONG.ceil() as isize;
        let (mut all, mut share, mut by) = (0.0, 0.0, 0.0);
        for oy in cy - wide..=cy + wide {
            for ox in cx - wide..=cx + wide {
                let (a, b) = (ox as f32 - u, oy as f32 - v);
                let near = 1.0 - (a * a + b * b).sqrt() / LEVEE_ALONG;
                if near <= 0.0 {
                    continue;
                }
                let Some(p) = self.beside(k, ox, oy).filter(|&p| seed[p] != NONE) else {
                    continue;
                };
                let l = &seeds[seed[p] as usize];
                // Not of the other shore
                let w = near * l.weight * (l.off.0 * dx + l.off.1 * dy).max(0.0);
                all += w;
                share += w * l.share;
                by += w * l.share * l.by;
            }
        }
        if share <= 1e-3 * all {
            return 0.0;
        }
        let back = by / share * (1.0 - smoothstep(LEVEE_END.0, LEVEE_END.1, t));
        let Some((_, ground, _)) = self.section_at(x - back * dx, y - back * dy) else {
            return 0.0;
        };
        // Ground that differs by more than the height of a levee is a mountain side
        let by = ground - self.band.dem[k];
        levee_code(
            by,
            sure * smoothstep(0.0, 0.6, t)
                * smoothstep(0.0, 0.6, share / all)
                * (1.0 - smoothstep(LEVEE_HIGH.0, LEVEE_HIGH.1, by.abs())),
        )
    }

    #[inline]
    fn is_ocean(&self, k: usize) -> bool {
        self.band.kind[k] & OCEAN != 0
    }

    /// Fresh water the surface runs through (from make_level on)
    #[inline]
    fn is_river(&self, k: usize) -> bool {
        self.band.kind[k] & RIVER != 0
    }

    /// The one shape; the samples of the fresh water
    fn make_shape(&mut self) -> Vec<u32> {
        self.beside_line = Vec::new();
        self.add_lines();
        self.fill_holes();
        self.smooth_shore();
        self.join_sea();
        self.deepen_joined();
        self.widen_corners();
        let limit = CONNECT * self.spacing;
        let mut river = Vec::new();
        for k in 0..self.band.at.len() {
            if !self.is_ocean(k) && self.band.shape[k] < limit {
                self.band.kind[k] |= RIVER;
                river.push(k as u32);
            }
        }
        river
    }

    /// Waterway lines as rivers of the smallest width, where no mapped water is the river already
    fn add_lines(&mut self) {
        let sp = self.spacing;
        let mapped = self.band.shape.clone();
        let reach = self.reach / sp + self.line_samples;
        let mut lines = std::mem::take(&mut self.lines);
        let ends = Self::free_ends(&lines);
        lines.extend(self.outlets(&ends));
        for &[_, _, x, y] in &ends {
            self.run_in(&mapped, (x, y), reach);
        }
        for s in &lines {
            let (dx, dy) = (s[2] - s[0], s[3] - s[1]);
            let steps = (dx.hypot(dy) / 0.25).ceil().max(1.0) as usize;
            let point = |k: usize| {
                let t = k as f32 / steps as f32;
                (s[0] + dx * t, s[1] + dy * t)
            };
            // Pieces of the line away from mapped water, not longer than their reach (their box stays small)
            let longest = (4.0 * reach) as usize;
            let mut from: Option<usize> = None;
            let mut was_open = false;
            for k in 0..=steps + 1 {
                let open = k <= steps && {
                    let (x, y) = point(k);
                    self.value_at(&self.band.sdf, x, y) >= LINE_CLEAR * sp
                        || !self.is_held(&mapped, x, y)
                };
                if let Some(f) = from {
                    if !open || k - f >= longest {
                        let (a, b) = (point(f), point(if open { k } else { k - 1 }));
                        self.add_line([a.0, a.1, b.0, b.1], reach);
                        from = None;
                    }
                }
                if open && from.is_none() {
                    from = Some(k);
                }
                // The point where the line meets the sea, seen from either side
                if k > 0 && k <= steps && open != was_open {
                    let p = point(if open { k } else { k - 1 });
                    self.run_out(p, reach);
                }
                was_open = open;
            }
        }
        self.open_dams(&mapped);
    }

    /// Whether the water at a point is more than a polygon too narrow for the grid. The sea always is
    fn is_held(&self, mapped: &[f32], x: f32, y: f32) -> bool {
        let (i, j) = (x.round() as isize, y.round() as isize);
        for ny in j - 1..=j + 1 {
            for nx in i - 1..=i + 1 {
                if nx < 0 || ny < 0 || nx >= self.width as isize || ny >= self.height as isize {
                    return true;
                }
                let p = self.place[ny as usize * self.width + nx as usize];
                if p != NONE
                    && (self.is_ocean(p as usize)
                        || mapped[p as usize] <= -LINE_HELD * self.spacing)
                {
                    return true;
                }
            }
        }
        false
    }

    /// The way (samples) that leads towards the sea at a point; its length is not 1
    fn seaward(&self, x: f32, y: f32) -> (f32, f32) {
        let to_sea = |x: f32, y: f32| self.value_at(&self.band.ocean, x, y);
        (
            to_sea(x - 0.5, y) - to_sea(x + 0.5, y),
            to_sea(x, y - 0.5) - to_sea(x, y + 0.5),
        )
    }

    /// The river goes on from its last point on land into deep water, square to the shore. Without it a line along the
    /// shore, or one that only touches it, ends at a bar of sand
    fn run_out(&mut self, (mut x, mut y): (f32, f32), reach: f32) {
        let sp = self.spacing;
        if self.value_at(&self.band.ocean, x, y) > (LINE_CLEAR + 0.5) * sp {
            return; // mapped fresh water, not the sea
        }
        for _ in 0..12 {
            let (gx, gy) = self.seaward(x, y);
            let g = gx.hypot(gy);
            // Not on where the fields end, or in the middle of a narrow sea
            if !(g > 0.0 && g < 10.0 * sp) {
                break;
            }
            let (ex, ey) = (x + 0.5 * gx / g, y + 0.5 * gy / g);
            self.add_line([x, y, ex, ey], reach);
            (x, y) = (ex, ey);
            if self.value_at(&self.band.ocean, x, y) <= -SEAWARD * sp {
                break;
            }
        }
    }

    /// The same into mapped fresh water that a line ends just before (TOUCH)
    fn run_in(&mut self, mapped: &[f32], (mut x, mut y): (f32, f32), reach: f32) {
        let sp = self.spacing;
        let ground = self.value_at(&self.band.dem, x, y);
        let mut to = self.value_at(mapped, x, y);
        if to <= 0.0 || to > TOUCH * sp {
            return;
        }
        let mut way = Vec::new();
        for _ in 0..8 {
            let gx = self.value_at(mapped, x - 0.5, y) - self.value_at(mapped, x + 0.5, y);
            let gy = self.value_at(mapped, x, y - 0.5) - self.value_at(mapped, x, y + 0.5);
            let g = gx.hypot(gy);
            if !(g > 0.0 && g < 10.0 * sp) {
                break;
            }
            let (ex, ey) = (x + 0.5 * gx / g, y + 0.5 * gy / g);
            let next = self.value_at(mapped, ex, ey);
            // The middle of a narrow piece of water
            if next >= to {
                break;
            }
            way.push([x, y, ex, ey]);
            (x, y, to) = (ex, ey, next);
            if to <= -sp {
                break;
            }
        }
        if to < 0.0 && (self.value_at(&self.band.dem, x, y) - ground).abs() <= TOUCH_HEIGHT {
            for s in way {
                self.add_line(s, reach);
            }
        }
    }

    /// Ends of lines where no other one goes on, each as the piece that leads to it
    fn free_ends(lines: &[[f32; 4]]) -> Vec<[f32; 4]> {
        let key = |x: f32, y: f32| ((x * 64.0).round() as i32, (y * 64.0).round() as i32);
        let mut ends: HashMap<(i32, i32), u32> = HashMap::new();
        for s in lines {
            *ends.entry(key(s[0], s[1])).or_default() += 1;
            *ends.entry(key(s[2], s[3])).or_default() += 1;
        }
        lines
            .iter()
            .flat_map(|s| [*s, [s[2], s[3], s[0], s[1]]])
            .filter(|s| ends[&key(s[2], s[3])] == 1)
            .collect()
    }

    /// The missing last pieces of lines that end just before the sea
    fn outlets(&self, ends: &[[f32; 4]]) -> Vec<[f32; 4]> {
        let sp = self.spacing;
        let limit = OUTLET_M.max(OUTLET_SAMPLES * sp);
        let mut found = Vec::new();
        for &[fx, fy, x, y] in ends {
            let to_sea = |x: f32, y: f32| self.value_at(&self.band.ocean, x, y);
            let d = to_sea(x, y);
            if d <= 0.0
                || d > limit
                || self.value_at(&self.band.dem, x, y) > self.sea + OUTLET_HEIGHT
            {
                continue;
            }
            // Straight to the shore, if that is about where the line was going
            let (gx, gy) = self.seaward(x, y);
            let (dx, dy) = (x - fx, y - fy);
            let (g, l) = (gx.hypot(gy), dx.hypot(dy));
            if g == 0.0 || l == 0.0 || gx * dx + gy * dy < 0.5 * g * l {
                continue;
            }
            let (ex, ey) = (x + gx / g * d / sp, y + gy / g * d / sp);
            if to_sea(ex, ey) < 0.5 * sp {
                found.push([x, y, ex, ey]);
            }
        }
        found
    }

    /// A field of the band at a point, FAR away from the water
    fn value_at(&self, field: &[f32], x: f32, y: f32) -> f32 {
        let (w, h) = (self.width as f32, self.height as f32);
        if x < 0.0 || y < 0.0 || x > w - 1.0 || y > h - 1.0 {
            return FAR;
        }
        let (i, j) = (x.floor().min(w - 2.0), y.floor().min(h - 2.0));
        let (u, v) = (x - i, y - j);
        let at = |dx: usize, dy: usize| {
            let p = self.place[(j as usize + dy) * self.width + i as usize + dx];
            if p == NONE {
                FAR
            } else {
                field[p as usize]
            }
        };
        (at(0, 0) * (1.0 - u) + at(1, 0) * u) * (1.0 - v)
            + (at(0, 1) * (1.0 - u) + at(1, 1) * u) * v
    }

    fn add_line(&mut self, s: [f32; 4], reach: f32) {
        let (sp, line_half, samples) = (self.spacing, self.line_half, self.line_samples);
        let (place, band) = (&self.place, &mut self.band);
        near_segment(&s, reach, self.width, self.height, |i, d| {
            let p = place[i];
            if p == NONE {
                return;
            }
            let k = p as usize;
            let d = (d - samples) * sp;
            if d < band.shape[k] {
                band.shape[k] = d;
                // Every sample that may count as its water (CONNECT + SHELF): one left out would count as wide, and a line
                // across the grid would be deeper than one along it
                if d < sp && line_half < MIN_HALF * sp {
                    // The width of a mapped river is known better
                    if band.half[k] >= FAR {
                        band.half[k] = line_half;
                    }
                }
            }
        });
    }

    /// Take lines away again that run over a dam
    fn open_dams(&mut self, mapped: &[f32]) {
        let limit = CONNECT * self.spacing;
        let n = self.band.at.len();
        let mut seen = vec![false; n];
        let mut part: Vec<usize> = Vec::new();
        for start in 0..n {
            let is_line = |k: usize| self.band.shape[k] < limit && mapped[k] >= limit;
            if seen[start] || !is_line(start) {
                continue;
            }
            seen[start] = true;
            part.clear();
            part.push(start);
            let (mut low, mut high) = (f32::INFINITY, f32::NEG_INFINITY);
            // A line that leaves the grid may be longer than what is seen of it
            let mut leaves = false;
            let mut k = 0;
            while k < part.len() {
                let at = self.band.at[part[k]] as usize;
                let (x, y) = (at % self.width, at / self.width);
                leaves |= x == 0 || y == 0 || x + 1 == self.width || y + 1 == self.height;
                for (j, _) in self.around(part[k]) {
                    if is_line(j) {
                        if !seen[j] {
                            seen[j] = true;
                            part.push(j);
                        }
                    } else if mapped[j] < 0.0 {
                        low = low.min(self.band.dem[j]);
                        high = high.max(self.band.dem[j]);
                    }
                }
                k += 1;
            }
            if leaves || part.len() > DAM_SAMPLES || high - low <= WALL_M {
                continue;
            }
            for &k in &part {
                for dy in -2..=2 {
                    for dx in -2..=2 {
                        if let Some(j) = self.beside(k, dx, dy) {
                            self.band.shape[j] = mapped[j];
                        }
                    }
                }
            }
        }
    }

    /// Land of a few samples enclosed by water is not a shape the grid can hold. Where it lies far from every shoreline it is
    /// no land at all, but a slit between two mapped polygons that a sample fell into
    fn fill_holes(&mut self) {
        let n = self.band.at.len();
        let mut seen = vec![false; n];
        let mut part: Vec<usize> = Vec::new();
        for start in 0..n {
            if seen[start] || self.band.shape[start] < 0.0 || self.is_ocean(start) {
                continue;
            }
            seen[start] = true;
            part.clear();
            part.push(start);
            let mut open = false;
            let mut k = 0;
            while k < part.len() {
                for (dx, dy) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
                    match self.beside(part[k], dx, dy) {
                        Some(j) if self.is_ocean(j) => open = true,
                        Some(j) if self.band.shape[j] >= 0.0 && !seen[j] => {
                            seen[j] = true;
                            part.push(j);
                        }
                        Some(_) => {}
                        None => open = true,
                    }
                }
                k += 1;
            }
            if !open && part.len() <= HOLE_SAMPLES {
                for &k in &part {
                    let d = self.band.shape[k];
                    self.band.shape[k] = if d > 2.0 * self.spacing {
                        -d
                    } else {
                        -0.5 * self.spacing
                    };
                }
            }
        }
    }

    /// Wider water without the steps of the samples in its shoreline; narrow water would lose its width
    fn smooth_shore(&mut self) {
        let sp = self.spacing;
        let old = self.band.shape.clone();
        for k in 0..old.len() {
            if old[k].abs() > 2.0 * sp {
                continue;
            }
            let (mut sum, mut low, mut whole) = (0.0, 0f32, true);
            for dy in -2isize..=2 {
                for dx in -2isize..=2 {
                    let Some(j) = self.beside(k, dx, dy) else {
                        whole = whole && (dx.abs() > 1 || dy.abs() > 1);
                        continue;
                    };
                    low = low.min(old[j]);
                    if dx.abs() <= 1 && dy.abs() <= 1 {
                        sum += old[j] * ((2 - dx.abs()) * (2 - dy.abs())) as f32;
                    }
                }
            }
            if whole {
                self.band.shape[k] += (sum / 16.0 - old[k]) * smoothstep(1.2 * sp, 1.8 * sp, -low);
            }
        }
    }

    /// The edge a little farther out (SHELF), and grown together with the sea where they meet
    fn join_sea(&mut self) {
        let k = 2.0 * self.spacing;
        for i in 0..self.band.shape.len() {
            let v = self.band.shape[i] - SHELF * self.spacing;
            self.band.shape[i] = v;
            let o = self.band.ocean[i];
            let m = (k - (v - o).abs()).max(0.0) / k;
            if m > 0.0 && !self.is_ocean(i) {
                self.band.shape[i] = v.min(v.min(o) - m * m * k / 4.0);
            }
        }
    }

    /// Two waters side by side, such as the lines of the two sides of a canal, are one: between them the distance to
    /// the nearer one leaves a ridge up to the surface. Inside, the distance to the shore of both together counts
    fn deepen_joined(&mut self) {
        let sp = self.spacing;
        let old = self.band.shape.clone();
        for k in 0..old.len() {
            if old[k] >= 0.0 || old[k] <= -INNER * sp || self.is_ocean(k) {
                continue;
            }
            let mut inner = INNER * sp;
            for dy in -INNER_SEEN..=INNER_SEEN {
                for dx in -INNER_SEEN..=INNER_SEEN {
                    if let Some(j) = self.beside(k, dx, dy) {
                        if old[j] >= 0.0 && !self.is_ocean(j) {
                            let way = ((dx * dx + dy * dy) as f32).sqrt() * sp;
                            inner = inner.min((way - old[j]).max(0.0));
                        }
                    }
                }
            }
            let gain = inner + old[k];
            if gain > 0.0 {
                self.band.shape[k] -= gain * smoothstep(INNER_GAIN.0 * sp, INNER_GAIN.1 * sp, gain);
            }
        }
    }

    /// Water that goes on only over the corner of a cell is a bar or an opening, as the game cuts the cell into triangles:
    /// of the two samples beside the corner, the one nearer to the water becomes water too
    fn widen_corners(&mut self) {
        let bed = -SHELF * self.spacing;
        // A sample made water may meet other water at its own corner
        for _ in 0..2 {
            let old = self.band.shape.clone();
            for k in 0..old.len() {
                if old[k] >= bed || self.is_ocean(k) {
                    continue;
                }
                // Each corner once, from its upper sample
                for dx in [-1, 1] {
                    let (Some(j), Some(a), Some(b)) = (
                        self.beside(k, dx, 1),
                        self.beside(k, dx, 0),
                        self.beside(k, 0, 1),
                    ) else {
                        continue;
                    };
                    if old[j] >= bed
                        || old[a] < bed
                        || old[b] < bed
                        || [j, a, b].iter().any(|&c| self.is_ocean(c))
                        || (self.band.dem[k] - self.band.dem[j]).abs() > TOUCH_HEIGHT
                    {
                        continue;
                    }
                    // On a tie the lower ground
                    let c = match old[a].total_cmp(&old[b]) {
                        Ordering::Less => a,
                        Ordering::Greater => b,
                        Ordering::Equal if self.band.dem[a] <= self.band.dem[b] => a,
                        Ordering::Equal => b,
                    };
                    self.band.shape[c] = self.band.shape[c].min(old[k].max(old[j]));
                    if self.band.half[c] >= FAR {
                        self.band.half[c] = self.band.half[k].min(self.band.half[j]);
                    }
                }
            }
        }
    }

    /// Whether the surface goes on from a to b, by the lowest ground across the water there
    #[inline]
    fn linked(across: &[f32], a: usize, b: usize) -> bool {
        (across[a] - across[b]).abs() <= WALL_M
    }

    /// Average with the river samples around, `own` times itself
    fn smooth_along(
        &self,
        v: &mut Vec<f32>,
        river: &[u32],
        across: &[f32],
        rounds: usize,
        own: f32,
    ) {
        let mut next = v.clone();
        for _ in 0..rounds {
            for &k in river {
                let k = k as usize;
                let (mut sum, mut count) = (own * v[k], own);
                for (j, _) in self.around(k) {
                    if (self.is_river(j) || self.is_ocean(j)) && Self::linked(across, k, j) {
                        sum += v[j];
                        count += 1.0;
                    }
                }
                next[k] = sum / count;
            }
            std::mem::swap(v, &mut next);
        }
    }

    fn make_level(&mut self, river: &[u32]) {
        let n = self.band.at.len();
        let sp = self.spacing;
        let across = self.level_across(river);

        // Flood from the sea, then from the lowest place of what is left: the way every sample drains
        let mut filled = vec![f32::NAN; n];
        let mut path = vec![FAR; n];
        let mut parent = vec![NONE; n];
        let mut done = vec![false; n];
        let mut order: Vec<u32> = Vec::with_capacity(n);
        let mut heap = BinaryHeap::new();
        for k in 0..n {
            if self.is_ocean(k) {
                filled[k] = self.sea;
                path[k] = 0.0;
                heap.push(Entry(self.sea, 0.0, k as u32));
            }
        }
        let mut starts = sorted_by(river.iter().copied(), &across).into_iter();
        loop {
            while let Some(Entry(v, d, k)) = heap.pop() {
                if std::mem::replace(&mut done[k as usize], true) {
                    continue;
                }
                order.push(k);
                let k = k as usize;
                for (j, way) in self.around(k) {
                    if !self.is_river(j) || done[j] || !Self::linked(&across, k, j) {
                        continue;
                    }
                    // Without a way to the sea still by the distance, from FAR on in steps f32 can hold
                    let key = if d >= FAR { d + way.max(1.0) } else { d + way };
                    let to = v.max(across[j]);
                    // At the same level the shorter way wins
                    if !filled[j].is_nan() && (to > filled[j] || key >= path[j]) {
                        continue;
                    }
                    filled[j] = to;
                    path[j] = key;
                    parent[j] = k as u32;
                    heap.push(Entry(filled[j], key, j as u32));
                }
            }
            let Some(k) = starts.find(|&k| filled[k as usize].is_nan()) else {
                break;
            };
            filled[k as usize] = across[k as usize];
            heap.push(Entry(across[k as usize], FAR, k));
        }
        drop(done);
        for d in &mut path {
            *d = d.min(FAR);
        }

        // Between filling the hollows and cutting the humps
        let mut cut = across.clone();
        for &k in order.iter().rev() {
            let (k, q) = (k as usize, parent[k as usize]);
            if q != NONE && !self.is_ocean(q as usize) {
                cut[q as usize] = cut[q as usize].min(cut[k]);
            }
        }
        let mut level: Vec<f32> = (0..n)
            .map(|k| {
                if self.is_ocean(k) {
                    self.sea
                } else {
                    0.5 * (filled[k] + cut[k])
                }
            })
            .collect();
        drop((filled, cut));
        self.smooth_along(&mut level, river, &across, LEVEL_ROUNDS, 2.0);

        // Steep narrow water follows the ground
        let mut follow = vec![0f32; n];
        for &k in river {
            let k = k as usize;
            let (mut c, mut way) = (k, 0.0);
            for _ in 0..FALL_STEPS {
                let q = parent[c];
                if q == NONE {
                    break;
                }
                let q = q as usize;
                let apart = self.band.at[q].abs_diff(self.band.at[c]) as usize;
                way += if apart == 1 || apart == self.width {
                    sp
                } else {
                    sp * std::f32::consts::SQRT_2
                };
                c = q;
            }
            if way == 0.0 {
                continue;
            }
            let steep = smoothstep(FOLLOW.0, FOLLOW.1, (level[k] - level[c]) / way);
            if steep > 0.0 {
                let mut deepest = 0f32;
                for dy in -2..=2 {
                    for dx in -2..=2 {
                        if let Some(j) = self.beside(k, dx, dy) {
                            deepest = deepest.min(self.band.shape[j]);
                        }
                    }
                }
                follow[k] =
                    steep * (1.0 - smoothstep(FOLLOW_HALF.0 * sp, FOLLOW_HALF.1 * sp, -deepest));
            }
        }
        self.smooth_along(&mut follow, river, &across, FOLLOW_ROUNDS, 1.0);

        // On beyond the water, from its edge outward
        let mut known: Vec<bool> = (0..n)
            .map(|k| self.is_river(k) || self.is_ocean(k))
            .collect();
        self.outward(
            |k| self.is_river(k) || self.is_ocean(k),
            |k| {
                let mut sum = [0f32; 3];
                let mut count = 0.0;
                for (j, _) in self.around(k) {
                    if known[j] {
                        for (s, v) in sum.iter_mut().zip([level[j], path[j], follow[j]]) {
                            *s += v;
                        }
                        count += 1.0;
                    }
                }
                if count > 0.0 {
                    [level[k], path[k], follow[k]] = sum.map(|s| s / count);
                    known[k] = true;
                } else {
                    level[k] = self.sea;
                }
            },
        );
        for k in 0..n {
            if follow[k] > 0.0 && !self.is_ocean(k) {
                level[k] += (self.band.dem[k] - level[k]) * follow[k];
            }
        }
        // Water never climbs: every sample at most as high as the water that comes to it
        for &k in order.iter().rev() {
            let (k, q) = (k as usize, parent[k as usize]);
            if q != NONE && !self.is_ocean(q as usize) && !self.is_ocean(k) {
                level[q as usize] = level[q as usize].min(level[k]);
            }
        }
        self.level = level;
        self.path = path;
    }

    /// visit(sample) for every sample not `known`, each after all its neighbors nearer to the water (`shape`, then the order
    /// of the grid). As in the order of the distance over the whole grid, but one place after the other: the memory is
    /// read far faster
    fn outward(&self, known: impl Fn(usize) -> bool, mut visit: impl FnMut(usize)) {
        let n = self.band.at.len();
        let shape = &self.band.shape;
        let mut done: Vec<bool> = (0..n).map(known).collect();
        let mut stack: Vec<usize> = Vec::new();
        for start in 0..n {
            if done[start] {
                continue;
            }
            stack.push(start);
            while let Some(&k) = stack.last() {
                if done[k] {
                    stack.pop();
                    continue;
                }
                let before = stack.len();
                for (j, _) in self.around(k) {
                    if !done[j] && shape[j].total_cmp(&shape[k]).then(j.cmp(&k)) == Ordering::Less {
                        stack.push(j);
                    }
                }
                if stack.len() == before {
                    done[k] = true;
                    stack.pop();
                    visit(k);
                }
            }
        }
    }

    /// Lowest ground beside the middle of the water, for every sample across it
    fn level_across(&self, river: &[u32]) -> Vec<f32> {
        let n = self.band.at.len();
        // Up the distance to the bank, to the middle
        let mut middle: Vec<u32> = (0..n as u32).collect();
        for &k in river {
            let k = k as usize;
            let mut best = 0.5;
            for (j, way) in self.around(k) {
                let rise = (self.band.shape[k] - self.band.shape[j]) / way;
                if self.is_river(j) && rise > best {
                    best = rise;
                    middle[k] = j as u32;
                }
            }
        }
        // The distance only grows on the way, so it ends; the ways found are shortened as they are walked
        for &k in river {
            let k = k as usize;
            let mut c = k;
            while middle[c] as usize != c {
                c = middle[c] as usize;
            }
            let end = c as u32;
            c = k;
            while middle[c] != end {
                let next = middle[c] as usize;
                middle[c] = end;
                c = next;
            }
        }
        (0..n)
            .map(|k| {
                if self.is_ocean(k) {
                    return self.sea;
                }
                if !self.is_river(k) {
                    return self.band.dem[k];
                }
                let m = middle[k] as usize;
                self.around(m)
                    .filter(|&(j, _)| self.is_river(j))
                    .fold(self.band.dem[m], |low, (j, _)| low.min(self.band.dem[j]))
            })
            .collect()
    }

    /// Half width (m) of the water at its samples: known for what is narrower than the grid, else by the deepest sample around
    fn half_widths(&self, river: &[u32]) -> Vec<f32> {
        self.evened(river, |k| {
            let deepest = self.around(k).fold(self.band.shape[k], |low, (j, _)| {
                low.min(self.band.shape[j])
            });
            -deepest - SHELF * self.spacing
        })
    }

    /// The same with the middle of the water for what is wider: how far from its edge the water gets on the way straight into
    /// it from a sample. Handed on from sample to sample through the water only, never over the land to another river.
    /// Everything in it changes gradually with the distances, which differ by rounding between the chunks of a download
    fn middle_widths(&self, river: &[u32]) -> Vec<f32> {
        let deep: Vec<f32> = (self.band.shape.iter())
            .map(|d| (-d - SHELF * self.spacing).clamp(0.0, MIDDLE_MOST))
            .collect();
        let mut best = deep.clone();
        for sweep in 0..MIDDLE_SWEEPS {
            let mut changed = false;
            let mut visit = |k: usize| {
                if deep[k] >= MIDDLE_MOST {
                    return;
                }
                let mut most = best[k];
                for (j, way) in self.around(k) {
                    if best[j] > most && self.is_river(j) {
                        let off = (MIDDLE_SLANT * way - (deep[j] - deep[k])).max(0.0);
                        most = most.max(best[j] - MIDDLE_OFF * off);
                    }
                }
                changed |= most > best[k] + 1e-4 * self.spacing;
                best[k] = most;
            };
            if sweep % 2 == 0 {
                river.iter().for_each(|&k| visit(k as usize));
            } else {
                river.iter().rev().for_each(|&k| visit(k as usize));
            }
            if !changed && sweep > 0 {
                break;
            }
        }
        self.beyond(self.evened(river, |k| best[k]))
    }

    /// The real half width where it is narrower than the grid, else `wide`; evened out along the water
    fn evened(&self, river: &[u32], wide: impl Fn(usize) -> f32) -> Vec<f32> {
        let least = MIN_HALF * self.spacing;
        let mut half: Vec<f32> = (0..self.band.at.len())
            .map(|k| {
                if !self.is_river(k) {
                    return least;
                }
                // The mapped distance tells water that is wider after all, beside a narrow piece
                let real = self.band.half[k].max(-self.band.sdf[k]);
                if real < least {
                    real
                } else {
                    wide(k).max(least)
                }
            })
            .collect();
        let mut next = half.clone();
        for _ in 0..HALF_ROUNDS {
            for &k in river {
                let k = k as usize;
                let (mut sum, mut count) = (half[k], 1.0);
                for (j, _) in self.around(k) {
                    if self.is_river(j) {
                        sum += half[j];
                        count += 1.0;
                    }
                }
                next[k] = sum / count;
            }
            std::mem::swap(&mut half, &mut next);
        }
        half
    }

    /// Half widths on beyond the water, from its edge outward, also into the sea: there the channel of a line has its own
    fn beyond(&self, mut half: Vec<f32>) -> Vec<f32> {
        let least = MIN_HALF * self.spacing;
        let mut known: Vec<bool> = (0..half.len()).map(|k| self.is_river(k)).collect();
        self.outward(
            |k| self.is_river(k),
            |k| {
                let (mut sum, mut count) = (0.0, 0.0);
                if self.is_ocean(k) && self.band.half[k] < least {
                    (sum, count) = (self.band.half[k], 1.0);
                } else {
                    for (j, _) in self.around(k) {
                        if known[j] {
                            sum += half[j];
                            count += 1.0;
                        }
                    }
                }
                if count > 0.0 {
                    half[k] = sum / count;
                    known[k] = true;
                }
            },
        );
        half
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 60;
    const H: usize = 40;

    /// A line along the middle row over the given ground (spacing 10 m, no mapped water; `sea`: columns of sea at the left)
    fn line(dem: impl Fn(usize, usize) -> f32, sea: usize) -> (WaterLevel, Vec<f32>, Vec<f32>) {
        line_from(sea as f32, dem, sea)
    }

    /// The same with the line from column `from` on
    fn line_from(
        from: f32,
        dem: impl Fn(usize, usize) -> f32,
        sea: usize,
    ) -> (WaterLevel, Vec<f32>, Vec<f32>) {
        let y = H as f32 / 2.0;
        let mut l = WaterLevel::new(W, H, 10.0, 0.0, 100.0, &[from, y, 55.0, y], 10.0);
        let (mut mask, mut ground, mut sdf) =
            (vec![0u8; W * H], vec![0f32; W * H], vec![FAR; W * H]);
        let mut to_ocean = vec![FAR; W * H];
        for y in 0..H {
            for x in 0..W {
                let i = y * W + x;
                ground[i] = dem(x, y);
                if sea > 0 {
                    sdf[i] = (x as f32 - sea as f32 + 0.5) * 10.0;
                    to_ocean[i] = sdf[i].max(0.0);
                }
                if x < sea {
                    mask[i] = OCEAN;
                }
            }
        }
        let far = vec![FAR; W * H];
        // In two parts, as the caller does
        let cut = 17 * W;
        for r in [0..cut, cut..W * H] {
            l.add_rows(
                &mask[r.clone()],
                &ground[r.clone()],
                &sdf[r.clone()],
                &to_ocean[r.clone()],
                &far[r.clone()],
                &far[r.clone()],
                &far[r.clone()],
            );
        }
        l.finish();
        let (shape, level) = (l.shape(), l.level());
        (l, shape, level)
    }

    fn row(v: &[f32], x: usize) -> f32 {
        v[H / 2 * W + x]
    }

    #[test]
    fn level_across_a_slope() {
        // The ground rises across the river (y) and gently along it (x)
        let (_, shape, level) = line(|x, y| 5.0 + 0.1 * x as f32 + 2.0 * y as f32, 0);
        for x in 10..50 {
            assert!(row(&shape, x) < 0.0);
            let side = |d: usize| level[(H / 2 + d - 1) * W + x];
            assert!((side(0) - side(2)).abs() < 0.3, "{} {}", side(0), side(2));
        }
    }

    #[test]
    fn never_climbs_and_reaches_the_sea() {
        // A hump of 5 m in the way
        let (l, _, level) = line(
            |x, _| 0.3 * x as f32 + if (28..32).contains(&x) { 5.0 } else { 0.0 },
            8,
        );
        for x in 12..50 {
            assert!(row(&level, x) <= row(&level, x + 1) + 1e-3, "at {x}");
        }
        let path = l.path();
        // The sea holds the way to the bed that runs on in it: -1 in it
        assert!(row(&path, 7) == -1.0, "{}", row(&path, 7));
        assert!((row(&path, 20) - 130.0).abs() < 0.1, "{}", row(&path, 20));
        assert!(row(&path, 0) > -10.0, "{}", row(&path, 0));
        // and the middle of the river
        let middle = l.half_for_stage(false, false);
        assert!((row(&middle, 0) - row(&middle, 20)).abs() < 1.0);
    }

    #[test]
    fn a_line_just_before_the_sea_reaches_it() {
        // The shore lies at x = 7.5
        let ground = |x: usize, _: usize| 0.1 * x as f32;
        let wet = |from: f32| {
            let (_, shape, _) = line_from(from, ground, 8);
            (8..14).all(|x| row(&shape, x) < 0.0)
        };
        assert!(wet(11.0));
        assert!(!wet(14.0));
    }

    #[test]
    fn a_line_runs_out_into_the_sea() {
        let (_, shape, _) = line_from(8.0, |x, _| 0.1 * x as f32, 8);
        // Two samples out from the shore at 7.5, and no further than needed
        assert!(row(&shape, 6) < 0.0 && row(&shape, 5) < 0.0);
        assert!(row(&shape, 2) > 0.0);
    }

    #[test]
    fn the_sea_goes_down_from_the_bed() {
        // 30 samples of sea (300 m) with a slope of 200 m; a river 10 m wide
        let (l, shape, level) = line(|_, _| 2.0, 30);
        let (path, half) = (l.path(), l.half_for_stage(false, false));
        let (mut mask, mut sdf) = (vec![0u8; W * H], vec![0f32; W * H]);
        for i in 0..W * H {
            sdf[i] = ((i % W) as f32 - 29.5) * 10.0;
            mask[i] = if i % W < 30 { OCEAN } else { 0 };
        }
        let fields = crate::water::WaterStageFields {
            mask: &mask,
            sdf: &sdf,
            to_ocean: &sdf,
            shape: &shape,
            level: &level,
            path: &path,
            half: &half,
            correction: None,
            bathymetry: None,
        };
        let settings = crate::water::WaterStageSettings {
            sea_level: 0.0,
            depth_ocean: 40.0,
            depth_fresh: 40.0,
            width_ocean: 200.0,
            width_fresh: 100.0,
            land_width_ocean: 20.0,
            land_width_fresh: 20.0,
            land_offset: 0.0,
            use_bathymetry: false,
            spacing: 10.0,
        };
        let table: Vec<f32> = (0..4)
            .flat_map(|_| (0..256).map(|k| k as f32 / 255.0))
            .collect();
        let out = crate::water::apply(&vec![2.0; W * H], &fields, &settings, &table, W);
        let bed: Vec<f32> = (0..45).map(|x| row(&out, x)).collect();
        // From the mouth on it only goes down, without a bar, and no deeper than the sea
        assert!((1..30).all(|x| bed[x - 1] <= bed[x] + 1e-3), "{bed:?}");
        // It leaves the bed of the river at once: no level stretch
        assert!(bed[20] < bed[29] - 5.0, "{bed:?}");
        assert!(bed.iter().all(|&h| h < -18.0), "{bed:?}");
        assert!(bed.iter().all(|&h| h >= -40.0), "{bed:?}");
        // The sea away from the mouth keeps its slope
        let aside = out[2 * W + 24];
        assert!((-18.0..-8.0).contains(&aside), "{aside}");
    }

    #[test]
    fn steep_streams_follow_the_ground() {
        let ground = |x: usize, y: usize| 4.0 * x as f32 + 0.5 * y as f32;
        let (_, _, level) = line(ground, 0);
        for x in 15..45 {
            assert!((row(&level, x) - ground(x, H / 2)).abs() < 1.0);
        }
    }

    /// Fields of flat land with the lines, and a shoreline distance (samples) of fresh water
    fn flat(lines: &[f32], fresh: impl Fn(usize, usize) -> f32) -> Vec<f32> {
        let mut l = WaterLevel::new(W, H, 10.0, 0.0, 100.0, lines, 10.0);
        let sdf: Vec<f32> = (0..W * H)
            .map(|i| (fresh(i % W, i / W) * 10.0).min(FAR))
            .collect();
        let mask: Vec<u8> = sdf
            .iter()
            .map(|&d| if d < 0.0 { FRESH } else { 0 })
            .collect();
        let far = vec![FAR; W * H];
        let near: Vec<f32> = sdf.iter().map(|&d| d.max(0.0)).collect();
        l.add_rows(
            &mask,
            &far.iter().map(|_| 5.0).collect::<Vec<_>>(),
            &sdf,
            &far,
            &near,
            &far,
            &far,
        );
        l.finish();
        l.shape()
    }

    #[test]
    fn two_lines_side_by_side_are_one_river() {
        let (a, b) = (H as f32 / 2.0 - 1.0, H as f32 / 2.0 + 1.0);
        let shape = flat(&[5.0, a, 55.0, a, 5.0, b, 55.0, b], |_, _| 1e6);
        for x in 10..50 {
            assert!(row(&shape, x) < -20.0, "{} at {x}", row(&shape, x));
        }
    }

    #[test]
    fn a_line_runs_on_through_water_the_grid_does_not_hold() {
        // A polygon of 0.8 samples along the line from column 20 to 40
        let y = H as f32 / 2.0 + 0.5;
        let shape = flat(&[5.0, y, 55.0, y], |x, v| {
            let along = (20.0 - x as f32).max(x as f32 - 40.0);
            along.max((v as f32 - y).abs() - 0.4)
        });
        for x in 10..50 {
            assert!(row(&shape, x) < -5.0, "{} at {x}", row(&shape, x));
        }
    }

    #[test]
    fn a_line_that_touches_a_river_runs_into_it() {
        // A river up to column 19.5; the line ends 1.8 samples before it, or 3
        let deepest = |from: f32| {
            let y = H as f32 / 2.0;
            let shape = flat(&[from, y, 55.0, y], |x, _| x as f32 - 19.5);
            (18..30).map(|x| row(&shape, x)).fold(-FAR, f32::max)
        };
        assert!(deepest(21.3) < -9.0, "{}", deepest(21.3));
        assert!(deepest(22.5) >= 0.0, "{}", deepest(22.5));
    }

    #[test]
    fn water_does_not_go_on_over_a_corner() {
        // Two ponds that meet at a corner of the samples
        let shape = flat(&[], |x, y| {
            let pond = |x0: f32, y0: f32| (x as f32 - x0).abs().max((y as f32 - y0).abs()) - 2.5;
            pond(20.0, 20.0).min(pond(25.0, 25.0))
        });
        let wet = |x: usize, y: usize| shape[y * W + x] < -5.0;
        assert!(wet(22, 22) && wet(23, 23));
        assert!(wet(23, 22) || wet(22, 23));
    }

    #[test]
    fn a_slit_between_polygons_is_water() {
        // Water of 20 rows; one sample in its middle is dry, as far from the shore as it is
        let shape = flat(&[], |x, y| {
            let d = (y as f32 - 19.5).abs() - 10.0;
            if (x, y) == (30, 19) {
                -d
            } else {
                d
            }
        });
        let at = |x: usize| shape[19 * W + x];
        assert!((at(30) - at(20)).abs() < 5.0, "{} {}", at(30), at(20));
    }

    #[test]
    fn narrow_water_the_mask_misses_has_both_banks() {
        // A river of half a sample between two rows: only its distance is known, up to 2.5 samples with the width, then alone
        let y = H as f32 / 2.0 + 0.5;
        let mut l = WaterLevel::new(W, H, 10.0, 0.0, 100.0, &[], 10.0);
        let away: Vec<f32> = (0..W * H)
            .map(|i| ((i / W) as f32 - y).abs() * 10.0)
            .collect();
        let half: Vec<f32> = away
            .iter()
            .map(|&d| if d < 20.0 { 2.5 } else { 0.0 })
            .collect();
        let far = vec![FAR; W * H];
        l.add_rows(
            &vec![0; W * H],
            &vec![5.0; W * H],
            &far,
            &far,
            &far,
            &away,
            &half,
        );
        l.finish();
        let shape = l.shape();
        for d in 0..6 {
            let (up, down) = (shape[(H / 2 - d) * W + 30], shape[(H / 2 + 1 + d) * W + 30]);
            // The water ends 1.5 samples from its middle
            let real = (d as f32 - 1.0) * 10.0;
            assert!(
                (up - real).abs() < 0.1 && (down - real).abs() < 0.1,
                "{up} {down} {d}"
            );
        }
        assert!(l.half()[(H / 2) * W + 30] < 5.0);
    }

    /// levee_code read back: by, share
    fn levee(code: f32) -> (f32, f32) {
        let q = (code / 2048.0).floor();
        ((q - 4096.0) / 64.0, (code - 2048.0 * q) / 2047.0)
    }

    #[test]
    fn a_levee_moves_off_the_water() {
        // A line in the middle row: its water ends 1.5 samples from it; a crest of 4 m stands 2 samples from it on one side
        let mid = H / 2;
        let (l, shape, _) = line(|_, y| if y == mid + 2 { 9.0 } else { 5.0 }, 0);
        let codes = l.half_for_stage(false, false);
        let ground = |y: usize| if y == mid + 2 { 9.0 } else { 5.0 };
        let raised = |y: usize| {
            let (by, share) = levee(codes[y * W + 30]);
            ground(y) + by * share
        };
        assert!(shape[(mid + 2) * W + 30] > 0.0);
        assert!(raised(mid + 2) > 6.5, "{}", raised(mid + 2));
        assert!(raised(mid + 3) > 6.5, "{}", raised(mid + 3));
        assert!((raised(mid + 6) - 5.0).abs() < 0.1);
        // The other shore has none
        assert!((mid - 5..mid - 1).all(|y| codes[y * W + 30] == 0.0));
    }

    #[test]
    fn a_slope_or_a_dam_is_no_levee() {
        let mid = H / 2;
        for ground in [
            (|_, y| 5.0 + 2.0 * y as f32) as fn(usize, usize) -> f32,
            |_, y| if y == H / 2 + 2 { 45.0 } else { 5.0 },
        ] {
            let (l, shape, _) = line(ground, 0);
            let codes = l.half_for_stage(false, false);
            assert!(
                (mid - 6..mid + 7).all(|y| shape[y * W + 30] <= 0.3 || codes[y * W + 30] == 0.0)
            );
        }
    }

    /// Which samples are on the shelf: half below 0
    fn shelf_of(fresh: impl Fn(f32, f32) -> f32, odd: (bool, bool)) -> (Vec<f32>, Vec<bool>) {
        let mut l = WaterLevel::new(W, H, 10.0, 0.0, 100.0, &[], 10.0);
        let sdf: Vec<f32> = (0..W * H)
            .map(|i| fresh((i % W) as f32, (i / W) as f32) * 10.0)
            .collect();
        let mask: Vec<u8> = sdf
            .iter()
            .map(|&d| if d < 0.0 { FRESH } else { 0 })
            .collect();
        let near: Vec<f32> = sdf.iter().map(|&d| d.max(0.0)).collect();
        let far = vec![FAR; W * H];
        l.add_rows(&mask, &vec![5.0; W * H], &sdf, &far, &near, &far, &far);
        l.finish();
        let half = l.half_for_stage(odd.0, odd.1);
        let shape = l.shape();
        let shelf = (0..W * H)
            .map(|i| shape[i] < 0.0 && half[i] < 0.0)
            .collect();
        (shape, shelf)
    }

    #[test]
    fn the_middle_is_known_beside_the_edge() {
        // A river of 7 samples along the rows, which flows into a lake 30 samples wide from column 30 on
        let sp = 10.0;
        let fresh = |x: f32, y: f32| {
            let river = (y - 20.0).abs() - 3.5;
            let lake = (30.0 - x).max((y - 20.0).abs() - 15.0);
            river.min(lake) * sp
        };
        let mut l = WaterLevel::new(W, H, sp, 0.0, 100.0, &[], 10.0);
        let at = |f: &dyn Fn(f32, f32) -> f32| -> Vec<f32> {
            (0..W * H)
                .map(|i| f((i % W) as f32, (i / W) as f32))
                .collect()
        };
        let sdf = at(&fresh);
        let mask: Vec<u8> = sdf
            .iter()
            .map(|&d| if d < 0.0 { FRESH } else { 0 })
            .collect();
        let far = vec![FAR; W * H];
        let to_fresh: Vec<f32> = sdf.iter().map(|d| d.max(0.0)).collect();
        l.add_rows(&mask, &vec![20.0; W * H], &sdf, &far, &to_fresh, &far, &far);
        l.finish_shape();
        let middle = l.spread(&l.band.middle, FAR);
        let of = |x: usize, y: usize| middle[y * W + x];
        // The same from edge to edge of the river, a few samples away from the lake, and wide at the edge of the lake
        for y in 17..=23 {
            assert!((of(15, y) - 35.0).abs() < 6.0, "{y}: {}", of(15, y));
        }
        assert!(of(45, 7) > 80.0, "{}", of(45, 7));
    }

    #[test]
    fn a_wide_river_gets_a_shelf_on_both_sides() {
        // At a slant, so that the samples lie at all distances from the shore
        let (shape, shelf) = shelf_of(
            |x, y| ((y - 20.0 - 0.3 * (x - 30.0)) / 1.044).abs() - 5.0,
            (false, false),
        );
        for y in 6..H - 6 {
            for x in 10..50 {
                let k = y * W + x;
                let beside_land = (0..9).any(|a| shape[(y + a / 3 - 1) * W + x + a % 3 - 1] >= 0.0);
                if shape[k] < -5.5 {
                    assert_eq!(shelf[k], beside_land, "{x} {y}");
                }
            }
        }
    }

    #[test]
    fn a_narrow_river_keeps_its_bed() {
        for odd in [(false, false), (true, false), (false, true), (true, true)] {
            for half in [0.9, 1.2, 1.6] {
                let river =
                    move |x: f32, y: f32| ((y - 20.0 - 0.3 * (x - 30.0)) / 1.044).abs() - half;
                let (shape, shelf) = shelf_of(river, odd);
                // Side by side through samples deeper than the shelf, from the left to the right
                let deep = |k: usize| shape[k] < -5.5 && !shelf[k];
                let mut seen = vec![false; W * H];
                let mut stack: Vec<usize> =
                    (0..H).map(|y| y * W + 12).filter(|&k| deep(k)).collect();
                while let Some(k) = stack.pop() {
                    if seen[k] {
                        continue;
                    }
                    seen[k] = true;
                    if k % W > 5 && k % W < 55 {
                        stack.extend(
                            [k - 1, k + 1, k - W, k + W]
                                .into_iter()
                                .filter(|&q| deep(q) && !seen[q]),
                        );
                    }
                }
                assert!((0..H).any(|y| seen[y * W + 50]), "{half} {odd:?}");
            }
        }
    }

    #[test]
    fn nothing_away_from_the_water() {
        let (l, shape, level) = line(|_, _| 7.0, 0);
        assert!(shape[W] == FAR && level[W] == FAR);
        assert!(l.band_size() < W * H);
        // The surface goes on beside the water
        assert!((level[(H / 2 + 6) * W + 30] - 7.0).abs() < 1e-3);
    }
}
