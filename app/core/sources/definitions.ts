import type { RasterDemSource, RasterDemSourceId, SourceAuth, SourceKeys, VectorWaterSource } from './types'
import { REGION_HEADER_RANGE, REGION_ZOOM, parseRegionMaxZoom, regionUrl } from './mapterhornRegions'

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

/**
 * Tiles an hour that the DLs of one browser may take from a keyless source run by a small provider (Mapterhorn,
 * OpenFreeMap; user decision 2026-12-13, ADR 0023). A standard CS2 DL takes about 1000 water tiles and 100–550 terrain
 * tiles, so this allows 5 or 6 of them an hour; one DL within the app's ranges takes at most about 2700 from a source
 */
export const KEYLESS_HOURLY_TILES = 6000

const rasterDemSources: Record<RasterDemSourceId, RasterDemSource> = {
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
  'mapterhorn': {
    id: 'mapterhorn',
    role: 'terrain',
    label: 'Mapterhorn',
    encoding: 'terrarium',
    format: 'webp',
    tileSize: 512,
    minZoom: 0,
    // Everywhere; regional files add z13 up to z18 (mapterhornRegions.ts, ADR 0018 §4). The pyramid is sparse: a tile
    // that adds nothing to its ancestor is not served (404, e.g. z6+ over the open sea), so holes are filled from the
    // nearest ancestor
    maxZoom: 12,
    auth: 'none',
    url: (z, x, y) => `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`,
    // A community-run service without a published rate limit (2026-12-12): starts below the keyed services and stays at
    // 8 or fewer (user decision 2026-12-12)
    concurrency: 6,
    maxConcurrency: 8,
    hourlyTileLimit: KEYLESS_HOURLY_TILES,
    sparse: true,
    attribution: '© Mapterhorn',
    regional: { zoom: REGION_ZOOM, url: regionUrl, range: REGION_HEADER_RANGE, parse: parseRegionMaxZoom, concurrency: 2 },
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
  'mapzen-ocean': {
    id: 'mapzen-ocean',
    role: 'bathymetry',
    label: 'Mapzen',
    encoding: 'terrarium',
    format: 'png',
    // Terrain Tiles on AWS Open Data: 256 px tiles, so zoom z of the 512 px world is their zoom z + 1. The seabed is
    // ETOPO1 (1 arc-minute), so zoom 7 (their 8) samples it as finely as MapTiler Ocean's z7 (comparison 2026-12-13,
    // ADR 0023). Land heights are in the tiles too; the seabed is used inside the water only (ADR 0006)
    tileSize: 256,
    minZoom: 0,
    maxZoom: 7,
    auth: 'none',
    url: (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z + 1}/${x}/${y}.png`,
    // Hosted by AWS (no published rate limit); same initial value as the other sources
    concurrency: 8,
    attribution: '© Mapzen, ETOPO1 (NOAA)',
    // No levelShift (measured 2026-12-13, 7 sea regions, ADR 0011 method): z6 sits on z7 within ±0.025 px and a
    // correction leaves the rms as it is. From z5 down the levels are offset by 0.03–0.48 px away from 0° longitude /
    // 0° latitude (the sign follows the hemisphere), which a levelShift per zoom cannot express; the seabed is fetched
    // at z7 except for a few dozen px over the largest areas
  },
}

export type AvailableSourceId = keyof typeof rasterDemSources

/** The seabed sources a project can choose (Area.bathymetry other than 'none'), by their source id */
export const BATHYMETRY_SOURCES = { mapzen: 'mapzen-ocean', maptiler: 'maptiler-ocean' } as const
export type BathymetrySourceId = typeof BATHYMETRY_SOURCES[keyof typeof BATHYMETRY_SOURCES]
/**
 * The terrain source a Preview uses for a choice: one whose key is missing (its option is disabled, but a loaded
 * project may hold it) gives way to Mapterhorn, which needs none. The panel shows the same
 */
export const usableDemSource = (choice: 'mapterhorn' | 'maptiler' | 'mapbox', keys: SourceKeys): 'mapterhorn' | 'maptiler' | 'mapbox' =>
  choice !== 'mapterhorn' && !getSourceKey(rasterDemSources[choice], keys) ? 'mapterhorn' : choice

/** The Bathymetry a Preview uses for a choice: MapTiler without its key gives way to None (as usableDemSource) */
export const usableBathymetry = (choice: 'none' | keyof typeof BATHYMETRY_SOURCES, keys: SourceKeys): 'none' | keyof typeof BATHYMETRY_SOURCES =>
  choice === 'maptiler' && !keys.maptiler ? 'none' : choice

/** The seabed source of a Bathymetry choice; null for none */
export const bathymetrySourceOf = (choice: 'none' | keyof typeof BATHYMETRY_SOURCES): BathymetrySourceId | null =>
  choice === 'none' ? null : BATHYMETRY_SOURCES[choice]

/**
 * Water polygons: vector tiles of the OpenMapTiles schema. Ocean / fresh water by `class` (user decision 2026-12-04).
 * OpenFreeMap and MapTiler v3 give the same water and waterway features (comparison 2026-12-13, ADR 0023)
 */
const waterSources = {
  openfreemap: {
    id: 'openfreemap',
    label: 'OpenFreeMap',
    minZoom: 0,
    // z15 answers an empty tile (200), not a 404: never ask above 14
    maxZoom: 14,
    auth: 'none',
    // The tile URLs carry the planet's version and are cached for years; the TileJSON names the current one
    tiles: { tileJson: 'https://tiles.openfreemap.org/planet' },
    // Run by one person on donations (ADR 0023): below the keyed services, at most 6 for all OpenFreeMap requests
    concurrency: 4,
    maxConcurrency: 6,
    hourlyTileLimit: KEYLESS_HOURLY_TILES,
    attribution: '© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors',
  },
  maptiler: {
    id: 'maptiler-vector',
    label: 'MapTiler',
    minZoom: 0,
    maxZoom: 14,
    auth: 'maptiler',
    tiles: { url: (z, x, y, key) => `https://api.maptiler.com/tiles/v3/${z}/${x}/${y}.pbf?key=${key}` },
    concurrency: 8,
    attribution: '© MapTiler © OpenStreetMap contributors',
  },
} as const satisfies Record<string, VectorWaterSource>

export type WaterSourceChoice = keyof typeof waterSources
export const getWaterSource = (choice: WaterSourceChoice): VectorWaterSource => waterSources[choice]

/** The water source a Preview uses for a choice: MapTiler without its key gives way to OpenFreeMap (as usableDemSource) */
export const usableWaterSource = (choice: WaterSourceChoice, keys: SourceKeys): WaterSourceChoice =>
  choice === 'maptiler' && !keys.maptiler ? 'openfreemap' : choice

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
