// The area of a project and its height conversion (ADR 0022), and the game presets they come from
import { z } from 'zod'
import { BATHYMETRY_CHOICES, DEM_SOURCES, WATER_DETAILS, WATER_SOURCES } from './sources'
import { FETCH_ZOOM_OFFSET_MIN, INTERPOLATIONS, SAMPLING_MODES, UPSAMPLING_STEPS_MAX, type SamplingMode } from './grid'

export const MAP_TYPES = ['cs1', 'cs2', 'csm', 'tf3', 'unity', 'ue', 'custom'] as const
export type MapType = typeof MAP_TYPES[number]

/** Ver2's 'cs2play' (CS2 with the playable area shown) is read as 'cs2': Ver3 always shows the playable area */
const mapTypeSchema = z.preprocess(v => (v === 'cs2play' ? 'cs2' : v), z.enum(MAP_TYPES))

/** Pixel placement of the Custom preset (mapSpec sampling of the others) */
const samplingSchema = z.enum(SAMPLING_MODES)

/** Areas of the area frame, each a centered square as a fraction of the area side */
export type GridSpec = {
  /** Playable area (CS1 / CS2): centered square; undefined without one */
  play: number | undefined
}

export type MapSpec = {
  /** Short name (status bar, history, Output); the Preset menu has the full names of the games */
  name: string
  defaultSize: number | undefined
  defaultRes: number
  /** Elevation scale (m): the height of the full 16-bit range */
  defaultEs: number
  /** Base level (m): the height written as 0. Below 0 it leaves room for the sea and its floor */
  defaultBase: number
  /** The game fixes the elevation scale */
  fixedEs?: boolean
  /** The game reads PNG only */
  pngOnly?: boolean
  resolutions: number[]
  /**
   * Where the heightmap pixels sit: 'vertex' puts the first and last pixels on the area edges (resolution - 1
   * intervals: CS1, TF3, Citystate Metropolis, Unity, UE); 'cell-center' samples the centers of resolution cells (CS2)
   */
  sampling: SamplingMode
  grid: GridSpec
}

/** The area of the project (ADR 0022): what the Map tab edits and the Preview fetches */
export const areaSchema = z.object({
  lng: z.number(),
  lat: z.number(),
  /** Width of the area (km); the height follows from the resolutions (areaHeightKm) */
  sizeKm: z.number(),
  angle: z.number(),
  preset: mapTypeSchema,
  resolution: z.number(),
  /** Custom and TF3 presets: height of the output (px); the other presets are square (areaResolutionH) */
  resolutionH: z.number(),
  /** Custom preset: where the pixels sit (mapSpec sampling of the others) */
  customSampling: samplingSchema,
  /** UE World Partition: the resolution follows the cells */
  worldPartition: z.boolean(),
  worldPartitionCells: z.number(),
  demSource: z.enum(DEM_SOURCES),
  // Fetch zoom and Upsampling (ADR 0029). The defaults are here too: files and history entries from before have no such keys
  /** Zooms below the one to fetch otherwise, 0 or less */
  fetchZoomOffset: z.number().int().min(FETCH_ZOOM_OFFSET_MIN).max(0).default(0),
  /** Steps of x2; 0 = Off */
  upsamplingSteps: z.number().int().min(0).max(UPSAMPLING_STEPS_MAX).default(0),
  /** Interpolation onto the output grid (ADR 0031); the default as above */
  interpolation: z.enum(INTERPOLATIONS).default('mitchell'),
  waterSource: z.enum(WATER_SOURCES),
  /** Zoom of the water tiles; the default as above */
  waterDetail: z.enum(WATER_DETAILS).default('mid'),
  bathymetry: z.enum(BATHYMETRY_CHOICES),
})
export type Area = z.infer<typeof areaSchema>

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
