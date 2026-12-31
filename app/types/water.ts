// Water: the water mask and its distance fields, the shore profiles, the depth correction and the seabed detail

import type { Pt } from './geometry'
import type { RasterSize } from './grid'

/** Seabed detail, one choice per item, None included (user decision 2026-12-09: no separate on / off switch) */
export const SEABED_DETAIL_LEVELS = ['none', 'low', 'medium', 'high'] as const
export type SeabedDetailLevel = typeof SEABED_DETAIL_LEVELS[number]

/** The points and their range before a Preview moves them, to put back when that Preview is cancelled or fails */
export interface StagesRangeState {
  points: DepthPoint[]
  selected: number[]
  range: PointRange | undefined
  version: number
}

export interface DepthPoint {
  x: number
  y: number
  /** Correction (m), 0..DEPTH_CORRECTION_LIMIT, deeper only */
  depth: number
}

/** What the points depend on: the map range (ADR 0007 §3 / §4) */
export interface PointRange {
  lng: number
  lat: number
  sizeKm: number
  heightKm: number
  /** Clockwise rotation (deg), same as SampleGrid.angle */
  angle: number
}

/**
 * Distance fields from the water type mask and the polygon edges (ADR 0005 §16 / §18 / §22).
 *
 * Exact version (§18):
 * 1. Shoreline segments: polygon edges with water on one side and land on the other (shared edges,
 *    river mouths and tile cuts have water on both sides and drop out)
 * 2. Seeds: samples next to the other class. Each seed takes its nearest shoreline segment
 * 3. The nearest seed of every sample is found with a distance transform that also returns the seed,
 *    and the distance is measured to that seed's segment (perpendicular to the shoreline, round at corners)
 * 4. A refinement pass also tries the segments of the 8 neighbors
 * Samples without a usable segment fall back to the binary-mask distance (shoreline halfway between samples).
 * Computed by wasm/pipeline_lib/src/water_fields.rs (buildWaterFieldsWasm in core/water/distanceWasm.ts)
 */
export interface WaterFields {
  /** Signed distance to the shoreline (m): land +, water − (union of ocean and fresh water) */
  sdf: Float32Array
  /**
   * Distance to ocean (m); 0 on ocean samples, 1e6 m without ocean.
   * Exact on land (land side of ocean slopes); binary on fresh water
   */
  toOcean: Float32Array
  /** Distance to fresh water (m); same as toOcean with the classes swapped */
  toFresh: Float32Array
}

/** One shape and one surface for all fresh water (core/water/level.ts) */
export interface WaterLevelFields {
  /** Signed distance (m) to the edge of the fresh water, negative inside, half a sample beyond the mapped shoreline; 1e6 m away from it */
  shape: Float32Array
  /** Height (m) of the surface, also beside the water, before it is pulled to the sea level at a mouth; 1e6 m where none is known */
  level: Float32Array
  /** Way through the water to the sea (m); 1e6 m without one */
  path: Float32Array
  /** Half width (m) of the water; less than a sample only where it is narrower than the grid */
  half: Float32Array
}

/** What of the narrow water counts as fresh water: the settings the shape and the surface are made with */
export interface WaterLevelOptions {
  /** Water narrower than the grid */
  thinWater: boolean
  waterLines: boolean
  /** Of the water lines (m) */
  lineWidth: number
}

/** WaterLevelFields as the preview's texture holds them: shape, level, path and half of a sample one after the other */
export interface PackedWaterLevel {
  options: WaterLevelOptions
  data: Float32Array
}

/** The surface and the way to the sea of the last Preview, for its DL: water far away decides them, which a chunk does not see */
export interface WaterLevelGrid {
  level: Float32Array
  path: Float32Array
  width: number
  height: number
  /** m */
  spacing: number
  /** The middle of the area in samples of this grid */
  centerX: number
  centerY: number
}

/** Rows of the fields the surface is worked out from (m) */
export interface WaterLevelRows {
  mask: Uint8Array
  /** The DEM before the effects */
  heights: Float32Array
  sdf: Float32Array
  toOcean: Float32Array
  toFresh: Float32Array
  thinDist: Float32Array
  thinHalf: Float32Array
}

/** All of what the surface is worked out from */
export interface WaterLevelInput {
  mask: Uint8Array
  /** The DEM before the effects */
  heights: Float32Array
  fields: Pick<WaterFields, 'sdf' | 'toOcean' | 'toFresh'>
  thin: { thinDist: Float32Array, thinHalf: Float32Array }
  /** Waterway lines, x0, y0, x1, y1 per piece (grid coordinates) */
  lines: Float32Array
  options: WaterLevelOptions
  /** m */
  seaLevel: number
}

/** The same without the fields, when these are handed over in parts */
export interface WaterLevelSetup {
  size: RasterSize
  /** m */
  spacing: number
  lines: Float32Array
  options: WaterLevelOptions
  seaLevel: number
}

export interface WaterMesh {
  /** x, y per vertex (grid coordinates) */
  positions: Float32Array
  /** Mask bit per vertex (1 = ocean, 2 = fresh water) */
  types: Uint8Array
  indices: Uint32Array
}

/** The strip that carries the fresh water surface on into the banks (shoreStrip.ts), as the arrays of its geometry */
export interface ShoreStrip {
  /** x, y = grid coordinates, z = 1 on land, 0 in the water */
  positions: Float32Array
  /** The water sample whose level each vertex takes */
  banks: Float32Array
  /** 1 sea, 2 fresh water */
  types: Float32Array
  indices: Uint32Array
}

/**
 * What the preview's water surface needs of the water and the preview DEM together (waterSurface.ts): made in the fetch
 * worker next to the water fields, or in the viewer when they come without it
 */
export interface WaterSurfaceData {
  /** The water polygons, cut where the terrain under them is not level */
  mesh: WaterMesh
  shore?: ShoreStrip
}

export interface ProfilePoint {
  x: number
  y: number
}

/** Profile of one water type (ocean or fresh water) */
export interface WaterProfile {
  /** Water side band width (m) */
  waterWidth: number
  /** Land side band width (m) */
  landWidth: number
  /** Interior control points of each side (ends are fixed) */
  water: ProfilePoint[]
  land: ProfilePoint[]
}

export interface WaterFeature {
  properties: Record<string, unknown>
  /** Rings in tile coordinates (0 .. extent) */
  rings: Pt[][]
}

/**
 * Water class -> mask bit (OpenMapTiles `water` layer).
 * Returns 0 for features that are not dug (swimming pools, tunnels, intermittent water; ADR 0005 §16).
 */
/** Waterway classes that can be drawn as water lines (OpenMapTiles `waterway` layer) */
export type WaterwayClass = 'river' | 'canal' | 'stream' | 'drain' | 'ditch'

/** The fields on a grid (size² over the map range, or a preview / chunk grid) */
export interface SeabedDetailFields {
  /** null: not built (Gullies None) */
  gullies: Float32Array | null
  /** null: not built (Noise None) */
  noise: Float32Array | null
}

/** Weights of the fields: the gully strength and the noise amplitude (m) */
export interface SeabedDetailWeights {
  gullies: number
  noise: number
}

/** Which fields to build: only the items that are not None (the gullies take a few seconds) */
export interface SeabedDetailNeed {
  gullies: boolean
  noise: boolean
}

/*
 * Water stages per sample (ADR 0005 §22–§32, ADR 0006, ADR 0007; pipeline stages "Seabed & Depth" and
 * "Water Area Slope"): parameters, fields and settings. The stages run in `stagedSample` of
 * app/core/preview/shaders.ts and in wasm/pipeline_lib/src/water.rs, operation by operation the same. Keep the two
 * in step.
 *
 * Stage "Seabed & Depth": target depths T_fresh = max(depthFresh + C, 0) and
 * T_ocean = max((bathymetry ? max(L − B, depthOcean) : depthOcean) + C, 0), C = area depth correction, L = sea level.
 * Stage "Water Area Slope" (ADR 0005 §32): ocean h = L − T_o × P_ow(−d / W_o); fresh water has one surface W
 * (WaterLevelFields), pulled to L over W_o on its way to the sea: the bed is W − T_f × P_fw, the bank goes from W to the land;
 * land h = DEM + F × min(P_ol(toOcean / Wl_o), P_fl(shape / Wl_f)); unknown water keeps the DEM.
 */

/** Parameters of the two water stages as edited on the Modify tab and kept in the project (ADR 0005 §22). Lengths in m */
export interface WaterStageParams {
  /** Ocean depth; with the bathymetry, the least depth of the seabed (ADR 0006 §7) */
  depthOcean: number
  depthFresh: number
  ocean: WaterProfile
  fresh: WaterProfile
  /** Land offset F, common to ocean and fresh water */
  landOffset: number
}

export interface WaterStageFields extends WaterLevelFields {
  /** Water mask: bit 0 ocean, bit 1 fresh water, bit 2 unknown */
  mask: Uint8Array
  /** Signed distance to the shoreline (m, land +) */
  sdf: Float32Array
  toOcean: Float32Array
  /** Area depth correction C (m) on the grid, or null */
  correction: Float32Array | null
  /** Seabed B (m, ≤ 0) on the grid, or null */
  bathymetry: Float32Array | null
}

export interface WaterStageSettings {
  /** Height of the sea (m; core/water/seaLevel.ts): 0, or lower for an inland sea */
  seaLevel: number
  depthOcean: number
  depthFresh: number
  /** Band widths (m) */
  widthOcean: number
  widthFresh: number
  landWidthOcean: number
  landWidthFresh: number
  landOffset: number
  useBathymetry: boolean
  /** Sample spacing (m) */
  spacing: number
}

/** The two sides of a shore profile: down into the water and up onto the land */
export type ProfileSide = 'water' | 'land'

/** Presets of the shore profile (core/water/profile.ts PROFILE_PRESETS has their points), in the order of the menu */
export const PROFILE_PRESET_NAMES = ['linear', 'sine', 'cubic', 'quint', 'concave', 'convex'] as const
export type ProfilePreset = typeof PROFILE_PRESET_NAMES[number]

/**
 * Nodes of a coarse grid over the map range: node k of an axis is at k / (n − 1) of the range, or the nodes span
 * `span` times the range around its center (the seabed detail on a rectangle, whose nodes keep one spacing)
 */
export interface CoarseNodes {
  nx: number
  ny: number
  spanX: number
  spanY: number
}
