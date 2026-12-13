import { getExtentInWorldCoords } from '~/utils/getExtent'

/** Sample positions of the output grid (ADR 0008) */
export type SamplingMode = 'vertex' | 'cell-center'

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

export const WORLD_TILE_SIZE = 512

export const createSampleGrid = (input: SampleGridInput): SampleGrid => {
  const n = Math.min(input.previewResolution, input.outputResolution)
  const lengthM = input.sizeKm * 1000
  const spacing = input.sampling === 'vertex' ? lengthM / (n - 1) : lengthM / n
  const padding = Math.ceil(input.paddingMeters / spacing)

  // Geodesic side length of the range in world pixels (turf.buffer inside)
  const extent = getExtentInWorldCoords(input.lng, input.lat, input.sizeKm, 0, WORLD_TILE_SIZE)
  const sideWorldPx = extent.topright.x - extent.topleft.x

  return {
    lng: input.lng,
    lat: input.lat,
    sizeKm: input.sizeKm,
    angle: input.angle,
    sampling: input.sampling,
    n,
    padding,
    side: n + 2 * padding,
    spacing,
    centerX: extent.centerX,
    centerY: extent.centerY,
    worldPxPerMeter: sideWorldPx / lengthM,
  }
}

/**
 * Affine map from sample grid indices (i, j) to world pixels at zoom z.
 * The offset of index i from the center is (i - padding - (n - 1) / 2) * spacing for both sampling modes:
 * vertex x_i = i * L / (n - 1) - L / 2, cell-center x_i = (i + 0.5) * L / n - L / 2.
 * Rotation is clockwise-positive and sampled with -angle (same convention as Ver2).
 */
export const gridToWorld = (grid: SampleGrid, zoom: number) => {
  const scale = grid.spacing * grid.worldPxPerMeter * 2 ** zoom // world px (zoom z) per grid px
  const theta = -grid.angle * Math.PI / 180
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)
  const half = (grid.n - 1) / 2 + grid.padding
  const cx = grid.centerX * 2 ** zoom
  const cy = grid.centerY * 2 ** zoom
  return {
    scale,
    /** World pixel coordinates (continuous; DEM pixel j covers [j, j + 1)) */
    map: (i: number, j: number) => {
      const dx = i - half
      const dy = j - half
      return {
        x: cx + scale * (cos * dx + sin * dy),
        y: cy + scale * (cos * dy - sin * dx),
      }
    },
  }
}

/**
 * When the required zoom exceeds an integer by less than this, take the lower zoom and upsample slightly
 * (at most 2^0.05 ≈ 1.035x). Saves about 3/4 of the tiles for a negligible loss of detail (user decision 2026-12-04).
 */
const ZOOM_FLOOR_THRESHOLD = 0.05

/**
 * Zoom at which the source pixels are exactly as fine as the grid pixels (fractional, no cap): the zoom the grid's
 * resolution and size call for
 */
export const effectiveZoom = (grid: SampleGrid) => Math.log2(1 / (grid.spacing * grid.worldPxPerMeter))

/**
 * Zoom to fetch, capped by the source.
 * Normally the smallest zoom whose source pixels are at least as fine as the grid pixels (the required zoom rounded up);
 * the lower zoom is used when the fractional part is below ZOOM_FLOOR_THRESHOLD.
 */
export const requiredZoom = (grid: SampleGrid, maxZoom: number, minZoom = 0) => {
  const exact = effectiveZoom(grid)
  const floor = Math.floor(exact)
  const z = exact - floor < ZOOM_FLOOR_THRESHOLD ? floor : Math.ceil(exact)
  return Math.min(Math.max(z, minZoom), maxZoom)
}

/**
 * Bicubic kernel radius in source pixels for a given scale (source px per grid px).
 * When downscaling (scale > 1) the kernel is widened by the scale to avoid aliasing.
 */
export const kernelRadius = (scale: number) => 2 * Math.max(scale, 1)

/**
 * Index of local sample i (axis x or y) in the whole output grid's core, and the whole grid's n.
 * Integer arithmetic, so chunks and the undivided grid agree exactly
 */
export const globalIndex = (grid: SampleGrid, i: number, axis: 'x' | 'y') => {
  const shift = grid.origin ? (axis === 'x' ? grid.origin.i : grid.origin.j) : 0
  return i - grid.padding + shift
}

export const globalN = (grid: SampleGrid) => grid.origin?.n ?? grid.n

/**
 * Grid of one DL chunk (ADR 0009): `core` samples per side starting at core index (i0, j0) of `whole`, with the
 * whole grid's spacing, rotation, scale and padding. The center moves along the rotated axes, so the chunk samples
 * the same world positions as the undivided grid
 */
export const chunkGrid = (whole: SampleGrid, i0: number, j0: number, core: number): SampleGrid => {
  const toWorld = gridToWorld(whole, 0)
  const c = toWorld.map(whole.padding + i0 + (core - 1) / 2, whole.padding + j0 + (core - 1) / 2)
  return {
    ...whole,
    n: core,
    side: core + 2 * whole.padding,
    centerX: c.x,
    centerY: c.y,
    origin: { i: i0, j: j0, n: whole.n },
  }
}
