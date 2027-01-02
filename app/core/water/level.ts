/**
 * One shape and one surface for all fresh water (wasm/pipeline_lib/src/water_level.rs): the polygons, the water narrower
 * than the grid and the waterway lines, with a level that only falls on the way to the sea.
 *
 * The surface depends on water far away (the way down to the sea), so it is worked out once on a grid of the whole area: by
 * the Preview for itself, and by each DL for its chunks (core/dl/waterSurface.ts), which take it from there (sampleLevel) and
 * make only the shape on their own grid.
 * Call `await init()` of pipeline_lib before use.
 */
import { WaterLevel } from '~~/wasm/pipeline_lib/pkg'
import { buildFreshMesh } from './freshMesh'
import { buildWaterLook, SEA_PARTS } from './look'
import { PROFILE_LIMITS } from './profile'
import { WATER_OCEAN } from './rasterize'
import { globalIndex, globalN } from '~/core/grid/sampleGrid'
import type { RasterSize, SampleGrid } from '~/types/grid'
import type { PackedWaterLevel, WaterLevelFields, WaterLevelGrid, WaterLevelInput, WaterLevelRows, WaterLevelSetup, WaterLook } from '~/types/water'

/** Samples handed over at a time: the copies in the Wasm memory, which never shrinks, stay small */
const PART_SAMPLES = 1 << 20
/** Samples around a DL chunk that the shape of its water depends on: DAM_SAMPLES in water_level.rs and a little more */
export const LEVEL_REACH_PX = 64
/** And so many m, for the middle of the water (MIDDLE_MOST in water_level.rs): its way there, and from there to the edges */
export const LEVEL_REACH_M = 225
/** Fields hold more than this (m) where there is no water near, no way to the sea or no level */
const NOWHERE = 1e5
const FAR = 1e6

/** buildWaterLook, or what does it elsewhere. shape and half may be transferred, sea may not */
type LookOf<T> = (shape: Float32Array, half: Float32Array, sea: Uint8Array, size: RasterSize, spacing: number) => T

/** For WaterLevelSetup: a chunk of a download decides about the same samples as the whole output */
export const oddStart = (g: SampleGrid) => ({ x: globalIndex(g, 0, 'x') % 2 !== 0, y: globalIndex(g, 0, 'y') % 2 !== 0 })

/** The computation in parts: rows in order, then one of the ends. free() when done */
export class WaterLevelBuild {
  private readonly builder: WaterLevel
  /** The sea and the distance to it (SEA_PARTS), kept for the drawn surface */
  private sea?: Uint8Array
  private added = 0

  constructor(private readonly setup: WaterLevelSetup) {
    const { size, spacing, lines, options } = setup
    // As far from the water as the widest bank goes
    const reach = PROFILE_LIMITS.fresh.land + 2 * spacing
    this.builder = new WaterLevel(size.width, size.height, spacing, setup.seaLevel, reach, options.waterLines ? lines : new Float32Array(0), options.lineWidth)
  }

  add(r: WaterLevelRows) {
    const { size, spacing } = this.setup
    this.sea ??= new Uint8Array(size.width * size.height)
    for (let i = 0; i < r.mask.length; i++) this.sea[this.added + i] = (r.mask[i]! & WATER_OCEAN) !== 0 ? 0 : Math.min(Math.max(Math.ceil(r.toOcean[i]! / spacing * SEA_PARTS), 1), 255)
    this.added += r.mask.length
    const none = this.setup.options.thinWater ? undefined : new Float32Array(r.mask.length).fill(FAR)
    this.builder.add_rows(r.mask, r.heights, r.sdf, r.toOcean, r.toFresh, none ?? r.thinDist, r.thinHalf)
  }

  /**
   * Everything the preview draws the water from: the fields for the shader's texture in one array, the surface and its look.
   * `lookOf` may hand its fields to a worker, which then works beside the rest
   */
  finishPacked<T>(lookOf: LookOf<T>): Omit<PackedWaterLevel, 'look'> & { look: T } {
    this.builder.finish_shape()
    const { size, spacing, seaLevel, options } = this.setup
    const data = new Float32Array(4 * size.width * size.height)
    // Each a copy as large as the grid
    const put = (k: number, v: Float32Array) => {
      for (let i = 0; i < v.length; i++) data[4 * i + k] = v[i]!
      return v
    }
    const sea = this.sea ?? new Uint8Array(size.width * size.height).fill(255)
    const look = lookOf(put(0, this.builder.shape()), this.builder.half(), sea, size, spacing)
    this.builder.finish_mouths()
    put(3, this.halfForStage())
    this.builder.finish_level()
    put(1, this.builder.level())
    put(2, this.builder.path())
    return { options, data, mesh: buildFreshMesh(data, sea, size, spacing, seaLevel), look }
  }

  finish(): WaterLevelFields {
    this.builder.finish()
    return { ...this.shape(), level: this.builder.level(), path: this.builder.path() }
  }

  /** The shape alone, for a grid that takes the surface from another */
  finishShape() {
    this.builder.finish_shape()
    return this.shape()
  }

  private halfForStage() {
    return this.builder.half_for_stage(this.setup.odd.x, this.setup.odd.y)
  }

  private shape() {
    return { shape: this.builder.shape(), half: this.halfForStage() }
  }

  free() {
    this.builder.free()
  }
}

/** The input in parts of whole rows, as views into it */
export const levelRows = function* ({ mask, heights, fields, thin }: Omit<WaterLevelInput, 'lines' | 'options' | 'seaLevel'>, width: number): Generator<WaterLevelRows> {
  const part = Math.max(Math.floor(PART_SAMPLES / width), 1) * width
  for (let i = 0; i < mask.length; i += part) {
    const rows = (v: Float32Array) => v.subarray(i, i + part)
    yield {
      mask: mask.subarray(i, i + part),
      heights: rows(heights),
      sdf: rows(fields.sdf),
      toOcean: rows(fields.toOcean),
      toFresh: rows(fields.toFresh),
      thinDist: rows(thin.thinDist),
      thinHalf: rows(thin.thinHalf),
    }
  }
}

const build = <T>(input: WaterLevelInput, g: SampleGrid, end: (b: WaterLevelBuild) => T): T => {
  const b = new WaterLevelBuild({ size: { width: g.width, height: g.height }, odd: oddStart(g), spacing: g.spacing, lines: input.lines, options: input.options, seaLevel: input.seaLevel })
  try {
    for (const rows of levelRows(input, g.width)) b.add(rows)
    return end(b)
  } finally {
    b.free()
  }
}

export const buildPackedWaterLevel = (input: WaterLevelInput, g: SampleGrid) => build(input, g, b => b.finishPacked(buildWaterLook))

/** The same with the look made in a worker beside the rest */
export const buildPackedWaterLevelBeside = (input: WaterLevelInput, g: SampleGrid, lookOf: LookOf<Promise<WaterLook>>): Promise<PackedWaterLevel> =>
  withLook(build(input, g, b => b.finishPacked(lookOf)))

export const withLook = async ({ look, ...rest }: Omit<PackedWaterLevel, 'look'> & { look: Promise<WaterLook> }): Promise<PackedWaterLevel> => ({ ...rest, look: await look })

export const buildWaterLevel = (input: WaterLevelInput, g: SampleGrid) => build(input, g, b => b.finish())
export const buildWaterShape = (input: WaterLevelInput, g: SampleGrid) => build(input, g, b => b.finishShape())

/** Its buffers, to transfer it */
export const packedLevelBuffers = ({ data, mesh, look }: PackedWaterLevel) =>
  [data.buffer, mesh.positions.buffer, mesh.indices.buffer, look.data.buffer] as ArrayBuffer[]

/** The buffers of an input but for the heights, to transfer it to a worker and back */
export const levelInputBuffers = ({ mask, fields, thin, lines }: Omit<WaterLevelInput, 'heights'>) =>
  [mask, fields.sdf, fields.toOcean, fields.toFresh, thin.thinDist, thin.thinHalf, lines].map(v => v.buffer as ArrayBuffer)

/** A surface with the grid it is on, for sampleLevel */
export const levelOnGrid = ({ level, path, half }: Pick<WaterLevelFields, 'level' | 'path' | 'half'>, g: SampleGrid): WaterLevelGrid =>
  ({ level, path, half, width: g.width, height: g.height, spacing: g.spacing, centerX: g.padding + (g.nx - 1) / 2, centerY: g.padding + (g.ny - 1) / 2 })

/** The same from what the preview draws */
export const levelGridOf = ({ data }: PackedWaterLevel, g: SampleGrid): WaterLevelGrid => {
  const n = data.length / 4
  const level = new Float32Array(n)
  const path = new Float32Array(n)
  const half = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    level[i] = data[4 * i + 1]!
    path[i] = data[4 * i + 2]!
    half[i] = data[4 * i + 3]!
  }
  return levelOnGrid({ level, path, half }, g)
}

/** Where sample i of a grid (or a chunk of it) lies on a level grid of the same area, along one axis */
const onLevel = (l: WaterLevelGrid, g: SampleGrid, i: number, axis: 'x' | 'y') =>
  (globalIndex(g, i, axis) - (globalN(g, axis) - 1) / 2) * (g.spacing / l.spacing) + (axis === 'x' ? l.centerX : l.centerY)

/** The part of a level grid that the samples of a chunk need */
export const cropLevel = (l: WaterLevelGrid, g: SampleGrid): WaterLevelGrid => {
  const range = (axis: 'x' | 'y', n: number, side: number) => {
    const from = Math.min(Math.max(Math.floor(onLevel(l, g, 0, axis)) - 1, 0), side - 1)
    const to = Math.min(Math.max(Math.ceil(onLevel(l, g, n - 1, axis)) + 1, from), side - 1)
    return [from, to - from + 1] as const
  }
  const [x0, width] = range('x', g.width, l.width)
  const [y0, height] = range('y', g.height, l.height)
  const cut = (v: Float32Array) => {
    const out = new Float32Array(width * height)
    for (let y = 0; y < height; y++) out.set(v.subarray((y0 + y) * l.width + x0, (y0 + y) * l.width + x0 + width), y * width)
    return out
  }
  return { level: cut(l.level), path: cut(l.path), half: cut(l.half), width, height, spacing: l.spacing, centerX: l.centerX - x0, centerY: l.centerY - y0 }
}

/**
 * Level and way to the sea at the samples of a grid near its water (`shape`): linear between the samples of the level grid
 * that hold one; exactly theirs when the two grids are the same. In the sea (`mask`) the path is the distance to the
 * beds of the rivers, which is negative (WaterLevel::path), and the two do not mix
 */
export const sampleLevel = (l: WaterLevelGrid, g: SampleGrid, { shape, half }: Pick<WaterLevelFields, 'shape' | 'half'>, mask: Uint8Array): WaterLevelFields => {
  const { width, height } = g
  const level = new Float32Array(width * height).fill(FAR)
  const path = new Float32Array(width * height).fill(FAR)
  const at = new Int32Array(4)
  const share = new Float64Array(4)
  // inSea: only of the samples in the sea; false: those count as 0
  const mean = (v: Float32Array, inSea: boolean | null) => {
    let sum = 0
    let weight = 0
    for (let k = 0; k < 4; k++) {
      const c = v[at[k]!]!
      if (share[k]! <= 0 || c >= NOWHERE || (inSea && l.path[at[k]!]! >= 0)) continue
      sum += share[k]! * (inSea === false ? Math.max(c, 0) : c)
      weight += share[k]!
    }
    return weight > 0 ? sum / weight : FAR
  }
  for (let y = 0; y < height; y++) {
    const v = onLevel(l, g, y, 'y')
    if (v < 0 || v > l.height - 1) continue
    const y0 = Math.min(Math.floor(v), Math.max(l.height - 2, 0))
    const ty = v - y0
    const down = l.height > 1 ? l.width : 0
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const sea = (mask[i]! & WATER_OCEAN) !== 0
      if (shape[i]! >= NOWHERE && !sea) continue
      const u = onLevel(l, g, x, 'x')
      if (u < 0 || u > l.width - 1) continue
      const x0 = Math.min(Math.floor(u), Math.max(l.width - 2, 0))
      const tx = u - x0
      const k = y0 * l.width + x0
      const right = l.width > 1 ? 1 : 0
      at[0] = k
      at[1] = k + right
      at[2] = k + down
      at[3] = k + down + right
      share[0] = (1 - tx) * (1 - ty)
      share[1] = tx * (1 - ty)
      share[2] = (1 - tx) * ty
      share[3] = tx * ty
      if (sea) half[i] = mean(l.half, true)
      level[i] = mean(l.level, null)
      path[i] = mean(l.path, sea)
    }
  }
  return { shape, half, level, path }
}
