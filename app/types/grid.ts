// The sample grid and the rasters on it (ADR 0008, ADR 0017)

/** Sample positions of the output grid (ADR 0008) */
export const SAMPLING_MODES = ['vertex', 'cell-center'] as const
export type SamplingMode = typeof SAMPLING_MODES[number]

/** Interpolation of the terrain onto the output grid (ADR 0031), in the order of the menu */
export const INTERPOLATIONS = ['bilinear', 'mitchell', 'catmull-rom', 'lanczos'] as const
export type Interpolation = typeof INTERPOLATIONS[number]
/** Kernels of the resampling: the B-spline is the bathymetry's (ADR 0006) */
export type ResampleKernel = Interpolation | 'b-spline'

/** Parameters of the Gradient-Based Subdivision (ADR 0011; the method: core/grid/gbs.ts) */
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

/** Lowest Fetch zoom setting (zooms below the one to fetch otherwise) */
export const FETCH_ZOOM_OFFSET_MIN = -3
/** Most Upsampling steps (x8) */
export const UPSAMPLING_STEPS_MAX = 3

/** Fetch zoom and Upsampling (ADR 0029): `steps` are those asked for, fewer when they would pass the target (core/grid/zoom.ts) */
export interface Upsampling extends GbsParams {
  /** Zooms below the one to fetch otherwise: 0 to FETCH_ZOOM_OFFSET_MIN */
  fetchZoomOffset: number
}

/** Terrain zooms of a grid (core/grid/zoom.ts) */
export interface TerrainZoom {
  /** The zoom the grid needs, whatever the source has */
  target: number
  /** The zoom of the tiles */
  fetched: number
  /** Where Upsampling ends, from the fetched zoom up; equal to it without Upsampling */
  reached: number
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
  /** The heights are rounded to multiples of this (m; the source's heightStep). Absent: no terraces to take out */
  heightStep?: number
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
  /** World width of the output range (km); the height follows from the pixel counts (heightKmOf) */
  sizeKm: number
  /** Clockwise rotation (deg) */
  angle: number
  /** Output width (px) */
  outputResolution: number
  /** Output height (px) */
  outputResolutionH: number
  /** Longest side of the grid (px): a larger output is sampled coarser */
  previewResolution: number
  sampling: SamplingMode
  /** Padding distance H (m), the sum of the stages' maximum influence radii (ADR 0017 §3) */
  paddingMeters: number
}

/** Width and height of a raster (px) */
export interface RasterSize {
  width: number
  height: number
}

/**
 * Definition of the sample grid (ADR 0017 §2): a rectangle of samples with one spacing on both axes.
 * Shared by every later stage (distance field, water mask, depth correction).
 */
export interface SampleGrid extends RasterSize {
  lng: number
  lat: number
  /** Width and height of the range (km) */
  sizeKm: number
  heightKm: number
  angle: number
  sampling: SamplingMode
  /** Inner width and height (px): the output's, or less with the longer side at the preview resolution */
  nx: number
  ny: number
  /** Padding on each side (px) */
  padding: number
  /** Full width (px) = nx + 2 * padding */
  width: number
  /** Full height (px) = ny + 2 * padding */
  height: number
  /** Sample spacing (m/px) */
  spacing: number
  /** Center of the range in z0 world pixels (512 px per tile) */
  centerX: number
  centerY: number
  /** z0 world pixels per meter at this location */
  worldPxPerMeter: number
  /**
   * DL chunks only (ADR 0009): the chunk's core index 0 is sample (i, j) of the whole output grid with nx × ny
   * samples. Stages that depend on the position in the whole range (Noise, area depth correction) use it, so that a
   * chunk gives exactly the values of the undivided grid. Absent for the preview and the undivided grid
   */
  origin?: { i: number, j: number, nx: number, ny: number }
}
