//! Water stages per sample ("Seabed & Depth" and "Water Area Slope"; ADR 0005 §22–§26, ADR 0006, ADR 0007).
//! Mirrors `stagedSample` in the preview shaders (`app/core/preview/shaders.ts`) operation by operation. The fields and the profile table are built in TS and passed in.
//!
//! The fresh water has one surface W (water_level.rs), and the ground is made from it: the bed below, the bank from it up or down
//! to the land. So the water and the ground meet at the shoreline by construction

use wasm_bindgen::prelude::*;

const PROFILE_LUT_SIZE: usize = 256;
/// Fields without water near, a way to the sea or a level hold more than this (m); water_level.rs FAR
const NOWHERE: f64 = 1e5;
/// The water reaches this far (samples) beyond the mapped shoreline, over a shelf at least SHELF_M deep (water_level.rs SHELF)
const SHELF: f64 = 0.5;
const SHELF_M: f64 = 0.3;
/// The outer part of the shelf (samples), where a cliff keeps its ground. Less than SHELF: many samples lie on the mapped
/// shoreline itself, and rounding (f32 in the shader) would decide about them
const CLIFF: f64 = 0.499;
/// Half of the way (samples) over which the bed goes over into the bank at the shoreline
const EDGE: f64 = 0.02;
/// Narrowest bank (samples), unless its width is set to 0: then the land stays as it is
const BANK_MIN: f64 = 2.0;
/// A bank is cut into the land by about this much at most (m): a cliff stays a cliff
const CUT_M: f64 = 10.0;
/// Low land beside the water is raised by at most this much (m): below a dam it stays low
const RAISE_M: f64 = 1.0;
/// Land right beside the water stands at least this much (m) over it, where RAISE_M allows
const FREEBOARD_M: f64 = 0.1;
/// In the middle of a river at least this share of the depth is reached: where the slope is too wide for that, it gets
/// narrower (user decision 2027-01-01), also in water narrower than a sample
const LEAST_DEPTH: f64 = 0.5;
/// At a mouth the slope of the sea starts at the bed of the river, as if that were the land, and not at the surface: it goes down
/// from there without a bend (user decision 2027-01-02). To the sides that start rises to the surface over the width of the
/// slope of the river, but at least over so many samples
const MOUTH_SIDE: f64 = 3.0;
/// From here on (samples off the shoreline) the land holds a levee instead of the half width of the water (water_level.rs)
const LEVEE_LAND: f64 = 0.04;
/// Levees are kept only where the grid makes the banks wider than asked for: less and less from a land width of so many
/// samples on. A wider bank is meant to cut them
const LEVEE_BANK: (f64, f64) = (2.0, 4.0);

#[inline]
fn mix(a: f64, b: f64, t: f64) -> f64 {
    a * (1.0 - t) + b * t
}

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

#[inline]
fn smoothstep(e0: f64, e1: f64, x: f64) -> f64 {
    let t = fmin(fmax((x - e0) / (e1 - e0), 0.0), 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Profile row (0 ocean water, 1 ocean land, 2 fresh water, 3 fresh land) at t, linear between table entries
#[inline]
fn profile_at(table: &[f32], row: usize, t: f64) -> f64 {
    let x = fmin(fmax(t, 0.0), 1.0) * (PROFILE_LUT_SIZE - 1) as f64;
    let k = fmin(x.floor(), (PROFILE_LUT_SIZE - 2) as f64);
    let base = row * PROFILE_LUT_SIZE + k as usize;
    mix(table[base] as f64, table[base + 1] as f64, x - k)
}

/// Where (0..1 of the width) the slope into the fresh water reaches LEAST_DEPTH first; halfDepthAt in profile.ts does the same
fn half_depth_at(table: &[f32]) -> f64 {
    let row = &table[2 * PROFILE_LUT_SIZE..3 * PROFILE_LUT_SIZE];
    let k = row
        .iter()
        .position(|&p| p as f64 >= LEAST_DEPTH)
        .unwrap_or(PROFILE_LUT_SIZE - 1)
        .max(1);
    let (a, b) = (row[k - 1] as f64, row[k] as f64);
    (k as f64 - 1.0 + fmin((LEAST_DEPTH - a) / (b - a), 1.0)) / (PROFILE_LUT_SIZE - 1) as f64
}

pub struct WaterStageFields<'a> {
    pub mask: &'a [u8],
    pub sdf: &'a [f32],
    pub to_ocean: &'a [f32],
    /// One shape, surface, way to the sea and half width of all fresh water (water_level.rs)
    pub shape: &'a [f32],
    pub level: &'a [f32],
    pub path: &'a [f32],
    /// From the edge of the water to its middle; on the land the levees, and negative in the water on the shelf beside it: WaterLevel::half_for_stage
    pub half: &'a [f32],
    pub correction: Option<&'a [f32]>,
    pub bathymetry: Option<&'a [f32]>,
}

pub struct WaterStageSettings {
    /// Height of the sea (m): 0, or lower for an inland sea (app/core/water/seaLevel.ts)
    pub sea_level: f64,
    /// Ocean depth (m); with the bathymetry, the least depth of the seabed
    pub depth_ocean: f64,
    pub depth_fresh: f64,
    pub width_ocean: f64,
    pub width_fresh: f64,
    pub land_width_ocean: f64,
    pub land_width_fresh: f64,
    pub land_offset: f64,
    pub use_bathymetry: bool,
    pub spacing: f64,
}

pub fn apply(
    heights: &[f32],
    f: &WaterStageFields,
    s: &WaterStageSettings,
    table: &[f32],
    width: usize,
) -> Vec<f32> {
    let sp = s.spacing;
    let height = heights.len() / width.max(1);
    // Profile over a band of this width (m); without a band all of it at once
    let band = |row: usize, d: f64, w: f64| {
        if w > 0.0 {
            profile_at(table, row, d / w)
        } else {
            1.0
        }
    };
    let half_at = half_depth_at(table);
    // Width of the slope in water of this half width, and the share of the depth in the middle of it
    let slope_width = |half: f64| fmin(s.width_fresh, half / half_at);
    let middle = |half: f64| band(2, half, slope_width(half));
    // Water narrower than a sample is shallower, but not less deep than LEAST_DEPTH
    let narrow = |half: f64| {
        fmax(
            fmin(2.0 * half / sp, 1.0),
            LEAST_DEPTH / fmax(middle(half), LEAST_DEPTH),
        )
    };
    let levees = if s.land_width_fresh > 0.0 {
        1.0 - smoothstep(LEVEE_BANK.0, LEVEE_BANK.1, s.land_width_fresh / sp)
    } else {
        0.0
    };
    let mut out = vec![0f32; heights.len()];
    for i in 0..heights.len() {
        let h = heights[i] as f64;
        let m = f.mask[i];
        let ocean = m & 1 != 0;
        if m & 7 == 4 {
            out[i] = h as f32;
            continue;
        }
        let c = f.correction.map_or(0.0, |c| c[i] as f64);
        let t_f = fmax(s.depth_fresh + c, 0.0);
        let base = match (s.use_bathymetry, f.bathymetry) {
            (true, Some(b)) => fmax(s.sea_level - b[i] as f64, s.depth_ocean),
            _ => s.depth_ocean,
        };
        let t_o = fmax(base + c, 0.0);
        let sdf = f.sdf[i] as f64;
        let shape = f.shape[i] as f64;
        // The ground without the fresh water: the seabed, or the land with its offset
        let coast = if ocean {
            s.sea_level - t_o * band(0, -sdf, s.width_ocean)
        } else if s.land_offset != 0.0 {
            let so = band(1, f.to_ocean[i] as f64, s.land_width_ocean);
            let sf = if s.land_width_fresh > 0.0 {
                profile_at(table, 3, shape / s.land_width_fresh)
            } else if shape <= 0.0 {
                0.0
            } else {
                1.0
            };
            h + s.land_offset * fmin(so, sf)
        } else {
            h
        };
        if ocean {
            let beside = fmax(-1.0 - f.path[i] as f64, 0.0);
            let half = (f.half[i] as f64).abs();
            let slope = slope_width(half);
            let share = if f.path[i] < 0.0 {
                1.0 - smoothstep(0.0, fmax(slope, MOUTH_SIDE * sp), beside)
            } else {
                0.0
            };
            let mut bed = coast;
            if share > 0.0 {
                let river =
                    t_f * narrow(half) * fmin(band(2, -fmin(shape, sdf), slope), middle(half));
                bed = s.sea_level - mix(river * share, t_o, band(0, -sdf, s.width_ocean));
            }
            out[i] = bed as f32;
            continue;
        }
        if shape >= NOWHERE {
            out[i] = coast as f32;
            continue;
        }
        // Water right beside the land stays shallow, so that the ground does not go under the surface before the shoreline
        let is_shelf = (f.half[i] as f64) < 0.0;
        let half = (f.half[i] as f64).abs();
        // The surface: down to the sea level over the ocean band; the ground where no level is known
        let level = if (f.level[i] as f64) < NOWHERE {
            f.level[i] as f64
        } else {
            h
        };
        let path = f.path[i] as f64;
        let (salt, surface) = if path < NOWHERE {
            let up = if s.width_ocean > 0.0 {
                smoothstep(0.0, s.width_ocean, path)
            } else {
                1.0
            };
            (1.0 - up, s.sea_level + fmax(level - s.sea_level, 0.0) * up)
        } else {
            (0.0, level)
        };
        let top = fmax(coast, h) + RAISE_M;
        let cliff = shape > -CLIFF * sp && coast - surface > CUT_M;
        // The bank and the bed; at the shoreline from one to the other over a few hundredths of a sample, so that rounding does
        // not decide about samples that lie on it
        let wet = if cliff {
            0.0
        } else {
            1.0 - fmin(fmax(0.5 + shape / (2.0 * EDGE * sp), 0.0), 1.0)
        };
        let mut g = 0.0;
        if wet < 1.0 && s.land_width_fresh <= 0.0 {
            g = coast;
        } else if wet < 1.0 {
            let bank = fmax(s.land_width_fresh, BANK_MIN * sp);
            let d = fmax(shape, 0.0);
            let cut = (coast - surface) * (1.0 - smoothstep(0.0, bank, d));
            g = coast
                - if cut > 0.0 {
                    CUT_M * (1.0 - (-cut / CUT_M).exp())
                } else {
                    cut
                };
            if d < sp {
                g = fmax(g, surface + FREEBOARD_M);
            }
        }
        if wet > 0.0 {
            // Water of a few samples has a level bottom, which does not change with the place of the samples in it
            let (x, y) = (i % width, i / width);
            let mut low = shape;
            for ny in y.saturating_sub(1)..=(y + 1).min(height - 1) {
                for nx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                    low = fmin(low, f.shape[ny * width + nx] as f64);
                }
            }
            let e = if is_shelf {
                0.0
            } else {
                fmax(-shape - SHELF * sp, 0.0)
            };
            let flat = 1.0 - smoothstep(1.7 * sp, 2.3 * sp, -low);
            let slope = band(2, e, slope_width(half));
            let bottom = middle(fmin(half, sp)) * smoothstep(0.0, 0.5 * sp, e);
            let fresh = fmax(t_f * narrow(half) * mix(slope, bottom, flat), SHELF_M);
            let sea = if is_shelf {
                0.0
            } else {
                mix(fresh, t_o, band(0, -fmin(shape, sdf), s.width_ocean) * salt)
            };
            g = mix(g, surface - fmax(fresh, sea), wet);
        }
        g = fmin(g, top);
        // A levee stands on beside the water that the grid has widened. half is levee_code here
        if levees > 0.0 && shape > LEVEE_LAND * sp && half > 0.0 {
            let q = (half / 2048.0).floor();
            let share = (half - 2048.0 * q) / 2047.0;
            g += fmax(coast + (q - 4096.0) / 64.0 - g, 0.0) * share * levees;
        }
        out[i] = g as f32;
    }
    out
}

/// Wasm entry: water stages on a grid of `width` samples a row (any height). Fields as WaterStageFields in types/water.ts (correction and
/// bathymetry optional), settings as WaterStageSettings, `table` = profileTable() (4 × 256)
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn apply_water_stage(
    heights: &[f32],
    width: usize,
    mask: &[u8],
    sdf: &[f32],
    to_ocean: &[f32],
    shape: &[f32],
    level: &[f32],
    path: &[f32],
    half: &[f32],
    correction: Option<Box<[f32]>>,
    bathymetry: Option<Box<[f32]>>,
    table: &[f32],
    sea_level: f64,
    depth_ocean: f64,
    depth_fresh: f64,
    width_ocean: f64,
    width_fresh: f64,
    land_width_ocean: f64,
    land_width_fresh: f64,
    land_offset: f64,
    use_bathymetry: bool,
    spacing: f64,
) -> Vec<f32> {
    let f = WaterStageFields {
        mask,
        sdf,
        to_ocean,
        shape,
        level,
        path,
        half,
        correction: correction.as_deref(),
        bathymetry: bathymetry.as_deref(),
    };
    let s = WaterStageSettings {
        sea_level,
        depth_ocean,
        depth_fresh,
        width_ocean,
        width_fresh,
        land_width_ocean,
        land_width_fresh,
        land_offset,
        use_bathymetry,
        spacing,
    };
    apply(heights, &f, &s, table, width)
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 9;
    const SP: f64 = 10.0;

    /// A straight profile
    fn table() -> Vec<f32> {
        (0..4 * PROFILE_LUT_SIZE)
            .map(|k| (k % PROFILE_LUT_SIZE) as f32 / (PROFILE_LUT_SIZE - 1) as f32)
            .collect()
    }

    /// A river of 3 samples in land of the height `land`, its surface at 20 m
    fn river(land: f32) -> Vec<f32> {
        river_with(land, 20.0)
    }

    fn river_with(land: f32, land_width: f64) -> Vec<f32> {
        river_beside(land, land_width, 0.0)
    }

    /// `levee`: levee_code on all of the land
    fn river_beside(land: f32, land_width: f64, levee: f32) -> Vec<f32> {
        let n = W * W;
        let shape: Vec<f32> = (0..n)
            .map(|i| ((i % W) as f32 - 4.0).abs() * 10.0 - 15.0)
            .collect();
        let far = vec![1e6f32; n];
        let mask: Vec<u8> = shape
            .iter()
            .map(|&d| if d < -5.0 { 2 } else { 0 })
            .collect();
        let f = WaterStageFields {
            mask: &mask,
            sdf: &shape,
            to_ocean: &far,
            shape: &shape,
            level: &vec![20.0; n],
            path: &far,
            half: &shape
                .iter()
                .map(|&d| if d > 0.0 { levee } else { 15.0 })
                .collect::<Vec<_>>(),
            correction: None,
            bathymetry: None,
        };
        let s = WaterStageSettings {
            sea_level: 0.0,
            depth_ocean: 40.0,
            depth_fresh: 5.0,
            width_ocean: 160.0,
            width_fresh: 10.0,
            land_width_ocean: 50.0,
            land_width_fresh: land_width,
            land_offset: 0.0,
            use_bathymetry: false,
            spacing: SP,
        };
        let out = apply(&vec![land; n], &f, &s, &table(), W);
        out[4 * W..5 * W].to_vec()
    }

    #[test]
    fn bed_and_bank_meet_the_surface() {
        let row = river(24.0);
        assert!((row[4] - 15.0).abs() < 1e-4, "{row:?}");
        assert!(row[3] < 20.0 && row[2] > 20.0 && row[1] > row[2], "{row:?}");
        assert_eq!(row[0], 24.0);
    }

    #[test]
    fn no_bank_leaves_the_land_alone() {
        for land in [5.0, 24.0, 200.0] {
            let row = river_with(land, 0.0);
            assert!(row[2] == land && row[1] == land, "{row:?}");
            assert!(row[4] < 20.0, "{row:?}");
        }
    }

    /// Depth in the middle of water of so many samples (odd), with this slope width (m) and `half` (m) on all of it
    fn depth(samples: usize, width_fresh: f64, half: f32) -> f64 {
        let n = W * W;
        let edge = (samples as f32 / 2.0) * 10.0;
        let shape: Vec<f32> = (0..n)
            .map(|i| ((i % W) as f32 - 4.0).abs() * 10.0 - edge)
            .collect();
        let far = vec![1e6f32; n];
        let f = WaterStageFields {
            mask: &vec![0; n],
            sdf: &shape,
            to_ocean: &far,
            shape: &shape,
            level: &vec![20.0; n],
            path: &far,
            half: &vec![half; n],
            correction: None,
            bathymetry: None,
        };
        let s = WaterStageSettings {
            sea_level: 0.0,
            depth_ocean: 40.0,
            depth_fresh: 40.0,
            width_ocean: 160.0,
            width_fresh,
            land_width_ocean: 50.0,
            land_width_fresh: 20.0,
            land_offset: 0.0,
            use_bathymetry: false,
            spacing: SP,
        };
        20.0 - apply(&vec![24.0; n], &f, &s, &table(), W)[4 * W + 4] as f64
    }

    #[test]
    fn a_river_is_half_deep_at_least() {
        let near = |a: f64, b: f64| assert!((a - b).abs() < 0.01, "{a} {b}");
        // 10 and 30 m from the edge to the middle
        near(depth(3, 100.0, 10.0), 20.0);
        near(depth(7, 100.0, 30.0), 20.0);
        // A slope that is not too wide stays
        near(depth(7, 40.0, 30.0), 30.0);
        near(depth(7, 100.0, 80.0), 12.0);
        // Narrower than a sample: shallower, but not under half
        near(depth(3, 100.0, 2.5), 20.0);
        near(depth(3, 2.0, 4.0), 32.0);
        near(depth(3, 2.0, 2.0), 20.0);
        near(depth(3, 0.0, 10.0), 40.0);
    }

    #[test]
    fn a_levee_is_kept_unless_the_bank_is_wide() {
        // 3 m over the land, all of it
        let levee = (3.0 * 64.0 + 4096.0) * 2048.0 + 2047.0;
        assert_eq!(river_beside(24.0, 20.0, levee)[2], 27.0);
        assert_eq!(river_beside(24.0, 0.0, levee), river_with(24.0, 0.0));
        assert_eq!(river_beside(24.0, 40.0, levee), river_with(24.0, 40.0));
    }

    #[test]
    fn low_land_is_not_raised_above_a_meter() {
        let row = river(5.0);
        assert!(row.iter().all(|&h| h <= 6.0), "{row:?}");
    }

    #[test]
    fn a_cliff_is_cut_by_ten_meters_at_most() {
        let row = river(200.0);
        assert!(row[2] >= 190.0 && row[4] == 15.0, "{row:?}");
    }
}
