/**
 * Water stages per sample (ADR 0005 §22–§26, ADR 0006, ADR 0007; pipeline stages "Seabed & Depth" and
 * "Water Area Slope"): parameters, fields and settings. The stages run in `stagedSample` of
 * app/core/preview/shaders.ts and in wasm/pipeline_lib/src/water.rs, operation by operation the same. Keep the two
 * in step.
 *
 * Stage "Seabed & Depth": target depths T_fresh = max(depthFresh + C, 0) and
 * T_ocean = max((bathymetry ? max(−B, 0) : depthOcean) + C, 0), C = area depth correction.
 * Stage "Water Area Slope": ocean h = −T_o × P_ow(−d / W_o); fresh water (estuary blend, §24)
 * h = DEM × s − max(mix(Δ_o, Δ_f, s), thin, line), s = smoothstep(d_m / W_o); land
 * h = DEM + F × min(P_ol(toOcean / Wl_o), P_fl(toFresh / Wl_f)) − max(thin, line); unknown water keeps the DEM.
 */
import type { WaterProfile } from './profile'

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
