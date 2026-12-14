// The sample grid and the rasters on it (ADR 0008, ADR 0017)

/** Sample positions of the output grid (ADR 0008) */
export const SAMPLING_MODES = ['vertex', 'cell-center'] as const
export type SamplingMode = typeof SAMPLING_MODES[number]

/** Parameters of the Oversampling by Gradient-Based Subdivision (ADR 0011; the method: core/grid/gbs.ts) */
export interface GbsParams {
  /** Subdivision steps: 0 (Off), 1 (x2), 2 (x4), 3 (x8) */
  steps: number
  /** % of tri the corner may leave the range of the extrapolations */
  margin: number
  /** % of tri added as noise at the first step */
  enhance: number
  /** % the noise decreases per step */
  damping: number
}

export interface Mosaic {
  data: Float32Array
  width: number
  height: number
  /** World pixel (zoom z) of mosaic pixel (0, 0)'s top-left corner */
  originX: number
  originY: number
  zoom: number
  /**
   * Sub-pixel position of the values (pixels of this zoom, both axes): pixel j stands for world j + 0.5 + shift
   * (the source's levelShift; doubled by each GBS step). Absent: 0
   */
  shift?: number
}

/**
 * A tile of the mosaic written from an ancestor (writeFromAncestor): tile x, y, its column / row in the mosaic and the
 * ancestor's depth (absent: 1, the parent)
 */
export interface ParentFilledTile {
  x: number
  y: number
  col: number
  row: number
  depth?: number
}

export interface SampleGridInput {
  lng: number
  lat: number
  /** World side length of the output range (km) */
  sizeKm: number
  /** Clockwise rotation (deg) */
  angle: number
  outputResolution: number
  previewResolution: number
  sampling: SamplingMode
  /** Padding distance H (m), the sum of the stages' maximum influence radii (ADR 0017 §3) */
  paddingMeters: number
}

/**
 * Definition of the sample grid (ADR 0017 §2).
 * Shared by every later stage (distance field, water mask, depth correction).
 */
export interface SampleGrid {
  lng: number
  lat: number
  sizeKm: number
  angle: number
  sampling: SamplingMode
  /** Inner side (px) = min(preview resolution, output resolution) */
  n: number
  /** Padding on each side (px) */
  padding: number
  /** Full side (px) = n + 2 * padding */
  side: number
  /** Sample spacing (m/px) */
  spacing: number
  /** Center of the range in z0 world pixels (512 px per tile) */
  centerX: number
  centerY: number
  /** z0 world pixels per meter at this location */
  worldPxPerMeter: number
  /**
   * DL chunks only (ADR 0009): the chunk's core index 0 is sample (i, j) of the whole output grid with n samples per
   * side. Stages that depend on the position in the whole range (Noise, area depth correction) use it, so that a
   * chunk gives exactly the values of the undivided grid. Absent for the preview and the undivided grid
   */
  origin?: { i: number, j: number, n: number }
}
