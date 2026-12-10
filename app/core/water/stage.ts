/**
 * Water stages per sample (ADR 0005 §22–§26, ADR 0006, ADR 0007; pipeline stages "Seabed & Depth" and
 * "Water Area Slope"). Reference implementation on the CPU of `stagedSample` in app/core/preview/shaders.ts;
 * wasm/pipeline_lib/src/water.rs follows it operation by operation. Keep the three in step.
 *
 * Stage "Seabed & Depth": target depths T_fresh = max(depthFresh + C, 0) and
 * T_ocean = max((bathymetry ? max(−B, 0) : depthOcean) + C, 0), C = area depth correction.
 * Stage "Water Area Slope": ocean h = −T_o × P_ow(−d / W_o); fresh water (estuary blend, §24)
 * h = DEM × s − max(mix(Δ_o, Δ_f, s), thin, line), s = smoothstep(d_m / W_o); land
 * h = DEM + F × min(P_ol(toOcean / Wl_o), P_fl(toFresh / Wl_f)) − max(thin, line); unknown water keeps the DEM.
 * GLSL helpers are written out: mix(a, b, t) = a(1 − t) + bt, smoothstep(e0, e1, x) with the clamped Hermite.
 */
import { PROFILE_LUT_SIZE, type WaterProfile } from './profile'
import { THIN_CORE_PX, THIN_FADE_START_PX, THIN_FALLOFF_PX, THIN_MAX_WIDTH_PX } from './thin'

/** Parameters of the two water stages as edited on the Modify tab and kept in the project (ADR 0005 §22). Lengths in m */
export interface WaterStageParams {
  depthOcean: number
  depthFresh: number
  ocean: WaterProfile
  fresh: WaterProfile
  /** Land offset F, common to ocean and fresh water */
  landOffset: number
}

export interface WaterStageFields {
  /** Water mask: bit 0 ocean, bit 1 fresh water, bit 2 unknown */
  mask: Uint8Array
  /** Signed distance to the shoreline (m, land +) */
  sdf: Float32Array
  toOcean: Float32Array
  toFresh: Float32Array
  /** Estuary distance d_m (m) */
  estuary: Float32Array
  thinDist: Float32Array
  thinHalf: Float32Array
  lineDist: Float32Array
  /** Area depth correction C (m) on the grid, or null */
  correction: Float32Array | null
  /** Seabed B (m, ≤ 0) on the grid, or null */
  bathymetry: Float32Array | null
}

export interface WaterStageSettings {
  depthOcean: number
  depthFresh: number
  /** Band widths (m) */
  widthOcean: number
  widthFresh: number
  landWidthOcean: number
  landWidthFresh: number
  landOffset: number
  useBathymetry: boolean
  thinWater: boolean
  waterLines: boolean
  lineWidth: number
  /** Sample spacing (m) */
  spacing: number
}

const mix = (a: number, b: number, t: number) => a * (1 - t) + b * t

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1)
  return t * t * (3 - 2 * t)
}

/** Profile row (0 ocean water, 1 ocean land, 2 fresh water, 3 fresh land) at t, linear between table entries */
export const profileAt = (table: Float32Array, row: number, t: number) => {
  const x = Math.min(Math.max(t, 0), 1) * (PROFILE_LUT_SIZE - 1)
  const k = Math.min(Math.floor(x), PROFILE_LUT_SIZE - 2)
  const base = row * PROFILE_LUT_SIZE
  return mix(table[base + k]!, table[base + k + 1]!, x - k)
}

/** Heights after the water stages, per sample (side² grid) */
export const applyWaterStage = (heights: Float32Array, f: WaterStageFields, s: WaterStageSettings, table: Float32Array): Float32Array => {
  const out = new Float32Array(heights.length)
  const sp = s.spacing
  const estuaryWeight = (dm: number) => (s.widthOcean > 0 ? smoothstep(0, 1, dm / s.widthOcean) : 1)
  const thinLower = (i: number, tF: number) => {
    if (!s.thinWater) return 0
    const dist = f.thinDist[i]!
    if (dist >= 1e5) return 0
    const hw = f.thinHalf[i]!
    const core = Math.max(THIN_CORE_PX * sp, hw)
    const k = 1 - smoothstep(core, core + THIN_FALLOFF_PX * sp, dist)
    const fade = 1 - smoothstep(THIN_FADE_START_PX, THIN_MAX_WIDTH_PX, 2 * hw / sp)
    const p = s.widthFresh > 0 ? profileAt(table, 2, hw / s.widthFresh) : 1
    return tF * p * k * fade
  }
  const lineLower = (i: number, tF: number) => {
    if (!s.waterLines) return 0
    const dist = f.lineDist[i]!
    if (dist >= 1e5) return 0
    const hw = 0.5 * s.lineWidth
    const core = Math.max(THIN_CORE_PX * sp, hw)
    const k = 1 - smoothstep(core, core + THIN_FALLOFF_PX * sp, dist)
    const p = s.widthFresh > 0 ? profileAt(table, 2, hw / s.widthFresh) : 1
    return tF * p * k
  }
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i]!
    const m = f.mask[i]!
    const d = f.sdf[i]!
    const c = f.correction ? f.correction[i]! : 0
    const tF = Math.max(s.depthFresh + c, 0)
    if ((m & 3) !== 0) {
      const ocean = (m & 1) !== 0
      const tO = Math.max((s.useBathymetry && f.bathymetry ? Math.max(-f.bathymetry[i]!, 0) : s.depthOcean) + c, 0)
      const dO = tO * (s.widthOcean > 0 ? profileAt(table, 0, -d / s.widthOcean) : 1)
      const dF = tF * (s.widthFresh > 0 ? profileAt(table, 2, -d / s.widthFresh) : 1)
      if (ocean) {
        out[i] = -dO
        continue
      }
      const w = estuaryWeight(f.estuary[i]!)
      out[i] = h * w - Math.max(mix(dO, dF, w), Math.max(thinLower(i, tF), lineLower(i, tF)))
      continue
    }
    if ((m & 4) !== 0) {
      out[i] = h
      continue
    }
    let land = h
    if (s.landOffset !== 0) {
      const so = s.landWidthOcean > 0 ? profileAt(table, 1, f.toOcean[i]! / s.landWidthOcean) : 1
      const sf = s.landWidthFresh > 0 ? profileAt(table, 3, f.toFresh[i]! / s.landWidthFresh) : 1
      land += s.landOffset * Math.min(so, sf)
    }
    out[i] = land - Math.max(thinLower(i, tF), lineLower(i, tF))
  }
  return out
}
