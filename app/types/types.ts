import { z } from 'zod'
import type { Map, LngLatLike } from 'mapbox-gl'
import type { FeatureCollection, Feature, Polygon, GeoJsonProperties, MultiLineString } from 'geojson'
import type { SamplingMode } from '~/core/grid/sampleGrid'

/** Ver2's 'cs2play' (CS2 with the playable area shown) is read as 'cs2': Ver3 always shows the playable area */
const mapTypeSchema = z.preprocess(
  v => (v === 'cs2play' ? 'cs2' : v),
  z.union([
    z.literal('cs1'),
    z.literal('cs2'),
    z.literal('unity'),
    z.literal('ue'),
    z.literal('custom'),
  ]),
)

/** Pixel placement of the Custom preset (mapSpec sampling of the others) */
const samplingSchema = z.union([
  z.literal('vertex'),
  z.literal('cell-center'),
])

export type LngLat = Extract<LngLatLike, [number, number]>
export type MapType = 'cs1' | 'cs2' | 'unity' | 'ue' | 'custom'
type StyleType = Record<'label' | 'value' | 'before', string>

export type StyleList = {
  [index: string]: StyleType
}

/** Areas of the area frame, each a centered square as a fraction of the area side */
export type GridSpec = {
  /** Playable area (CS1 / CS2): centered square; undefined without one */
  play: number | undefined
}

export type MapSpec = {
  name: string
  defaultSize: number | undefined
  defaultRes: number
  defaultEs: number
  resolutions: number[]
  /**
   * Where the heightmap pixels sit: 'vertex' puts the first and last pixels on the area edges (resolution - 1
   * intervals: CS1, Unity, UE); 'cell-center' samples the centers of resolution cells (CS2)
   */
  sampling: SamplingMode
  grid: GridSpec
}

export interface Grid {
  gridArea: FeatureCollection<Polygon, GeoJsonProperties>
  playArea: Feature<Polygon, GeoJsonProperties> | undefined
  sideLines: Feature<MultiLineString, GeoJsonProperties>
}

/** The area of the project (ADR 0022): what the Map tab edits and the Preview fetches */
export const areaSchema = z.object({
  lng: z.number(),
  lat: z.number(),
  sizeKm: z.number(),
  angle: z.number(),
  preset: mapTypeSchema,
  resolution: z.number(),
  /** Custom preset: where the pixels sit (mapSpec sampling of the others) */
  customSampling: samplingSchema,
  /** UE World Partition: the resolution follows the cells */
  worldPartition: z.boolean(),
  worldPartitionCells: z.number(),
  demSource: z.enum(['mapterhorn', 'maptiler', 'mapbox']),
  /** Water polygons and lines: OpenFreeMap (no key) or MapTiler, the same OpenMapTiles data (ADR 0023) */
  waterSource: z.enum(['openfreemap', 'maptiler']),
  /** Seabed of the ocean: none (a fixed depth), Mapzen (no key) or MapTiler Ocean (ADR 0023) */
  bathymetry: z.enum(['none', 'mapzen', 'maptiler']),
})
export type Area = z.infer<typeof areaSchema>
export type DemSource = Area['demSource']
export type Bathymetry = Area['bathymetry']
export type WaterSource = Area['waterSource']

/**
 * Height conversion of the project (ADR 0015 §7, ADR 0022): how heights become the 16-bit values. Trim: the height
 * scale as set, what goes over 65535 is cut off (Ver2 manual / limit). Normalize: the base level to the highest point
 * fitted to the elevation scale (Ver2 maximize)
 */
const SCALE_MODES = ['trim', 'normalize'] as const
export type ScaleMode = typeof SCALE_MODES[number]
export const heightConversionSchema = z.object({
  elevationScale: z.number(),
  baseLevel: z.number(),
  adjustToMin: z.boolean(),
  heightScale: z.number(),
  scaleMode: z.enum(SCALE_MODES),
})
export type HeightConversion = z.infer<typeof heightConversionSchema>

/** The map and its area frame; the area itself is in useArea */
export interface Mapbox {
  map: Map | undefined
  grid: Grid | undefined
}

export type OptionItem = {
  type?: 'header' | 'divide'
  value?: string | number
  label?: string
  /** Listed but not selectable (e.g. a source whose key is missing) */
  disabled?: boolean
}

export type Extent = {
  topleft: { x: number, y: number }
  topright: { x: number, y: number }
  bottomleft: { x: number, y: number }
  bottomright: { x: number, y: number }
  centerX: number
  centerY: number
}
