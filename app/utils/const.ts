import type { Settings, StyleList, GridSpec, MapSpec, MapType } from '~/types/types'
import type { SamplingMode } from '~/core/proxy/grid'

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

// Fractions of the area side (the cell blocks of the 9 (CS1), 24 (CS2) and 8 (Unity / UE) cell grids)
const gridCs1: GridSpec = {
  // Center cell
  center: 1 / 9,
  // 5 × 5 cells: 9.6 km of 17.28 km
  play: 5 / 9,
}

const gridCs2: GridSpec = {
  // 2 × 2 center cells
  center: 2 / 24,
  // 6 × 6 cells: 14.336 km of 57.344 km
  play: 6 / 24,
}

const gridEngine: GridSpec = {
  center: 2 / 8,
  play: undefined,
}

/**
 * Only CS2 has special handling.
 * CS2 needs to generate two heightmaps (heightmap, worldmap) and uses options for that.
 * Also, the origin of the elevation data is probably centered (others are top-left).
 * For that purpose, we use correction values.
 * This variable can be extended once the map specification is known.
 */
export const mapSpec: Record<MapType, MapSpec> = {
  cs1: {
    name: 'CS1',
    defaultSize: 17.280,
    defaultRes: 1081,
    defaultEs: 1023.984375,
    resolutions: [1081],
    correction: 1,
    sampling: 'vertex',
    grid: gridCs1,
  },
  cs2: {
    name: 'CS2',
    defaultSize: 57.344,
    defaultRes: 4096,
    defaultEs: 4096,
    resolutions: [4096],
    correction: 0,
    sampling: 'cell-center',
    grid: gridCs2,
  },
  cs2play: {
    name: 'CS2',
    defaultSize: 57.344,
    defaultRes: 4096,
    defaultEs: 4096,
    resolutions: [4096],
    correction: 0,
    sampling: 'cell-center',
    grid: gridCs2,
  },
  unity: {
    name: 'Unity',
    defaultSize: undefined,
    defaultRes: 513,
    defaultEs: 512,
    resolutions: [33, 65, 129, 257, 513, 1025, 2049, 4097],
    correction: 1,
    sampling: 'vertex',
    grid: gridEngine,
  },
  ue: {
    name: 'UE',
    defaultSize: undefined,
    defaultRes: 505,
    defaultEs: 512,
    resolutions: [127, 253, 505, 1009, 2017, 4033, 8129],
    correction: 1,
    sampling: 'vertex',
    grid: gridEngine,
  },
  // Any resolution and pixel placement (settings resolution / customSampling, see samplingOf)
  custom: {
    name: 'Custom',
    defaultSize: undefined,
    defaultRes: 1025,
    defaultEs: 512,
    resolutions: [],
    correction: 1,
    sampling: 'vertex',
    grid: gridEngine,
  },
}

/** Resolution range of the Custom preset (px) */
export const CUSTOM_RESOLUTION = { min: 16, max: 8193 } as const

/** Pixel placement of the area: the Custom preset takes it from the settings, the others from mapSpec */
export const samplingOf = (s: Pick<Settings, 'gridInfo' | 'customSampling'>): SamplingMode =>
  s.gridInfo === 'custom' ? s.customSampling : mapSpec[s.gridInfo].sampling

export const initialValue: Settings = {
  lng: -73.96530,
  lat: 40.78280,
  zoom: 10,
  size: 17.280,
  resolution: 1081,
  worldPartition: false,
  wpCells: 1,
  angle: 0,
  baseLevel: 0,
  adjToMin: false,
  vertScale: 1.00,
  fixedRatio: true,
  type: 'manual',
  actualSeafloor: false,
  customSampling: 'vertex',
  gridInfo: 'cs1',
  elevationScale: 1023.984375,
  displayEffectArea: false,
  useMapbox: false,
  accessToken: '',
  accessTokenMT: '',
}
