import { areaInWorldCoords, heightKmOf, intervalsOf } from '~/utils/areaShape'
import type { ResampleKernel, SampleGrid, SampleGridInput } from '~/types/grid'

export const WORLD_TILE_SIZE = 512

/**
 * Samples and spacing of a grid. The longer side takes the preview resolution when the output is larger; the shorter
 * side is rounded to whole samples at the same spacing (its edges may then lie up to half a preview sample off; the
 * output itself is exact), so the spacing is one value for both axes
 */
const samplesOf = (input: SampleGridInput, heightKm: number) => {
  const { outputResolution: outX, outputResolutionH: outY, previewResolution, sampling } = input
  const lengthM = input.sizeKm * 1000
  const long = Math.max(outX, outY)
  if (previewResolution >= long) return { nx: outX, ny: outY, spacing: lengthM / intervalsOf(outX, sampling) }
  const spacing = (outX === long ? lengthM : heightKm * 1000) / intervalsOf(previewResolution, sampling)
  const short = (km: number) => Math.max(Math.round(km * 1000 / spacing) + (sampling === 'vertex' ? 1 : 0), 2)
  return {
    nx: outX === long ? previewResolution : short(input.sizeKm),
    ny: outY === long ? previewResolution : short(heightKm),
    spacing,
  }
}

export const createSampleGrid = (input: SampleGridInput): SampleGrid => {
  const heightKm = heightKmOf(input.sizeKm, input.outputResolution, input.outputResolutionH, input.sampling)
  const { nx, ny, spacing } = samplesOf(input, heightKm)
  const padding = Math.ceil(input.paddingMeters / spacing)

  // Geodesic size of the range in world pixels (turf.buffer inside)
  const world = areaInWorldCoords(input.lng, input.lat, input.sizeKm, heightKm, WORLD_TILE_SIZE)

  return {
    lng: input.lng,
    lat: input.lat,
    sizeKm: input.sizeKm,
    heightKm,
    angle: input.angle,
    sampling: input.sampling,
    nx,
    ny,
    padding,
    width: nx + 2 * padding,
    height: ny + 2 * padding,
    spacing,
    centerX: world.centerX,
    centerY: world.centerY,
    worldPxPerMeter: world.width / (input.sizeKm * 1000),
  }
}

/**
 * Affine map from sample grid indices (i, j) to world pixels at zoom z.
 * The offset of index i from the center is (i - padding - (n - 1) / 2) * spacing for both sampling modes (n = nx or ny):
 * vertex x_i = i * L / (n - 1) - L / 2, cell-center x_i = (i + 0.5) * L / n - L / 2.
 * Rotation is clockwise-positive and sampled with -angle (same convention as Ver2).
 */
export const gridToWorld = (grid: SampleGrid, zoom: number) => {
  const scale = grid.spacing * grid.worldPxPerMeter * 2 ** zoom // world px (zoom z) per grid px
  const theta = -grid.angle * Math.PI / 180
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)
  const halfX = (grid.nx - 1) / 2 + grid.padding
  const halfY = (grid.ny - 1) / 2 + grid.padding
  const cx = grid.centerX * 2 ** zoom
  const cy = grid.centerY * 2 ** zoom
  return {
    scale,
    /** World pixel coordinates (continuous; DEM pixel j covers [j, j + 1)) */
    map: (i: number, j: number) => {
      const dx = i - halfX
      const dy = j - halfY
      return {
        x: cx + scale * (cos * dx + sin * dy),
        y: cy + scale * (cos * dy - sin * dx),
      }
    },
  }
}

/**
 * When the lower zoom needs less than this enlargement, take it instead of rounding up. Saves about 3/4 of the tiles
 * for a negligible loss of detail (user decision 2026-12-04; 105% since 2026-12-30, before that 2^0.05 ≈ 103.5%).
 */
const MAX_ENLARGEMENT = 1.05
/** The same limit as a zoom difference (≈ 0.0704) */
const ZOOM_FLOOR_THRESHOLD = Math.log2(MAX_ENLARGEMENT)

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

/** Radius of the kernels without downscaling (source px; Kernel::support in resample.rs) */
const KERNEL_SUPPORT: Record<ResampleKernel, number> = { 'bilinear': 1, 'mitchell': 2, 'catmull-rom': 2, 'b-spline': 2, 'lanczos': 3 }

/**
 * Kernel radius in source pixels for a given scale (source px per grid px).
 * When downscaling (scale > 1) the kernel is widened by the scale to avoid aliasing.
 */
export const kernelRadius = (scale: number, kernel: ResampleKernel) => KERNEL_SUPPORT[kernel] * Math.max(scale, 1)

/**
 * Index of local sample i (axis x or y) in the whole output grid's core, and the whole grid's samples along the axis.
 * Integer arithmetic, so chunks and the undivided grid agree exactly
 */
export const globalIndex = (grid: SampleGrid, i: number, axis: 'x' | 'y') => {
  const shift = grid.origin ? (axis === 'x' ? grid.origin.i : grid.origin.j) : 0
  return i - grid.padding + shift
}

export const globalN = (grid: SampleGrid, axis: 'x' | 'y') =>
  axis === 'x' ? grid.origin?.nx ?? grid.nx : grid.origin?.ny ?? grid.ny

/**
 * Grid of one DL chunk (ADR 0009): coreX × coreY samples starting at core index (i0, j0) of `whole`, with the
 * whole grid's spacing, rotation, scale and padding. The center moves along the rotated axes, so the chunk samples
 * the same world positions as the undivided grid
 */
export const chunkGrid = (whole: SampleGrid, i0: number, j0: number, coreX: number, coreY: number): SampleGrid => {
  const toWorld = gridToWorld(whole, 0)
  const c = toWorld.map(whole.padding + i0 + (coreX - 1) / 2, whole.padding + j0 + (coreY - 1) / 2)
  return {
    ...whole,
    nx: coreX,
    ny: coreY,
    width: coreX + 2 * whole.padding,
    height: coreY + 2 * whole.padding,
    centerX: c.x,
    centerY: c.y,
    origin: { i: i0, j: j0, nx: whole.nx, ny: whole.ny },
  }
}
