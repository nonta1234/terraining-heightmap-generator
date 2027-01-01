import type { Area, HeightConversion, GridSpec, MapSpec, MapType } from '~/types/area'
import type { StyleList } from '~/types/map'
import type { GbsParams, SamplingMode, Upsampling } from '~/types/grid'
import { heightKmOf } from '~/utils/areaShape'
import { TF3_DEFAULT, nearestTf3Shape, tf3WidthKm } from '~/utils/tf3'

/** First map style; the style control changes it on the map only (not saved) */
export const INITIAL_MAP_STYLE = 'mapbox://styles/mapbox/outdoors-v12?optimize=true'

export const styleList: StyleList = {
  'Mapbox Streets': { label: 'Streets', value: 'mapbox/streets-v12', before: 'pitch-outline' },
  'Mapbox Outdoors': { label: 'Outdoors', value: 'mapbox/outdoors-v12', before: 'pitch-outline' },
  'Mapbox Light': { label: 'Light', value: 'mapbox/light-v11', before: 'waterway' },
  'Mapbox Dark': { label: 'Dark', value: 'mapbox/dark-v11', before: 'waterway' },
  'Mapbox Satellite': { label: 'Satellite', value: 'mapbox/satellite-v9', before: '' },
  'Mapbox Satellite Streets': { label: 'Sat. Streets', value: 'mapbox/satellite-streets-v12', before: '' },
}

// Fractions of the area side (the cell blocks of the 9 (CS1) and 24 (CS2) cell grids); the move area is the same for
// every preset (composables/map/frame.ts moveArea)
const gridCs1: GridSpec = {
  // 5 × 5 cells: 9.6 km of 17.28 km
  play: 5 / 9,
}

const gridCs2: GridSpec = {
  // 6 × 6 cells: 14.336 km of 57.344 km
  play: 6 / 24,
}

const gridEngine: GridSpec = {
  play: undefined,
}

/**
 * Only CS2 has special handling.
 * CS2 needs to generate two heightmaps (heightmap, worldmap) and uses options for that.
 * Where the pixels sit differs too: see sampling (cell centers for CS2, vertices for the others, Custom chooses).
 * This variable can be extended once the map specification is known.
 */
export const mapSpec: Record<MapType, MapSpec> = {
  cs1: {
    name: 'CS1',
    defaultSize: 17.280,
    defaultRes: 1081,
    defaultEs: 1023.984375,
    defaultBase: 0,
    fixedEs: true,
    resolutions: [1081],
    sampling: 'vertex',
    grid: gridCs1,
  },
  cs2: {
    name: 'CS2',
    defaultSize: 57.344,
    defaultRes: 4096,
    defaultEs: 4096,
    defaultBase: 0,
    resolutions: [4096],
    sampling: 'cell-center',
    grid: gridCs2,
  },
  // Citystate Metropolis: black is 0 m and white 1500 m, 1 m/px. Its sea is at 40 m unless the player moves it, so the
  // base level puts the real sea level there
  csm: {
    name: 'CSM',
    defaultSize: 8.192,
    defaultRes: 8193,
    defaultEs: 1500,
    defaultBase: -40,
    fixedEs: true,
    pngOnly: true,
    resolutions: [8193],
    sampling: 'vertex',
    grid: gridEngine,
  },
  // Transport Fever 3: the size and ratio of the map set the resolutions (utils/tf3.ts). The player types the heights of
  // black and white in the game, so these two are only a start (user decision 2026-12-29); its water is best at 0 m
  tf3: {
    name: 'TF3',
    defaultSize: tf3WidthKm(TF3_DEFAULT.w),
    defaultRes: TF3_DEFAULT.w,
    defaultEs: 4096,
    defaultBase: -100,
    pngOnly: true,
    resolutions: [],
    sampling: 'vertex',
    grid: gridEngine,
  },
  unity: {
    name: 'Unity',
    defaultSize: undefined,
    defaultRes: 513,
    defaultEs: 512,
    defaultBase: 0,
    resolutions: [33, 65, 129, 257, 513, 1025, 2049, 4097],
    sampling: 'vertex',
    grid: gridEngine,
  },
  ue: {
    name: 'UE',
    defaultSize: undefined,
    defaultRes: 505,
    defaultEs: 512,
    defaultBase: 0,
    resolutions: [127, 253, 505, 1009, 2017, 4033, 8129],
    sampling: 'vertex',
    grid: gridEngine,
  },
  // Any resolution and pixel placement (settings resolution / customSampling, see samplingOf)
  custom: {
    name: 'Custom',
    defaultSize: undefined,
    defaultRes: 1025,
    defaultEs: 512,
    defaultBase: 0,
    resolutions: [],
    sampling: 'vertex',
    grid: gridEngine,
  },
}

/**
 * Area side (km) of a preset: the game's size by default, from half of it to 4 times it. The presets without a fixed
 * size (Unity, UE, Custom): 10 km by default, 0.5 to 100 km
 */
export const areaSizeOf = (preset: MapType) => {
  const size = mapSpec[preset].defaultSize
  return { default: size ?? 10, min: (size ?? 1) / 2, max: (size ?? 25) * 4 }
}

/** Resolution range of the Custom preset (px, width and height) */
export const CUSTOM_RESOLUTION = { min: 16, max: 8193 } as const
/** Longest shape of the Custom preset, longer : shorter resolution: beyond it the shorter side of the preview is a few px */
export const CUSTOM_MAX_RATIO = 8

/** Pixel placement of the area: the Custom preset takes it from the settings, the others from mapSpec */
export const samplingOf = (a: Pick<Area, 'preset' | 'customSampling'>): SamplingMode =>
  a.preset === 'custom' ? a.customSampling : mapSpec[a.preset].sampling

/** Output height (px): only the Custom and TF3 presets can differ from the width */
export const areaResolutionH = (a: Pick<Area, 'preset' | 'resolution' | 'resolutionH'>) =>
  a.preset === 'custom' || a.preset === 'tf3' ? a.resolutionH : a.resolution

/** Height of the area (km) */
export const areaHeightKm = (a: Pick<Area, 'preset' | 'sizeKm' | 'resolution' | 'resolutionH' | 'customSampling'>) =>
  heightKmOf(a.sizeKm, a.resolution, areaResolutionH(a), samplingOf(a))

/** Range of the width (km) that keeps both sides within the sizes of the preset (areaSizeOf) */
export const areaWidthRange = (a: Pick<Area, 'preset' | 'resolution' | 'resolutionH' | 'customSampling'>) => {
  // TF3: half to 4 times the map of the chosen size and ratio, like the other games
  if (a.preset === 'tf3') return { min: tf3WidthKm(a.resolution) / 2, max: tf3WidthKm(a.resolution) * 4 }
  const size = areaSizeOf(a.preset)
  const ratio = areaHeightKm({ ...a, sizeKm: 1 })
  return { min: size.min / Math.min(ratio, 1), max: size.max / Math.max(ratio, 1) }
}

/** Width (km) the preset gives the area: the game's own size, for TF3 that of the chosen map */
export const presetWidthKm = (a: Pick<Area, 'preset' | 'resolution'>) =>
  a.preset === 'tf3' ? tf3WidthKm(a.resolution) : areaSizeOf(a.preset).default

/** The other resolution of the Custom preset after one was set: moved only as far as CUSTOM_MAX_RATIO asks for */
export const otherResolution = (set: number, other: number) => clampTo(
  clampTo(other, Math.ceil(set / CUSTOM_MAX_RATIO), set * CUSTOM_MAX_RATIO),
  CUSTOM_RESOLUTION.min,
  CUSTOM_RESOLUTION.max,
)

/** Area of a first start: Central Park, the CS1 preset (Ver2's initial values) */
export const defaultArea = (): Area => ({
  lng: -73.96530,
  lat: 40.78280,
  sizeKm: 17.280,
  angle: 0,
  preset: 'cs1',
  resolution: 1081,
  resolutionH: 1081,
  customSampling: 'vertex',
  worldPartition: false,
  worldPartitionCells: 1,
  demSource: 'mapterhorn',
  fetchZoomOffset: 0,
  upsamplingSteps: 0,
  interpolation: 'mitchell',
  waterSource: 'openfreemap',
  waterDetail: 'mid',
  bathymetry: 'none',
})

/** Fetch zoom and Upsampling of an area, with the parameters of the Settings tab */
export const upsamplingOf = (a: Pick<Area, 'fetchZoomOffset' | 'upsamplingSteps'>, gbs: Omit<GbsParams, 'steps'>): Upsampling =>
  ({ ...gbs, fetchZoomOffset: a.fetchZoomOffset, steps: a.upsamplingSteps })

/** Height scale (trim mode) input range, ×: the panel and a loaded project (user decision 2026-12-11) */
export const HEIGHT_SCALE_MAX = 10

export const defaultHeightConversion = (): HeightConversion => ({
  elevationScale: 1023.984375,
  baseLevel: 0,
  adjustToMin: false,
  heightScale: 1,
  scaleMode: 'trim',
})

/** UE World Partition cells per side (the panel's input range) */
export const WORLD_PARTITION_CELLS = { min: 1, max: 32 } as const

/** UE World Partition: the resolution follows the cells (511 px per cell, shared edges) */
export const worldPartitionResolution = (cells: number) => cells * 511 - (cells - 1)

/** Latitude limit of the area center (the map's Web Mercator range; setGrid clamps to it too) */
export const AREA_MAX_LAT = 85

const clampTo = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max)

/**
 * An area from outside (a project file, the last project, Ver2 settings) into what the Map tab can make: lng wrapped,
 * lat and size within their ranges (both sides), World Partition on UE only, and a resolution the preset allows (the nearest of its
 * list; TF3 the nearest of its maps; Custom within its range and ratio; World Partition from the cells). The CS2 outputs need its fixed resolution
 */
export const areaInRange = (a: Area): Area => {
  const out: Area = {
    ...a,
    // Wrapped only when outside, so a value in range stays bit for bit
    lng: a.lng >= -180 && a.lng <= 180 ? a.lng : ((a.lng % 360) + 540) % 360 - 180,
    lat: clampTo(a.lat, -AREA_MAX_LAT, AREA_MAX_LAT),
    worldPartition: a.preset === 'ue' && a.worldPartition,
    worldPartitionCells: clampTo(Math.round(a.worldPartitionCells), WORLD_PARTITION_CELLS.min, WORLD_PARTITION_CELLS.max),
  }
  const list = mapSpec[a.preset].resolutions
  if (out.worldPartition) {
    out.resolution = worldPartitionResolution(out.worldPartitionCells)
  } else if (list.length > 0) {
    out.resolution = list.reduce((best, r) => (Math.abs(r - a.resolution) < Math.abs(best - a.resolution) ? r : best), list[0]!)
  } else {
    out.resolution = clampTo(Math.round(a.resolution), CUSTOM_RESOLUTION.min, CUSTOM_RESOLUTION.max)
  }
  // Square presets keep it equal, so a switch to Custom starts from a square
  out.resolutionH = a.preset === 'custom' ? otherResolution(out.resolution, Math.round(a.resolutionH)) : out.resolution
  if (a.preset === 'tf3') {
    const shape = nearestTf3Shape(a.resolution, a.resolutionH)
    out.resolution = shape.w
    out.resolutionH = shape.h
  }
  const width = areaWidthRange(out)
  out.sizeKm = clampTo(a.sizeKm, width.min, width.max)
  return out
}
