// Project file (ADR 0014): the area, the pipeline settings and the Download tab choices, without any fetched data or
// API key. Written as `*.terraining.json` and kept in localStorage as the last project. Reads the Ver3 file (schemaVersion) and the Ver2
// `terraining-settings.json` (no schemaVersion).
// Numbers are clamped into the input ranges of the panels instead of rejecting the file, and a missing key takes the
// default, so a file from an older or newer build still loads.

import { z } from 'zod'
import { settingsSchema, type Settings } from '~/types/types'
import type { EffectParams } from '~/core/preview/effects'
import { EFFECT_FADE_LIMIT, EFFECT_THRESHOLD_LIMIT } from '~/core/preview/effects'
import { EFFECT_MAX_RADIUS_M } from '~/core/effects/blurSharpen'
import { NOISE_LIMITS } from '~/core/effects/noise'
import { EROSION_LIMITS, type ErosionParams } from '~/core/effects/erosion'
import { PROFILE_LIMITS, type ProfilePoint, type WaterProfile } from '~/core/water/profile'
import { MAX_LINE_WIDTH_M } from '~/core/water/thin'
import { CORNER_COUNT, DEPTH_CORRECTION_LIMIT, type DepthPoint, type PointRange } from '~/core/water/depthCorrection'
import type { WaterStageParams } from '~/core/preview/TerrainView'
import { MAX_IMAGE, ZOOM_RANGE, type SizingMode } from '~/core/mapImage/plan'
import { MAP_IMAGE_STYLES, type MapImageSource } from '~/core/mapImage/styles'
import { SEABED_DETAIL_LEVELS, type SeabedDetailLevel } from '~/core/water/seabedDetail'

export const PROJECT_SCHEMA_VERSION = 1
export const PROJECT_FILE_SUFFIX = '.terraining.json'

/** Area keys of the project, under their Ver2 settings names (the Map tab edits the Ver2 settings) */
export const AREA_KEYS = [
  'gridInfo',
  'lng',
  'lat',
  'zoom',
  'size',
  'angle',
  'resolution',
  'customSampling',
  'worldPartition',
  'wpCells',
  'useMapbox',
  'actualSeafloor',
  // Height conversion (the Download tab)
  'elevationScale',
  'baseLevel',
  'adjToMin',
  'vertScale',
  'fixedRatio',
  'type',
] as const satisfies readonly (keyof Settings)[]
export type ProjectArea = Pick<Settings, typeof AREA_KEYS[number]>

export interface ProjectPipeline {
  effects: EffectParams
  erosion: ErosionParams
  waterStage: WaterStageParams
  water: { thinWater: boolean, waterLines: boolean, lineWidth: number, seabedDetail: SeabedDetailLevel, seabedNoise: SeabedDetailLevel }
  correction: { enabled: boolean, points: DepthPoint[], contours: boolean }
  /** Range the depth points belong to (the last Preview's), so the next Preview can carry them over (ADR 0007 §4) */
  pointsRange?: PointRange
}

/** Choices of the Download tab (user decision 2026-12-07: kept with the project) */
export interface ProjectExports {
  heightmap: { format: 'raw' | 'png' }
  mapImage: {
    source: MapImageSource
    style: string
    zoomMode: SizingMode
    zoom: number
    sizeMode: SizingMode
    size: number
    fullArea: boolean
  }
  osm: { excludePaths: boolean }
}

export const defaultExports = (): ProjectExports => ({
  heightmap: { format: 'raw' },
  mapImage: { source: 'mapbox', style: 'mapbox/satellite-v9', zoomMode: 'auto', zoom: 13, sizeMode: 'auto', size: 4096, fullArea: false },
  osm: { excludePaths: false },
})

export interface ProjectFile {
  app: 'terraining'
  schemaVersion: number
  area: ProjectArea
  pipeline: ProjectPipeline
  /** Added in schema 1 without a version change: optional, missing in older files */
  exports?: ProjectExports
}

// ---------- Schemas: clamped numbers, every key optional (merged over the defaults) ----------
const clamped = (min: number, max: number, int = false) =>
  z.number().refine(Number.isFinite).transform(v => Math.min(Math.max(int ? Math.round(v) : v, min), max))
const unit = clamped(0, 1)

const blurSharpen = (maxAmount: number) => z.object({
  enabled: z.boolean(),
  amount: clamped(0, maxAmount),
  radius: clamped(1, EFFECT_MAX_RADIUS_M),
  threshold: clamped(-EFFECT_THRESHOLD_LIMIT, EFFECT_THRESHOLD_LIMIT),
  fade: clamped(0, EFFECT_FADE_LIMIT),
}).partial()
const N = NOISE_LIMITS
const noise = z.object({
  enabled: z.boolean(),
  amplitude: clamped(0, N.amplitude),
  scale: clamped(N.scaleMin, N.scaleMax),
  octaves: clamped(1, N.octaves, true),
  seed: clamped(0, N.seed, true),
  threshold: clamped(-N.threshold, N.threshold),
  fade: clamped(0, N.fade),
  slope: clamped(0, N.slope),
  slopeFade: clamped(0, N.slopeFade),
  shoreFade: clamped(0, N.shoreFade),
}).partial()
const E = EROSION_LIMITS
const erosion = z.object({
  hydraulic: z.boolean(),
  rain: clamped(1, E.rain),
  maxTravel: clamped(1, E.maxTravel),
  brushRadius: clamped(0, E.brushRadius),
  strength: clamped(1, E.strength),
  carry: clamped(1, E.carry),
  seed: clamped(0, E.seed, true),
  thermal: z.boolean(),
  talusAngle: clamped(E.talusAngleMin, E.talusAngleMax),
}).partial()
const profilePoints = z.array(z.object({ x: unit, y: unit }))
const profile = (limits: { water: number, land: number }) => z.object({
  waterWidth: clamped(0, limits.water),
  landWidth: clamped(0, limits.land),
  water: profilePoints,
  land: profilePoints,
}).partial()
const depthPoints = z.array(z.object({ x: unit, y: unit, depth: clamped(0, DEPTH_CORRECTION_LIMIT, true) }))
  // The 4 corners come first and always exist
  .refine(p => p.length >= CORNER_COUNT)
const pointRange = z.object({ lng: z.number(), lat: z.number(), sizeKm: z.number(), angle: z.number() })

const pipelineSchema = z.object({
  effects: z.object({ blur: blurSharpen(100), sharpen: blurSharpen(200), noise }).partial(),
  erosion,
  waterStage: z.object({
    depthOcean: clamped(0, 9999),
    depthFresh: clamped(0, 9999),
    ocean: profile(PROFILE_LIMITS.ocean),
    fresh: profile(PROFILE_LIMITS.fresh),
    landOffset: clamped(0, PROFILE_LIMITS.landOffset),
  }).partial(),
  water: z.object({ thinWater: z.boolean(), waterLines: z.boolean(), lineWidth: clamped(1, MAX_LINE_WIDTH_M), seabedDetail: z.enum(SEABED_DETAIL_LEVELS), seabedNoise: z.enum(SEABED_DETAIL_LEVELS) }).partial(),
  correction: z.object({ enabled: z.boolean(), points: depthPoints, contours: z.boolean() }).partial(),
  pointsRange: pointRange,
}).partial()
type PipelineInput = z.infer<typeof pipelineSchema>

const sizing = z.enum(['auto', 'custom'])
const exportsSchema = z.object({
  heightmap: z.object({ format: z.enum(['raw', 'png']) }).partial(),
  mapImage: z.object({
    source: z.enum(['mapbox', 'maptiler']),
    // A style of either source (the session falls back to the source's default)
    style: z.string().refine(id => Object.values(MAP_IMAGE_STYLES).flat().some(x => x.id === id)),
    zoomMode: sizing,
    zoom: clamped(ZOOM_RANGE.min, ZOOM_RANGE.max),
    sizeMode: sizing,
    size: clamped(1, MAX_IMAGE, true),
    fullArea: z.boolean(),
  }).partial(),
  osm: z.object({ excludePaths: z.boolean() }).partial(),
}).partial()
/** Each part kept only if valid, merged over the defaults */
const mergeExports = (base: ProjectExports, raw: unknown): ProjectExports => {
  const out = clone(base)
  if (!raw || typeof raw !== 'object') return out
  const obj = raw as Record<string, unknown>
  for (const key of ['heightmap', 'mapImage', 'osm'] as const) {
    const shape = exportsSchema.shape[key].unwrap().shape as Record<string, z.ZodType>
    const part = obj[key]
    if (!part || typeof part !== 'object') continue
    for (const [k, schema] of Object.entries(shape)) {
      const r = schema.safeParse((part as Record<string, unknown>)[k])
      if (r.success && r.data !== undefined) (out[key] as Record<string, unknown>)[k] = r.data
    }
  }
  return out
}

/** The exports part alone (localStorage), or the defaults */
export const parseExports = (raw: unknown, defaults: ProjectExports = defaultExports()): ProjectExports => mergeExports(defaults, raw)


const areaShape = Object.fromEntries(AREA_KEYS.map(k => [k, settingsSchema.shape[k]])) as {
  [K in typeof AREA_KEYS[number]]: typeof settingsSchema.shape[K]
}
const areaSchema = z.object(areaShape).partial()

const fileSchema = z.object({
  schemaVersion: z.number().int().min(1),
  area: areaSchema,
  pipeline: pipelineSchema,
})

// ---------- Merge over the defaults ----------
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const defined = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>

const mergeProfile = (base: WaterProfile, p?: Partial<WaterProfile>): WaterProfile => ({ ...base, ...defined(p ?? {}) })

const mergePipeline = (base: ProjectPipeline, p: PipelineInput): ProjectPipeline => {
  const out = clone(base)
  if (p.effects) {
    Object.assign(out.effects.blur, defined(p.effects.blur ?? {}))
    Object.assign(out.effects.sharpen, defined(p.effects.sharpen ?? {}))
    Object.assign(out.effects.noise, defined(p.effects.noise ?? {}))
  }
  if (p.erosion) Object.assign(out.erosion, defined(p.erosion))
  if (p.waterStage) {
    const { ocean, fresh, ...rest } = p.waterStage
    Object.assign(out.waterStage, defined(rest))
    out.waterStage.ocean = mergeProfile(out.waterStage.ocean, ocean)
    out.waterStage.fresh = mergeProfile(out.waterStage.fresh, fresh)
  }
  if (p.water) Object.assign(out.water, defined(p.water))
  if (p.correction) Object.assign(out.correction, defined(p.correction))
  out.pointsRange = p.pointsRange
  return out
}

// ---------- Ver2 ----------
/** Ver2 littArray (9 values at x = 0.1 .. 0.9) as profile points (ADR 0005 §14) */
const fromLittArray = (ys: number[]): ProfilePoint[] | undefined =>
  ys.length === 9 && ys.every(Number.isFinite) ? ys.map((y, i) => ({ x: (i + 1) / 10, y: Math.min(Math.max(y, 0), 1) })) : undefined

/** Ver2 settings of the water and the depth points (no Ver3 settings key: read only from Ver2 files and localStorage) */
const ver2PipelineSchema = z.object({
  depth: z.number(),
  littoral: z.number(),
  riparian: z.number(),
  littArray: z.array(z.number()),
  streamWidth: z.number(),
  depthPoints: z.array(z.object({ x: z.number(), y: z.number(), depth: z.number() })),
})
type Ver2Pipeline = z.infer<typeof ver2PipelineSchema>
const VER2_PIPELINE_KEYS = Object.keys(ver2PipelineSchema.shape) as (keyof Ver2Pipeline)[]

/** Each key checked on its own, so one key of an old or broken type does not drop the others */
const pickValid = <T extends Record<string, z.ZodType>, K extends keyof T & string>(shape: T, raw: Record<string, unknown>, keys: readonly K[]) => {
  const out: Partial<{ [P in K]: z.infer<T[P]> }> = {}
  for (const k of keys) {
    const r = shape[k]!.safeParse(raw[k])
    if (r.success && r.data !== undefined) out[k] = r.data as z.infer<T[K]>
  }
  return out
}

/**
 * Ver2 settings to the Ver3 project: the area, the depth points and the water values of the same meaning
 * (user decision 2026-12-07). Ver2 depth is for every water body, its littArray for both shore kinds; Blur / Sharpen /
 * Noise have other formulas in Ver3 and are dropped
 */
const fromVer2 = (raw: Record<string, unknown>): { area: Partial<ProjectArea>, pipeline: PipelineInput } => {
  const area = pickValid(settingsSchema.shape, raw, AREA_KEYS)
  const s = pickValid(ver2PipelineSchema.shape, raw, VER2_PIPELINE_KEYS)
  const shape = s.littArray ? fromLittArray(s.littArray) : undefined
  const candidate = {
    waterStage: {
      depthOcean: s.depth,
      depthFresh: s.depth,
      ocean: { waterWidth: s.littoral, water: shape },
      fresh: { waterWidth: s.riparian, water: shape },
    },
    water: { lineWidth: s.streamWidth },
    correction: { points: s.depthPoints },
  }
  // Same clamping as a Ver3 file; a broken part is left out
  const pipeline: PipelineInput = {}
  for (const key of ['waterStage', 'water', 'correction'] as const) {
    const p = pipelineSchema.shape[key].safeParse(JSON.parse(JSON.stringify(candidate[key])))
    if (p.success) Object.assign(pipeline, { [key]: p.data })
  }
  // The depth points belong to the Ver2 area
  const { lng, lat, size, angle } = area
  if (pipeline.correction?.points && lng !== undefined && lat !== undefined && size !== undefined && angle !== undefined) {
    pipeline.pointsRange = { lng, lat, sizeKm: size, angle }
  }
  return { area, pipeline }
}

/**
 * First start of the Ver3 UI (no Ver3 pipeline saved yet): the pipeline from the Ver2 settings in localStorage, by the
 * same conversion as a Ver2 file (user decision 2026-12-07)
 */
export const pipelineFromVer2 = (raw: unknown, defaults: ProjectPipeline): ProjectPipeline =>
  raw && typeof raw === 'object' && !Array.isArray(raw)
    ? mergePipeline(defaults, fromVer2(raw as Record<string, unknown>).pipeline)
    : clone(defaults)

// ---------- Public ----------
export type ParseResult =
  | { ok: true, from: 'ver3' | 'ver2', area: ProjectArea, pipeline: ProjectPipeline, exports: ProjectExports }
  | { ok: false, error: string }

/**
 * A project from parsed JSON, merged over the given defaults (the area defaults are the current area for a file and the
 * Ver2 initial values for the last project). Ver3 files have schemaVersion; files without it are read as Ver2
 */
export const parseProject = (raw: unknown, defaults: { area: ProjectArea, pipeline: ProjectPipeline, exports: ProjectExports }): ParseResult => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Not a Terraining settings file.' }
  const obj = raw as Record<string, unknown>
  if (obj.schemaVersion === undefined) {
    const v2 = fromVer2(obj)
    if (!('gridInfo' in obj || 'lng' in obj)) return { ok: false, error: 'Not a Terraining settings file.' }
    // Ver2 has no Download tab choices: the current ones stay
    return { ok: true, from: 'ver2', area: { ...defaults.area, ...v2.area }, pipeline: mergePipeline(defaults.pipeline, { ...v2.pipeline }), exports: clone(defaults.exports) }
  }
  if (typeof obj.schemaVersion === 'number' && obj.schemaVersion > PROJECT_SCHEMA_VERSION) {
    return { ok: false, error: 'This file was written by a newer version of Terraining.' }
  }
  // Migrations from older schema versions go here, in order
  const r = fileSchema.safeParse(obj)
  if (!r.success) return { ok: false, error: 'The project file is broken or not a Terraining project.' }
  return {
    ok: true,
    from: 'ver3',
    area: { ...defaults.area, ...defined(r.data.area) as Partial<ProjectArea> },
    pipeline: mergePipeline(defaults.pipeline, r.data.pipeline),
    // Checked part by part (not in fileSchema), so a bad choice does not reject the file
    exports: mergeExports(defaults.exports, obj.exports),
  }
}

/** The pipeline part alone (the last project in localStorage; its area is in the Ver2 settings), or the defaults */
export const parsePipeline = (raw: unknown, defaults: ProjectPipeline): ProjectPipeline => {
  const r = pipelineSchema.safeParse(raw)
  return r.success ? mergePipeline(defaults, r.data) : clone(defaults)
}

export const pickArea = (s: Settings): ProjectArea =>
  Object.fromEntries(AREA_KEYS.map(k => [k, s[k]])) as ProjectArea

export const serializeProject = (area: ProjectArea, pipeline: ProjectPipeline, exports: ProjectExports): string =>
  JSON.stringify({ app: 'terraining', schemaVersion: PROJECT_SCHEMA_VERSION, area, pipeline, exports } satisfies ProjectFile, null, 2)
