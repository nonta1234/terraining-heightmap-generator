// Project file (ADR 0014, ADR 0022): the area, the height conversion, the pipeline settings and the Download tab
// choices, without any fetched data or API key. Written as `*.terraining.json` and kept in localStorage as the last
// project in the same shape. Reads schema 3, schema 2 (Bathymetry on / off), schema 1 (the area under the Ver2 names) and the Ver2
// `terraining-settings.json` / localStorage `map-settings` (no schemaVersion).
// Numbers are clamped into the input ranges of the panels instead of rejecting the file, and a missing key takes the
// default, so a file from an older or newer build still loads.

import { z } from 'zod'
import { areaSchema, heightConversionSchema, type Area, type HeightConversion } from '~/types/types'
import { EFFECT_AMOUNT_LIMIT, EFFECT_FADE_LIMIT, EFFECT_THRESHOLD_LIMIT, type EffectParams } from '~/core/effects/params'
import { EFFECT_MAX_RADIUS_M } from '~/core/effects/blurSharpen'
import { NOISE_LIMITS } from '~/core/effects/noise'
import { EROSION_LIMITS, type ErosionParams } from '~/core/effects/erosion'
import { PROFILE_LIMITS, type ProfilePoint, type WaterProfile } from '~/core/water/profile'
import { MAX_LINE_WIDTH_M } from '~/core/water/thin'
import { CORNER_COUNT, DEPTH_CORRECTION_LIMIT, type DepthPoint, type PointRange } from '~/core/water/depthCorrection'
import type { WaterStageParams } from '~/core/water/stage'
import { MAX_IMAGE, ZOOM_RANGE, type SizingMode } from '~/core/mapImage/plan'
import { MAP_IMAGE_STYLES, type MapImageSource } from '~/core/mapImage/styles'
import { SEABED_DETAIL_LEVELS, type SeabedDetailLevel } from '~/core/water/seabedDetail'
import { clone } from '~/utils/clone'
import { areaInRange, HEIGHT_SCALE_MAX } from '~/utils/const'

export const PROJECT_SCHEMA_VERSION = 3
export const PROJECT_FILE_SUFFIX = '.terraining.json'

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
  mapImage: { source: 'openfreemap', style: 'liberty', zoomMode: 'auto', zoom: 13, sizeMode: 'auto', size: 4096, fullArea: false },
  osm: { excludePaths: false },
})

/** The whole project as one value: the last project in localStorage and the file hold it as is */
export interface ProjectValue {
  area: Area
  heightConversion: HeightConversion
  pipeline: ProjectPipeline
  exports: ProjectExports
}

interface ProjectFile extends ProjectValue {
  app: 'terraining'
  schemaVersion: number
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
  effects: z.object({ blur: blurSharpen(EFFECT_AMOUNT_LIMIT.blur), sharpen: blurSharpen(EFFECT_AMOUNT_LIMIT.sharpen), noise }).partial(),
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

/**
 * Valid keys of `raw` for an object schema whose keys are all optional (the partial objects above), descending into
 * such objects, so one key of an old or broken type drops that key only. Other values (arrays, the point range)
 * are checked whole
 */
const lenient = (schema: z.ZodObject, raw: unknown): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  const obj = asRecord(raw)
  for (const [k, field] of Object.entries(schema.shape as Record<string, z.ZodType>)) {
    if (obj[k] === undefined) continue
    const inner = field instanceof z.ZodOptional ? field.unwrap() : field
    if (inner instanceof z.ZodObject && isPartial(inner)) {
      out[k] = lenient(inner, obj[k])
      continue
    }
    const r = field.safeParse(obj[k])
    if (r.success && r.data !== undefined) out[k] = r.data
  }
  return out
}
const isPartial = (schema: z.ZodObject) =>
  Object.values(schema.shape as Record<string, z.ZodType>).every(f => f instanceof z.ZodOptional)
const parsePipeline = (raw: unknown) => lenient(pipelineSchema, raw) as PipelineInput

const sizing = z.enum(['auto', 'custom'])
const exportsSchema = z.object({
  heightmap: z.object({ format: z.enum(['raw', 'png']) }).partial(),
  mapImage: z.object({
    source: z.enum(['openfreemap', 'mapbox', 'maptiler']),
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

/** Area and height conversion under the Ver2 names: Ver2 files, Ver2 localStorage `map-settings` and schema 1 files */
const legacyAreaSchema = z.object({
  gridInfo: areaSchema.shape.preset,
  lng: z.number(),
  lat: z.number(),
  size: z.number(),
  angle: z.number(),
  resolution: z.number(),
  customSampling: areaSchema.shape.customSampling,
  worldPartition: z.boolean(),
  wpCells: z.number(),
  useMapbox: z.boolean(),
  actualSeafloor: z.boolean(),
  elevationScale: z.number(),
  baseLevel: z.number(),
  adjToMin: z.boolean(),
  vertScale: z.number(),
  type: z.enum(['manual', 'limit', 'maximize']),
})
const LEGACY_AREA_KEYS = Object.keys(legacyAreaSchema.shape) as (keyof typeof legacyAreaSchema.shape)[]
const AREA_KEYS = Object.keys(areaSchema.shape) as (keyof Area)[]
const HEIGHT_KEYS = Object.keys(heightConversionSchema.shape) as (keyof HeightConversion)[]

// ---------- Merge over the defaults ----------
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

/** Ver2 settings of the water and the depth points (no project key: read only from Ver2 files and localStorage) */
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

interface PartInput {
  area: Partial<Area>
  heightConversion: Partial<HeightConversion>
}

/** The Ver2 names to the current ones (ADR 0022 §2); Ver2's Limit runs as Trim */
const fromLegacyArea = (raw: Record<string, unknown>): PartInput => {
  const v = pickValid(legacyAreaSchema.shape, raw, LEGACY_AREA_KEYS)
  return {
    area: defined({
      lng: v.lng,
      lat: v.lat,
      sizeKm: v.size,
      angle: v.angle,
      preset: v.gridInfo,
      resolution: v.resolution,
      customSampling: v.customSampling,
      worldPartition: v.worldPartition,
      worldPartitionCells: v.wpCells,
      demSource: v.useMapbox === undefined ? undefined : v.useMapbox ? 'mapbox' : 'maptiler',
      bathymetry: v.actualSeafloor === undefined ? undefined : v.actualSeafloor ? 'maptiler' : 'none',
    }),
    heightConversion: defined({
      elevationScale: v.elevationScale,
      baseLevel: v.baseLevel,
      adjustToMin: v.adjToMin,
      heightScale: v.vertScale,
      scaleMode: v.type === undefined ? undefined : v.type === 'maximize' ? 'normalize' : 'trim',
    }),
  }
}

/** Schema 2 and 3: each key checked on its own. Schema 2 had Bathymetry on / off, which was MapTiler Ocean */
const fromCurrentArea = (raw: Record<string, unknown>, version: number): PartInput => {
  const area = asRecord(raw.area)
  const b = area.bathymetry
  return {
    area: pickValid(areaSchema.shape, version === 2 && typeof b === 'boolean' ? { ...area, bathymetry: b ? 'maptiler' : 'none' } : area, AREA_KEYS),
    heightConversion: pickValid(heightConversionSchema.shape, asRecord(raw.heightConversion), HEIGHT_KEYS),
  }
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}

/**
 * Ver2 settings to the pipeline: the depth points and the water values of the same meaning (user decision
 * 2026-12-07). Ver2 depth is for every water body, its littArray for both shore kinds; Blur / Sharpen / Noise have
 * other formulas now and are dropped
 */
const ver2Pipeline = (raw: Record<string, unknown>, area: Partial<Area>): PipelineInput => {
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
  // Same clamping as a project file; a broken value is left out
  const pipeline = parsePipeline(JSON.parse(JSON.stringify(candidate)))
  // The depth points belong to the Ver2 area
  const { lng, lat, sizeKm, angle } = area
  if (pipeline.correction?.points && lng !== undefined && lat !== undefined && sizeKm !== undefined && angle !== undefined) {
    pipeline.pointsRange = { lng, lat, sizeKm, angle }
  }
  return pipeline
}

// ---------- Public ----------
type ParseResult =
  | ({ ok: true, from: 'ver3' | 'ver2' } & ProjectValue)
  | { ok: false, error: string }

/** The height scale into the panel's range (Ver2 files and older Ver3 files allowed up to 100) */
const heightScaleInRange = (hc: HeightConversion): HeightConversion =>
  ({ ...hc, heightScale: Math.min(Math.max(hc.heightScale, 0), HEIGHT_SCALE_MAX) })

const merged = (defaults: ProjectValue, from: 'ver3' | 'ver2', part: PartInput, pipeline: PipelineInput, exports: unknown): ParseResult => ({
  ok: true,
  from,
  // Into the ranges of the Map tab (a preset with a resolution it does not allow, a size out of range)
  area: areaInRange({ ...defaults.area, ...part.area }),
  heightConversion: heightScaleInRange({ ...defaults.heightConversion, ...part.heightConversion }),
  pipeline: mergePipeline(defaults.pipeline, pipeline),
  // Checked part by part, so a bad choice does not reject the file
  exports: mergeExports(defaults.exports, exports),
})

/**
 * A project from parsed JSON, merged over the given defaults (the current project for a file, the defaults for the
 * last project). Files with schemaVersion are projects (1: the area under the Ver2 names); without it, Ver2 settings
 */
export const parseProject = (raw: unknown, defaults: ProjectValue): ParseResult => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Not a Terraining settings file.' }
  const obj = raw as Record<string, unknown>
  if (obj.schemaVersion === undefined) {
    if (!('gridInfo' in obj || 'lng' in obj)) return { ok: false, error: 'Not a Terraining settings file.' }
    const part = fromLegacyArea(obj)
    // Ver2 has no Download tab choices: the given ones stay
    return merged(defaults, 'ver2', part, ver2Pipeline(obj, part.area), undefined)
  }
  if (typeof obj.schemaVersion !== 'number' || !Number.isInteger(obj.schemaVersion) || obj.schemaVersion < 1) {
    return { ok: false, error: 'The project file is broken or not a Terraining project.' }
  }
  if (obj.schemaVersion > PROJECT_SCHEMA_VERSION) {
    return { ok: false, error: 'This file was written by a newer version of Terraining.' }
  }
  // Key by key, like the area and the Download tab choices: a bad value takes the default instead of rejecting the file
  const pipeline = parsePipeline(obj.pipeline)
  const part = obj.schemaVersion === 1 ? fromLegacyArea(asRecord(obj.area)) : fromCurrentArea(obj, obj.schemaVersion)
  return merged(defaults, 'ver3', part, pipeline, obj.exports)
}

export const serializeProject = ({ area, heightConversion, pipeline, exports }: ProjectValue, pretty = true): string =>
  JSON.stringify({ app: 'terraining', schemaVersion: PROJECT_SCHEMA_VERSION, area, heightConversion, pipeline, exports } satisfies ProjectFile, null, pretty ? 2 : undefined)
