//! Water stages per sample ("Seabed & Depth" and "Water Area Slope"; ADR 0005 §22–§26, ADR 0006, ADR 0007).
//! Mirrors `applyWaterStage` in `app/core/water/stage.ts` (and `stagedSample` in the preview shaders) operation by
//! operation. The distance fields and the profile table are built in TS and passed in.

use wasm_bindgen::prelude::*;

const PROFILE_LUT_SIZE: usize = 256;
// Thin water constants (app/core/water/thin.ts)
const THIN_MAX_WIDTH_PX: f64 = 2.5;
const THIN_FADE_START_PX: f64 = 1.5;
const THIN_CORE_PX: f64 = 0.5;
const THIN_FALLOFF_PX: f64 = 1.0;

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

/// Profile row (0 ocean water, 1 ocean land, 2 fresh water, 3 fresh land) at t (profileAt in stage.ts)
#[inline]
fn profile_at(table: &[f32], row: usize, t: f64) -> f64 {
    let x = fmin(fmax(t, 0.0), 1.0) * (PROFILE_LUT_SIZE - 1) as f64;
    let k = fmin(x.floor(), (PROFILE_LUT_SIZE - 2) as f64);
    let base = row * PROFILE_LUT_SIZE + k as usize;
    mix(table[base] as f64, table[base + 1] as f64, x - k)
}

pub struct WaterStageFields<'a> {
    pub mask: &'a [u8],
    pub sdf: &'a [f32],
    pub to_ocean: &'a [f32],
    pub to_fresh: &'a [f32],
    pub estuary: &'a [f32],
    pub thin_dist: &'a [f32],
    pub thin_half: &'a [f32],
    pub line_dist: &'a [f32],
    pub correction: Option<&'a [f32]>,
    pub bathymetry: Option<&'a [f32]>,
}

pub struct WaterStageSettings {
    pub depth_ocean: f64,
    pub depth_fresh: f64,
    pub width_ocean: f64,
    pub width_fresh: f64,
    pub land_width_ocean: f64,
    pub land_width_fresh: f64,
    pub land_offset: f64,
    pub use_bathymetry: bool,
    pub thin_water: bool,
    pub water_lines: bool,
    pub line_width: f64,
    pub spacing: f64,
}

pub fn apply(
    heights: &[f32],
    f: &WaterStageFields,
    s: &WaterStageSettings,
    table: &[f32],
) -> Vec<f32> {
    let sp = s.spacing;
    let estuary_weight = |dm: f64| {
        if s.width_ocean > 0.0 {
            smoothstep(0.0, 1.0, dm / s.width_ocean)
        } else {
            1.0
        }
    };
    let thin_lower = |i: usize, t_f: f64| {
        if !s.thin_water {
            return 0.0;
        }
        let dist = f.thin_dist[i] as f64;
        if dist >= 1e5 {
            return 0.0;
        }
        let hw = f.thin_half[i] as f64;
        let core = fmax(THIN_CORE_PX * sp, hw);
        let k = 1.0 - smoothstep(core, core + THIN_FALLOFF_PX * sp, dist);
        let fade = 1.0 - smoothstep(THIN_FADE_START_PX, THIN_MAX_WIDTH_PX, 2.0 * hw / sp);
        let p = if s.width_fresh > 0.0 {
            profile_at(table, 2, hw / s.width_fresh)
        } else {
            1.0
        };
        t_f * p * k * fade
    };
    let line_lower = |i: usize, t_f: f64| {
        if !s.water_lines {
            return 0.0;
        }
        let dist = f.line_dist[i] as f64;
        if dist >= 1e5 {
            return 0.0;
        }
        let hw = 0.5 * s.line_width;
        let core = fmax(THIN_CORE_PX * sp, hw);
        let k = 1.0 - smoothstep(core, core + THIN_FALLOFF_PX * sp, dist);
        let p = if s.width_fresh > 0.0 {
            profile_at(table, 2, hw / s.width_fresh)
        } else {
            1.0
        };
        t_f * p * k
    };
    let mut out = vec![0f32; heights.len()];
    for i in 0..heights.len() {
        let h = heights[i] as f64;
        let m = f.mask[i];
        let d = f.sdf[i] as f64;
        let c = f.correction.map_or(0.0, |c| c[i] as f64);
        let t_f = fmax(s.depth_fresh + c, 0.0);
        if m & 3 != 0 {
            let ocean = m & 1 != 0;
            let base = match (s.use_bathymetry, f.bathymetry) {
                (true, Some(b)) => fmax(-(b[i] as f64), 0.0),
                _ => s.depth_ocean,
            };
            let t_o = fmax(base + c, 0.0);
            let d_o = t_o
                * if s.width_ocean > 0.0 {
                    profile_at(table, 0, -d / s.width_ocean)
                } else {
                    1.0
                };
            let d_f = t_f
                * if s.width_fresh > 0.0 {
                    profile_at(table, 2, -d / s.width_fresh)
                } else {
                    1.0
                };
            if ocean {
                out[i] = (-d_o) as f32;
                continue;
            }
            let w = estuary_weight(f.estuary[i] as f64);
            out[i] = (h * w
                - fmax(
                    mix(d_o, d_f, w),
                    fmax(thin_lower(i, t_f), line_lower(i, t_f)),
                )) as f32;
            continue;
        }
        if m & 4 != 0 {
            out[i] = h as f32;
            continue;
        }
        let mut land = h;
        if s.land_offset != 0.0 {
            let so = if s.land_width_ocean > 0.0 {
                profile_at(table, 1, f.to_ocean[i] as f64 / s.land_width_ocean)
            } else {
                1.0
            };
            let sf = if s.land_width_fresh > 0.0 {
                profile_at(table, 3, f.to_fresh[i] as f64 / s.land_width_fresh)
            } else {
                1.0
            };
            land += s.land_offset * fmin(so, sf);
        }
        out[i] = (land - fmax(thin_lower(i, t_f), line_lower(i, t_f))) as f32;
    }
    out
}

/// Wasm entry: water stages on a side² grid. Fields as WaterStageFields in stage.ts (correction and bathymetry
/// optional), settings as WaterStageSettings, `table` = profileTable() (4 × 256)
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn apply_water_stage(
    heights: &[f32],
    mask: &[u8],
    sdf: &[f32],
    to_ocean: &[f32],
    to_fresh: &[f32],
    estuary: &[f32],
    thin_dist: &[f32],
    thin_half: &[f32],
    line_dist: &[f32],
    correction: Option<Box<[f32]>>,
    bathymetry: Option<Box<[f32]>>,
    table: &[f32],
    depth_ocean: f64,
    depth_fresh: f64,
    width_ocean: f64,
    width_fresh: f64,
    land_width_ocean: f64,
    land_width_fresh: f64,
    land_offset: f64,
    use_bathymetry: bool,
    thin_water: bool,
    water_lines: bool,
    line_width: f64,
    spacing: f64,
) -> Vec<f32> {
    let f = WaterStageFields {
        mask,
        sdf,
        to_ocean,
        to_fresh,
        estuary,
        thin_dist,
        thin_half,
        line_dist,
        correction: correction.as_deref(),
        bathymetry: bathymetry.as_deref(),
    };
    let s = WaterStageSettings {
        depth_ocean,
        depth_fresh,
        width_ocean,
        width_fresh,
        land_width_ocean,
        land_width_fresh,
        land_offset,
        use_bathymetry,
        thin_water,
        water_lines,
        line_width,
        spacing,
    };
    apply(heights, &f, &s, table)
}
