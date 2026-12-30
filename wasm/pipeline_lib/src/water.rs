//! Water stages per sample ("Seabed & Depth" and "Water Area Slope"; ADR 0005 §22–§26, ADR 0006, ADR 0007).
//! Mirrors `stagedSample` in the preview shaders (`app/core/preview/shaders.ts`) operation by operation. The distance fields and the profile table are built in TS and passed in.

use wasm_bindgen::prelude::*;

const PROFILE_LUT_SIZE: usize = 256;
// Thin water constants (app/core/water/thin.ts)
const THIN_MAX_WIDTH_PX: f64 = 2.5;
const THIN_FADE_START_PX: f64 = 1.5;
const THIN_SLOPE_PX: f64 = 2.0;
const THIN_FULL_WIDTH_PX: f64 = 1.0;
const LINE_CORE_PX: f64 = 0.5;
const LINE_FALLOFF_PX: f64 = 1.0;
// Narrowest fresh water bank (app/core/water/profile.ts)
const FRESH_BANK_MIN_PX: f64 = 2.0;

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

pub struct WaterStageFields<'a> {
    pub mask: &'a [u8],
    pub sdf: &'a [f32],
    pub to_ocean: &'a [f32],
    pub to_fresh: &'a [f32],
    pub estuary: &'a [f32],
    pub thin_dist: &'a [f32],
    pub thin_half: &'a [f32],
    pub line_dist: &'a [f32],
    /// Channel estuary distance d_c (m, §28; water_fields::channel_estuary)
    pub channel_estuary: &'a [f32],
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
    width: usize,
) -> Vec<f32> {
    let sp = s.spacing;
    let height = heights.len() / width.max(1);
    let estuary_weight = |dm: f64| {
        if s.width_ocean > 0.0 {
            smoothstep(0.0, 1.0, dm / s.width_ocean)
        } else {
            1.0
        }
    };
    // Channels through thin water (§25) and along waterway lines (§26) at a sample: (weight k, fresh profile at
    // the half width, half width). Lines: k = 1 − smoothstep(core, core + 1 px, r). Thin water: over 2 px around the bank,
    // times its fade, and shallower in proportion where it is narrower than a sample
    let thin_channel = |i: usize| -> Option<(f64, f64, f64)> {
        if !s.thin_water {
            return None;
        }
        let dist = f.thin_dist[i] as f64;
        if dist >= 1e5 {
            return None;
        }
        let hw = f.thin_half[i] as f64;
        let core = fmax(hw - 0.5 * THIN_SLOPE_PX * sp, 0.0);
        let k = 1.0 - smoothstep(core, core + THIN_SLOPE_PX * sp, dist);
        let fade = 1.0 - smoothstep(THIN_FADE_START_PX, THIN_MAX_WIDTH_PX, 2.0 * hw / sp);
        let p = if s.width_fresh > 0.0 {
            profile_at(table, 2, hw / s.width_fresh)
        } else {
            1.0
        };
        let narrow = fmin(2.0 * hw / (THIN_FULL_WIDTH_PX * sp), 1.0);
        Some((k * fade, p * narrow, hw))
    };
    let line_channel = |i: usize| -> Option<(f64, f64, f64)> {
        if !s.water_lines {
            return None;
        }
        let dist = f.line_dist[i] as f64;
        if dist >= 1e5 {
            return None;
        }
        let hw = 0.5 * s.line_width;
        let core = fmax(LINE_CORE_PX * sp, hw);
        let k = 1.0 - smoothstep(core, core + LINE_FALLOFF_PX * sp, dist);
        let p = if s.width_fresh > 0.0 {
            profile_at(table, 2, hw / s.width_fresh)
        } else {
            1.0
        };
        Some((k, p, hw))
    };
    // Lowering of the channels in fresh water: Δ = T_f × P_f(half width / W_f) × k
    let channels_in_water = |i: usize, t_f: f64| {
        let one = |c: Option<(f64, f64, f64)>| c.map_or(0.0, |(k, p, _)| t_f * p * k);
        fmax(one(thin_channel(i)), one(line_channel(i)))
    };
    // Distance (m) from the bank of the thin water and the waterway line channels (their core), for the taper of the
    // land offset: like fresh water polygons, the channels stay at the DEM and only the land beside them is raised
    let channel_bank = |i: usize| {
        let mut b = f64::INFINITY;
        if s.thin_water {
            let dist = f.thin_dist[i] as f64;
            if dist < 1e5 {
                let core = fmax(LINE_CORE_PX * sp, f.thin_half[i] as f64);
                b = fmax(dist - core, 0.0);
            }
        }
        if s.water_lines {
            let dist = f.line_dist[i] as f64;
            if dist < 1e5 {
                let core = fmax(LINE_CORE_PX * sp, 0.5 * s.line_width);
                b = fmin(b, fmax(dist - core, 0.0));
            }
        }
        b
    };
    // Lowering of the channels on land (§28). Towards the sea, through channels that reach it (channel estuary
    // distance d_c), the channel centre moves from DEM − Δ_f to the ocean profile at the half width, as fresh water
    // polygons do (§24): centre = mix(sea level, land, s) − mix(Δ_o, Δ_f, s), s = smoothstep(d_c / W_o). The walls follow with the
    // weight k and never rise above the ground: Δ = k × max(mix(land − sea level + Δ_o, Δ_f, s), 0)
    let channels_on_land = |i: usize, land: f64, t_f: f64, c: f64| {
        let thin = thin_channel(i);
        let line = line_channel(i);
        if thin.is_none() && line.is_none() {
            return 0.0;
        }
        let w = estuary_weight(f.channel_estuary[i] as f64);
        let t_o = if w < 1.0 {
            let base = match (s.use_bathymetry, f.bathymetry) {
                (true, Some(b)) => fmax(s.sea_level - b[i] as f64, s.depth_ocean),
                _ => s.depth_ocean,
            };
            fmax(base + c, 0.0)
        } else {
            0.0
        };
        let one = |ch: Option<(f64, f64, f64)>| {
            ch.map_or(0.0, |(k, p, hw)| {
                let d_o = t_o
                    * if s.width_ocean > 0.0 {
                        profile_at(table, 0, hw / s.width_ocean)
                    } else {
                        1.0
                    };
                k * fmax(mix(land - s.sea_level + d_o, t_f * p, w), 0.0)
            })
        };
        fmax(one(thin), one(line))
    };
    // Fresh water bank (§30): the band at least FRESH_BANK_MIN_PX samples wide, half of what is added on each side of the
    // shoreline. `d`: distance (m) from the shoreline into the water, negative on land
    let spread = if s.width_fresh > 0.0 {
        0.5 * fmax(FRESH_BANK_MIN_PX * sp - s.width_fresh, 0.0)
    } else {
        0.0
    };
    let fresh_bank = |d: f64| {
        if s.width_fresh > 0.0 {
            profile_at(table, 2, (d + spread) / (s.width_fresh + 2.0 * spread))
        } else {
            1.0
        }
    };
    // Lowering of the land beside fresh water, the part of the bank beyond the shoreline. Towards the estuary it goes with
    // the water's own lowering, by the smallest d_m of the fresh water samples around; 0 without one
    let bank_lowering = |i: usize, t_f: f64| {
        let d = f.to_fresh[i] as f64;
        if d >= spread {
            return 0.0;
        }
        let (x, y) = (i % width, i / width);
        let mut dm: Option<f64> = None;
        for ny in y.saturating_sub(1)..=(y + 1).min(height - 1) {
            for nx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                let n = ny * width + nx;
                if f.mask[n] & 3 == 2 {
                    let v = f.estuary[n] as f64;
                    dm = Some(dm.map_or(v, |m| fmin(m, v)));
                }
            }
        }
        dm.map_or(0.0, |m| t_f * fresh_bank(-d) * estuary_weight(m))
    };
    // Lowering by the fresh water polygons and by the channels together: the deeper one, but in the thin water only the
    // channels, near its centerline (withChannels in the shaders)
    let with_channels = |i: usize, polygon: f64, channels: f64| {
        let both = fmax(polygon, channels);
        if !s.thin_water {
            return both;
        }
        let dist = f.thin_dist[i] as f64;
        if dist >= 1e5 {
            return both;
        }
        let hw = f.thin_half[i] as f64;
        let thin = (1.0 - smoothstep(THIN_FADE_START_PX, THIN_MAX_WIDTH_PX, 2.0 * hw / sp))
            * (1.0 - smoothstep(hw + 0.25 * sp, hw + 1.25 * sp, dist));
        mix(both, channels, thin)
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
                (true, Some(b)) => fmax(s.sea_level - b[i] as f64, s.depth_ocean),
                _ => s.depth_ocean,
            };
            let t_o = fmax(base + c, 0.0);
            let d_o = t_o
                * if s.width_ocean > 0.0 {
                    profile_at(table, 0, -d / s.width_ocean)
                } else {
                    1.0
                };
            let d_f = t_f * fresh_bank(-d);
            if ocean {
                out[i] = (s.sea_level - d_o) as f32;
                continue;
            }
            let w = estuary_weight(f.estuary[i] as f64);
            // The channels move to the ocean profile towards the estuary with the polygon's own lowering (§28)
            out[i] = (mix(s.sea_level, h, w)
                - mix(d_o, with_channels(i, d_f, channels_in_water(i, t_f)), w))
                as f32;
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
            let to_fresh = fmin(f.to_fresh[i] as f64, channel_bank(i));
            let sf = if s.land_width_fresh > 0.0 {
                profile_at(table, 3, to_fresh / s.land_width_fresh)
            } else if to_fresh <= 0.0 {
                // No band: the offset stops at the shore, as for the polygons (inside the channel core, to_fresh = 0)
                0.0
            } else {
                1.0
            };
            land += s.land_offset * fmin(so, sf);
        }
        out[i] = (land - with_channels(i, bank_lowering(i, t_f), channels_on_land(i, land, t_f, c)))
            as f32;
    }
    out
}

/// Wasm entry: water stages on a grid of `width` samples a row (any height). Fields as WaterStageFields in stage.ts (correction and bathymetry
/// optional), settings as WaterStageSettings, `table` = profileTable() (4 × 256)
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn apply_water_stage(
    heights: &[f32],
    width: usize,
    mask: &[u8],
    sdf: &[f32],
    to_ocean: &[f32],
    to_fresh: &[f32],
    estuary: &[f32],
    thin_dist: &[f32],
    thin_half: &[f32],
    line_dist: &[f32],
    channel_estuary: &[f32],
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
        channel_estuary,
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
        thin_water,
        water_lines,
        line_width,
        spacing,
    };
    apply(heights, &f, &s, table, width)
}
