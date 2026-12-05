import type { RasterDemSource, RasterDemSourceId, SourceAuth, SourceKeys, VectorWaterSource } from './types'

/**
 * MapTiler terrain-rgb-v2 level positions (ADR 0011; dev panel Zoom alignment, 2026-12-05). Step = shift of a level
 * relative to the next finer one's half, in pixels of the level; mean of three regions:
 * z13 −0.246 / −0.237 / −0.244, z12 +0.263 / +0.265 / +0.258 (z13 and z14 seem upsampled from z12),
 * z11 −0.252 / −0.270 / −0.256, z10 −0.254 / −0.298 / −0.262, z9 −0.260 / −0.319 / −0.276,
 * z8 −0.277 / −0.313 / −0.299, z7 −0.298 / −0.300 / −0.317, z6 −0.310 / −0.309 / −0.322.
 * The resulting shifts agree with each region within ±0.02 down to z11 and ±0.05 below (z5 could not be fitted;
 * z6's step is used)
 */
const MAPTILER_LEVEL_STEPS: Record<number, number> = {
  13: -0.242,
  12: 0.262,
  11: -0.259,
  10: -0.271,
  9: -0.285,
  8: -0.296,
  7: -0.305,
  6: -0.314,
}

/**
 * MapTiler Ocean (ocean-rgb) level positions relative to z7, measured the same way (one sea region, 2026-12-06;
 * mean of x and y): z6 −0.268, z5 −0.269, z4 −0.278, z3 −0.291, z2 −0.291, z1 −0.302, z0 −0.290. The fit is reliable
 * at z6 / z5 (rms 15.7 → 5.5 m, 16.8 → 6.7 m); the lower levels follow the same trend
 */
const MAPTILER_OCEAN_LEVEL_STEPS: Record<number, number> = {
  6: -0.268,
  5: -0.269,
  4: -0.278,
  3: -0.291,
  2: -0.291,
  1: -0.302,
  0: -0.29,
}

/** s(maxZoom) = 0, s(z) = step(z) + s(z + 1) / 2; below the table the lowest step is repeated */
const levelShiftFromSteps = (steps: Record<number, number>, maxZoom: number) => {
  const lowest = steps[Math.min(...Object.keys(steps).map(Number))]!
  return (zoom: number) => {
    let s = 0
    for (let z = maxZoom - 1; z >= zoom; z--) s = (steps[z] ?? lowest) + s / 2
    return s
  }
}

const maptilerLevelShift = levelShiftFromSteps(MAPTILER_LEVEL_STEPS, 14)

export const rasterDemSources: Record<Exclude<RasterDemSourceId, 'mapterhorn'>, RasterDemSource> = {
  'maptiler': {
    id: 'maptiler',
    role: 'terrain',
    label: 'MapTiler',
    encoding: 'terrain-rgb',
    format: 'webp',
    tileSize: 512,
    minZoom: 0,
    maxZoom: 14,
    auth: 'maptiler',
    url: (z, x, y, key) => `https://api.maptiler.com/tiles/terrain-rgb-v2/${z}/${x}/${y}.webp?key=${key}`,
    concurrency: 8,
    attribution: '© MapTiler © OpenStreetMap contributors',
    levelShift: maptilerLevelShift,
  },
  'mapbox': {
    id: 'mapbox',
    role: 'terrain',
    label: 'Mapbox',
    encoding: 'terrain-rgb',
    format: 'png',
    tileSize: 512,
    minZoom: 0,
    // TODO: confirm the max zoom of terrain-dem-v1 in the official docs (ADR 0018)
    maxZoom: 14,
    auth: 'mapbox',
    url: (z, x, y, key) => `https://api.mapbox.com/v4/mapbox.mapbox-terrain-dem-v1/${z}/${x}/${y}@2x.pngraw?access_token=${key}`,
    // No levelShift: the levels are 2 × 2 averages of each other (shift 0.000 for z13…z5, measured 2026-12-05)
    concurrency: 8,
    attribution: '© Mapbox © OpenStreetMap contributors',
  },
  'maptiler-ocean': {
    id: 'maptiler-ocean',
    role: 'bathymetry',
    label: 'MapTiler Ocean',
    encoding: 'terrain-rgb',
    format: 'webp',
    tileSize: 512,
    minZoom: 0,
    maxZoom: 7,
    auth: 'maptiler',
    url: (z, x, y, key) => `https://api.maptiler.com/tiles/ocean-rgb/${z}/${x}/${y}.webp?key=${key}`,
    concurrency: 8,
    attribution: '© MapTiler',
    levelShift: levelShiftFromSteps(MAPTILER_OCEAN_LEVEL_STEPS, 7),
  },
}

export type AvailableSourceId = keyof typeof rasterDemSources

/**
 * Water polygons: MapTiler vector tiles (OpenMapTiles schema, same as Ver2). Ocean / fresh water by `class`
 * (user decision 2026-12-04; a class-independent classification is added with Mapbox water support).
 */
export const waterVectorSource: VectorWaterSource = {
  id: 'maptiler-vector',
  label: 'MapTiler (vector)',
  minZoom: 0,
  // TODO: confirm the max zoom of tiles/v3 in the TileJSON
  maxZoom: 14,
  auth: 'maptiler',
  url: (z, x, y, key) => `https://api.maptiler.com/tiles/v3/${z}/${x}/${y}.pbf?key=${key}`,
  concurrency: 8,
  attribution: '© MapTiler © OpenStreetMap contributors',
}

export const getSource = (id: AvailableSourceId): RasterDemSource => rasterDemSources[id]

export const getSourceKey = (source: { auth: SourceAuth }, keys: SourceKeys): string => {
  switch (source.auth) {
    case 'maptiler':
      return keys.maptiler ?? ''
    case 'mapbox':
      return keys.mapbox ?? ''
    default:
      return ''
  }
}

/** Mask API keys in a URL before it goes into a log or an error message. */
export const maskUrl = (url: string): string =>
  url.replace(/(key|access_token)=[^&]+/g, '$1=***')
