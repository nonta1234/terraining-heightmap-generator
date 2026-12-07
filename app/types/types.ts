import { z } from 'zod'
import type { Map, LngLatLike } from 'mapbox-gl'
import type { FeatureCollection, Feature, Polygon, GeoJsonProperties, MultiLineString } from 'geojson'
import type { SamplingMode } from '~/core/proxy/grid'

const heightCalcTypeSchema = z.union([
  z.literal('manual'),
  z.literal('limit'),
  z.literal('maximize'),
])

const mapTypeSchema = z.union([
  z.literal('cs1'),
  z.literal('cs2'),
  z.literal('cs2play'),
  z.literal('unity'),
  z.literal('ue'),
  z.literal('ocean'),
  z.literal('custom'),
])

/** Pixel placement of the Custom preset (mapSpec sampling of the others) */
const samplingSchema = z.union([
  z.literal('vertex'),
  z.literal('cell-center'),
])

export type LngLat = Extract<LngLatLike, [number, number]>
export type HeightCalcType = 'manual' | 'limit' | 'maximize'
export type MapType = 'cs1' | 'cs2' | 'cs2play' | 'unity' | 'ue' | 'ocean' | 'custom'
export type StyleType = Record<'label' | 'value' | 'before', string>

export type StyleList = {
  [index: string]: StyleType
}

/** Areas of the area frame, each a centered square as a fraction of the area side */
export type GridSpec = {
  /** Move area: centered square */
  center: number
  /** Playable area (CS1 / CS2): centered square; undefined without one */
  play: number | undefined
}

export type MapSpec = {
  name: string
  defaultSize: number | undefined
  defaultRes: number
  defaultEs: number
  resolutions: number[]
  correction: 0 | 1
  /**
   * Where the heightmap pixels sit: 'vertex' puts the first and last pixels on the area edges (resolution - 1
   * intervals: CS1, Unity, UE); 'cell-center' samples the centers of resolution cells (CS2)
   */
  sampling: SamplingMode
  grid: GridSpec
}

export interface MapSpecs {
  [index: string]: MapSpec
}

export interface Grid {
  gridArea: FeatureCollection<Polygon, GeoJsonProperties>
  playArea: Feature<Polygon, GeoJsonProperties> | undefined
  centerArea: Feature<Polygon, GeoJsonProperties>
  sideLines: Feature<MultiLineString, GeoJsonProperties>
}

export const settingsSchema = z.object({
  lng: z.number(),
  lat: z.number(),
  zoom: z.number(),
  size: z.number(),
  resolution: z.number(),
  worldPartition: z.boolean(),
  wpCells: z.number(),
  angle: z.number(),
  baseLevel: z.number(),
  adjToMin: z.boolean(),
  vertScale: z.number(),
  fixedRatio: z.boolean(),
  type: heightCalcTypeSchema,
  actualSeafloor: z.boolean(),
  gridInfo: mapTypeSchema,
  /** Custom preset (Ver3): where the pixels sit; the resolution is the resolution key */
  customSampling: samplingSchema,
  elevationScale: z.number(),
  /** Hillshade on the map (HillshadeButton); the key keeps its Ver2 name so the saved choice stays */
  displayEffectArea: z.boolean(),
  useMapbox: z.boolean(),
  accessToken: z.string().optional(),
  accessTokenMT: z.string().optional(),
})

export type Settings = z.infer<typeof settingsSchema>

export interface Mapbox {
  map: Map | undefined
  grid: Grid | undefined
  settings: Settings
  isUpdating: boolean
}

export type OptionItem = {
  type?: 'header' | 'divide'
  value?: string | number
  label?: string
}

export type Extent = {
  topleft: { x: number, y: number }
  topright: { x: number, y: number }
  bottomleft: { x: number, y: number }
  bottomright: { x: number, y: number }
  centerX: number
  centerY: number
}
