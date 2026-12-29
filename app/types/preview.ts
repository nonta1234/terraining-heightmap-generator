// The preview: its state, the view and the display colors

import type { BathymetryResult, LandCoverResult, PreviewDemResult, WaterResult, ZoomCaps } from './fetch'
import type { SeabedDetailFields, WaterMesh, WaterSurfaceData, WaterwayClass } from './water'
import type { Bathymetry, RasterDemSourceId, WaterSource } from './sources'
import type { Interpolation, RasterSize, SamplingMode, TerrainZoom, Upsampling } from './grid'
import type { MapType } from './area'

/** What the viewer shows, kept to put back */
export interface SavedLayers {
  dem: PreviewDemResult | undefined
  water: WaterResult | undefined
  seabed: BathymetryResult | undefined
  seabedDetail: SeabedDetailFields
  landCover: LandCoverResult | undefined
}

/** Everything a Preview fixes: the area and the settings used for fetching */
export interface PreviewSnapshot {
  lng: number
  lat: number
  /** Width of the area (km) */
  sizeKm: number
  /** Height of the area (km), from the width and the resolutions */
  heightKm: number
  angle: number
  /** Output width (px) */
  outputResolution: number
  /** Output height (px) */
  outputResolutionH: number
  /** Map type of the area (preset) */
  gridType: MapType
  sampling: SamplingMode
  previewResolution: number
  sourceId: RasterDemSourceId
  /** Water polygons and lines */
  waterSource: WaterSource
  /** Seabed source; none skips the request */
  bathymetry: Bathymetry
  /** Fetch zoom and Upsampling (ADR 0029) */
  upsampling: Upsampling
  /** Interpolation onto the grid (ADR 0031) */
  interpolation: Interpolation
  lineClasses: WaterwayClass[]
  /** Zoom ceilings the Preview found for the area (regional zooms, ADR 0018 §4); set once it came to the end */
  zoomCaps?: ZoomCaps
  /** Zooms of its terrain (status bar); set once it came to the end */
  zoom?: PreviewZoom
}

/** Zooms of a Preview's terrain: what the grid calls for (fractional), the fetched one and the resampled one */
export interface PreviewZoom {
  effective: number
  fetched: number
  reached: number
  /** The zooms of its DL */
  download?: TerrainZoom
}

export type LoadStatus = 'idle' | 'fetching' | 'interim' | 'ready' | 'error'

/** A color stop: position in % of the color range (lowest to highest), user decision 2026-12-07 */
export interface ColorStop {
  at: number
  color: string
}

/** Grid of the contour labels: the full size (inner + 2 · padding) */
export interface LabelGrid extends RasterSize {
  padding: number
  /** Inner width and height */
  nx: number
  ny: number
}

/** Segments of the 3D terrain mesh along the width and the height */
export interface MeshSegments {
  x: number
  y: number
}

export interface LabelCandidates {
  /** Sample coordinates (continuous, padded grid) */
  sx: Float32Array
  sy: Float32Array
  /** Contour height (m) */
  level: Float32Array
  count: number
}

/** Shares of the area (0..1, together 1): water, and the land by its slope (core/preview/landShares.ts) */
export interface LandShares {
  water: number
  flat: number
  hilly: number
  steep: number
}

/** What a read-back of the final heights tells about the area */
export interface FinalHeights {
  /** Lowest and highest final height (m) */
  range: { min: number, max: number }
  /** Until the water is there: none */
  shares?: LandShares
}

/** The final heights at one point of the area */
export interface PointReading {
  /** Final height (m): the ground, on water the bottom */
  height: number
  /** Depth of the water (m); undefined on land */
  depth?: number
  /** Slope of the land (m per m), measured as for the shares; undefined on water */
  slope?: number
}

export type ViewMode = '2d' | '3d'

/** Color ramp stops: position 0..1 of the color range and #rrggbb */
export type ColorStops = readonly (readonly [number, string])[]

/** The water fields of a Preview (WaterResult without its grid and stats) */
export interface WaterFieldsInput {
  mask: Uint8Array
  sdf: Float32Array
  toOcean: Float32Array
  toFresh: Float32Array
  estuary: Float32Array
  thinDist: Float32Array
  thinHalf: Float32Array
  lineDist: Float32Array
  channelEstuary: Float32Array
  mesh: WaterMesh
  /** The surface data, made with the same preview DEM; worked out in the viewer when missing */
  surface?: WaterSurfaceData
}

/** Colors of the heights, in the order of the colors button's cycle */
export const COLOR_MODES = ['grayscale', 'hypsometric', 'realistic'] as const
export type ColorMode = typeof COLOR_MODES[number]

/** Ground of the realistic colors that takes an image of the user (ADR 0025), in the order of the layers of the ground texture */
export const GROUND_MATERIALS = ['rock', 'grass', 'sand', 'desert'] as const
export type GroundMaterial = typeof GROUND_MATERIALS[number]
/** The images, seamless squares; a material without one looks as it does by default */
export type GroundImages = Partial<Record<GroundMaterial, Blob>>
/** An image as it is kept in the browser, with the name of its file */
export interface GroundTexture {
  blob: Blob
  name: string
}
export type GroundTextures = Partial<Record<GroundMaterial, GroundTexture>>
