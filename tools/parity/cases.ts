/**
 * Cases of the parity tools and the comparison. Cases without erosion must match within the tolerance; erosion
 * amplifies tiny differences of its input (droplet paths branch, ADR 0021), so its cases are reported only.
 */
import { profileTable, PROFILE_PRESETS } from '~/core/water/profile'
import { EFFECT_DEFAULTS } from '~/core/effects/params'
import { EROSION_DEFAULTS } from '~/core/effects/erosion'
import type { EffectParams, ErosionParams } from '~/types/effects'
import type { WaterLevelOptions, WaterStageParams, WaterStageSettings } from '~/types/water'

export interface Case {
  name: string
  effects?: (e: EffectParams) => void
  water?: (w: WaterStageParams) => void
  thinWater?: boolean
  waterLines?: boolean
  /** m; LINE_WIDTH_M when absent */
  lineWidth?: number
  bathymetry?: boolean
  correction?: boolean
  erosion?: Partial<ErosionParams>
  /** Height of the sea (m), 0 when absent; everything else comes down with it */
  seaLevel?: number
  /** Factor of the land heights: the world is steep, so the smoothing of the flat land needs a gentler one */
  relief?: number
}

/** The cases whose name contains `only`; `part` "k/n": every n-th of them from the k-th on, to run the parts at the same time */
export const chosenCases = (only?: string | null, part?: string | null) => {
  const [k, n] = (part ?? '1/1').split('/').map(Number) as [number, number]
  return CASES.filter(c => !only || c.name.includes(only)).filter((_, i) => i % n === k - 1)
}

/** World heights of a case: its sea flat at the sea level, as the DEMs hold it, with the land and the seabed moved along */
export const caseHeights = (c: Case, dem: Float32Array, bathymetry: Float32Array, mask: Uint8Array) => {
  const level = c.seaLevel ?? 0
  const relief = c.relief ?? 1
  if (level === 0 && relief === 1) return { dem, bathymetry }
  return { dem: dem.map((v, i) => ((mask[i]! & 1) !== 0 ? level : v * relief + level)), bathymetry: bathymetry.map(v => v + level) }
}

const clone = <T>(v: T): T => structuredClone(v)

const blurSharpen = (e: EffectParams) => {
  Object.assign(e.blur, { enabled: true, amount: 70, radius: 100, threshold: 600, fade: 300 })
  Object.assign(e.sharpen, { enabled: true, amount: 150, radius: 30, threshold: 600, fade: 300 })
}
const slopeLimits = (e: EffectParams) => {
  Object.assign(e.blur, { enabled: true, amount: 100, radius: 120, threshold: 10000, slopeLimit: 15 })
  Object.assign(e.sharpen, { enabled: true, amount: 150, radius: 30, threshold: -10000, slopeLimit: 15 })
}
const noise = (e: EffectParams) =>
  Object.assign(e.noise, { enabled: true, amplitude: 40, scale: 300, octaves: 5, seed: 7, threshold: 200, fade: 100, slope: 5, slopeFade: 5, shoreFade: 300 })
const all: Partial<Case> = {
  effects: (e) => {
    blurSharpen(e)
    e.blur.slopeLimit = 60
    e.sharpen.slopeLimit = 30
    noise(e)
  },
  water: (w) => {
    w.landOffset = 5
  },
  thinWater: true,
  waterLines: true,
  bathymetry: true,
  correction: true,
}

export const CASES: Case[] = [
  { name: 'water stages (defaults)' },
  { name: 'blur, slope limit', relief: 0.05, effects: e => Object.assign(e.blur, { enabled: true, radius: 200, threshold: 10000, slopeLimit: 10 }) },
  { name: 'blur, slope + elevation limit', relief: 0.1, effects: e => Object.assign(e.blur, { enabled: true, amount: 70, radius: 200, threshold: 60, fade: 30, slopeLimit: 30 }) },
  { name: 'sharpen, slope limit', relief: 0.1, effects: e => Object.assign(e.sharpen, { enabled: true, amount: 200, radius: 40, threshold: 20, fade: 20, slopeLimit: 10 }) },
  { name: 'blur + sharpen, slope limits', relief: 0.1, effects: slopeLimits },
  { name: 'blur', effects: e => Object.assign(e.blur, { enabled: true, amount: 100, radius: 60, threshold: 800, fade: 200 }) },
  { name: 'sharpen', effects: e => Object.assign(e.sharpen, { enabled: true, amount: 200, radius: 40, threshold: 300, fade: 100 }) },
  { name: 'blur + sharpen', effects: blurSharpen },
  { name: 'noise', effects: noise },
  { name: 'noise, no threshold or slope', effects: e => Object.assign(e.noise, { enabled: true, amplitude: 20, scale: 200, octaves: 4, seed: 1, threshold: 0, fade: 0, slope: 0, slopeFade: 5, shoreFade: 100 }) },
  {
    name: 'depths + profiles',
    water: (w) => {
      w.depthOcean = 120
      w.depthFresh = 15
      w.ocean.water = clone(PROFILE_PRESETS.convex)
      w.ocean.waterWidth = 400
      w.fresh.water = clone(PROFILE_PRESETS.quint)
      w.fresh.waterWidth = 80
    },
  },
  {
    name: 'land profiles + land offset',
    water: (w) => {
      w.ocean.land = clone(PROFILE_PRESETS.cubic)
      w.ocean.landWidth = 300
      w.fresh.land = clone(PROFILE_PRESETS.concave)
      w.fresh.landWidth = 60
      w.landOffset = 8
    },
  },
  { name: 'thin water + water lines', thinWater: true, waterLines: true },
  { name: 'water lines, 60 m wide', waterLines: true, lineWidth: 60 },
  { name: 'water lines, wide fresh band', thinWater: true, waterLines: true, water: w => w.fresh.waterWidth = 100 },
  { name: 'water lines alone, wide fresh band', waterLines: true, lineWidth: 60, water: w => w.fresh.waterWidth = 100 },
  { name: 'gentle land, wide sea band', thinWater: true, waterLines: true, relief: 0.05, water: w => w.ocean.waterWidth = 500 },
  { name: 'fresh bank, narrow band', thinWater: true, water: w => w.fresh.waterWidth = 1 },
  { name: 'fresh bank, no band', water: w => w.fresh.waterWidth = 0 },
  { name: 'no fresh bank', thinWater: true, waterLines: true, water: w => w.fresh.landWidth = 0 },
  { name: 'bathymetry', bathymetry: true },
  { name: 'bathymetry, no least depth', bathymetry: true, water: w => w.depthOcean = 0 },
  { name: 'bathymetry, least depth 150 m', bathymetry: true, water: w => w.depthOcean = 150 },
  { name: 'depth correction', correction: true },
  { name: 'everything without erosion', ...all },
  { name: 'low sea level', thinWater: true, waterLines: true, seaLevel: -28 },
  { name: 'low sea level, everything', ...all, seaLevel: -28 },
  { name: 'hydraulic erosion', erosion: { hydraulic: true, seed: 3 } },
  { name: 'thermal erosion (after sharpen)', effects: blurSharpen, erosion: { thermal: true, talusAngle: 30 } },
  { name: 'everything', ...all, erosion: { hydraulic: true, thermal: true } },
  { name: 'everything, max travel 500 m', ...all, erosion: { hydraulic: true, thermal: true, maxTravel: 500, brushRadius: 30 } },
]

/** Hydraulic erosion is reported only; thermal erosion alone is local and deterministic, so it is checked */
export const reportOnly = (c: Case) => !!c.erosion?.hydraulic

const waterDefaults = (): WaterStageParams => ({
  depthOcean: 40,
  depthFresh: 40,
  ocean: { waterWidth: 160, landWidth: 50, water: clone(PROFILE_PRESETS.sine), land: [] },
  fresh: { waterWidth: 10, landWidth: 20, water: clone(PROFILE_PRESETS.sine), land: [] },
  landOffset: 0,
})

export const LINE_WIDTH_M = 10

/** Parameters of a case: the effects, water stage and erosion settings, as the app would pass them */
export const caseParams = (c: Case) => {
  const effects = clone(EFFECT_DEFAULTS)
  c.effects?.(effects)
  const water = waterDefaults()
  c.water?.(water)
  const erosion: ErosionParams | null = c.erosion ? { ...EROSION_DEFAULTS, ...c.erosion } : null
  return { effects, water, erosion, table: profileTable(water.ocean, water.fresh) }
}

/** What of the narrow water the surface is made with */
export const levelOptions = (c: Case): WaterLevelOptions => ({ thinWater: !!c.thinWater, waterLines: !!c.waterLines, lineWidth: c.lineWidth ?? LINE_WIDTH_M })

/** Water stage settings of a DL chunk (renderOutput's waterSettings) */
export const stageSettings = (c: Case, w: WaterStageParams, spacing: number): WaterStageSettings => ({
  seaLevel: c.seaLevel ?? 0,
  depthOcean: w.depthOcean,
  depthFresh: w.depthFresh,
  widthOcean: w.ocean.waterWidth,
  widthFresh: w.fresh.waterWidth,
  landWidthOcean: w.ocean.landWidth,
  landWidthFresh: w.fresh.landWidth,
  landOffset: w.landOffset,
  useBathymetry: !!c.bathymetry,
  spacing,
})

export interface Diff {
  max: number
  /** Sample (x, y) of the largest difference, in core coordinates */
  at: [number, number]
  mean: number
  p99: number
  /** Share of samples with no difference at all (%) */
  exact: number
  nan: number
}

/** Difference of a and b over the core: nx × ny samples starting at `offset` in rows of `stride` */
export const diff = (a: Float32Array, b: Float32Array, { nx, ny }: { nx: number, ny: number }, stride = nx, offset = 0): Diff => {
  const d = new Float64Array(nx * ny)
  let max = 0
  let at: [number, number] = [0, 0]
  let sum = 0
  let nan = 0
  let exact = 0
  let m = 0
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const i = offset + y * stride + x
      const v = Math.abs(a[i]! - b[i]!)
      if (!Number.isFinite(v)) {
        nan++
        continue
      }
      if (v === 0) exact++
      d[m++] = v
      sum += v
      if (v > max) {
        max = v
        at = [x, y]
      }
    }
  }
  const sorted = d.subarray(0, m).sort()
  return { max, at, mean: m ? sum / m : 0, p99: m ? sorted[Math.floor(m * 0.99)]! : 0, exact: 100 * exact / (nx * ny), nan }
}

const num = (v: number) => (v === 0 ? '0' : v.toPrecision(3)).padStart(9)

/** One line of the report */
export const line = (name: string, r: Diff, verdict: string, extra = '') =>
  `${verdict.padEnd(6)} ${name.padEnd(34)} max ${num(r.max)} at ${String(r.at).padEnd(9)} mean ${num(r.mean)}  p99 ${num(r.p99)}  exact ${r.exact.toFixed(1).padStart(5)}%  nan ${r.nan}${extra}`

/** Verdict of a case: PASS / FAIL against the tolerance (m), or INFO for the cases reported only */
export const verdict = (c: Case, r: Diff, tolerance: number) =>
  reportOnly(c) ? 'INFO' : r.nan === 0 && r.max <= tolerance ? 'PASS' : 'FAIL'
