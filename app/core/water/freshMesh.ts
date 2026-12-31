/**
 * The drawn surface of the fresh water: the cells of the sample grid that its one shape (level.ts) touches, with a vertex
 * per sample. The vertex shader lifts them to the level, the fragment shader cuts them at the shoreline. Without
 * three.js, so that the workers can make it next to the level
 */
import { PROFILE_LIMITS } from './profile'
import type { RasterSize } from '~/types/grid'
import type { FreshMesh } from '~/types/water'

/** Level water in blocks of this side (cells) is drawn as a fan around the middle with all samples of its edge, so that no gap opens beside it */
const BLOCK = 32
/** Levels this close (m) count as the same */
const LEVEL_M = 0.01
/** No surface between two waters farther apart in height than this (m, samples): over a dam */
const WALL_M = 12
const WALL_SAMPLES = 2.5
const NOWHERE = 1e5

/** Typed array that grows */
class Growing<T extends Uint16Array | Uint32Array> {
  length = 0
  constructor(private data: T, private readonly make: (n: number) => T) {}

  /** Room for n more */
  reserve(n: number) {
    if (this.length + n <= this.data.length) return
    const grown = this.make(Math.max(2 * this.data.length, this.length + n))
    grown.set(this.data)
    this.data = grown
  }

  push(v: number) {
    this.data[this.length++] = v
  }

  done() {
    return this.data.slice(0, this.length) as T
  }
}

/** data: PackedWaterLevel; sea: 0 on the samples in the sea; spacing and seaLevel in m */
export const buildFreshMesh = (data: Float32Array, sea: Uint8Array, { width, height }: RasterSize, spacing: number, seaLevel: number): FreshMesh => {
  const positions = new Growing(new Uint16Array(4096), n => new Uint16Array(n))
  const indices = new Growing(new Uint32Array(4096), n => new Uint32Array(n))
  const wall = Math.max(WALL_M, WALL_SAMPLES * spacing)
  const shape = (i: number) => data[4 * i]!
  // Vertices of the rows of the blocks at hand, + 1 (0: none yet); the last row is the first one of the next blocks
  const vertices = new Uint32Array((BLOCK + 1) * width)
  const vertex = (row: number, x: number, y: number) => {
    const k = row * width + x
    if (!vertices[k]) {
      positions.reserve(2)
      positions.push(x)
      positions.push(y)
      vertices[k] = positions.length / 2
    }
    return vertices[k] - 1
  }

  const isDrawn = (i: number) => {
    let low = Infinity
    let high = -Infinity
    let wet = false
    for (let c = 0; c < 4; c++) {
      const k = i + (c & 1) + (c >> 1) * width
      if (shape(k) < 0) wet = true
      const level = data[4 * k + 1]!
      if (sea[k] === 0 || level >= NOWHERE) continue
      low = Math.min(low, level)
      high = Math.max(high, level)
    }
    return wet && !(high - low > wall)
  }

  /** Under water all over, at one level, and out of the reach of the sea, which would pull it down */
  const isLevel = (x0: number, y0: number) => {
    const level = data[4 * (y0 * width + x0) + 1]!
    const isSeaLevel = level <= seaLevel
    for (let y = y0; y <= y0 + BLOCK; y++) {
      for (let i = y * width + x0; i <= y * width + x0 + BLOCK; i++) {
        if (shape(i) >= 0 || sea[i] === 0 || Math.abs(data[4 * i + 1]! - level) > LEVEL_M || (!isSeaLevel && data[4 * i + 2]! <= PROFILE_LIMITS.ocean.water)) return false
      }
    }
    return true
  }

  for (let y0 = 0; y0 < height - 1; y0 += BLOCK) {
    const rows = Math.min(BLOCK, height - 1 - y0)
    for (let x0 = 0; x0 < width - 1; x0 += BLOCK) {
      const columns = Math.min(BLOCK, width - 1 - x0)
      if (rows === BLOCK && columns === BLOCK && isLevel(x0, y0)) {
        const middle = vertex(BLOCK / 2, x0 + BLOCK / 2, y0 + BLOCK / 2)
        const edge = (k: number): [number, number] => {
          const [side, at] = [Math.floor(k / BLOCK) % 4, k % BLOCK]
          return side === 0 ? [at, 0] : side === 1 ? [BLOCK, at] : side === 2 ? [BLOCK - at, BLOCK] : [0, BLOCK - at]
        }
        indices.reserve(12 * BLOCK)
        for (let k = 0; k < 4 * BLOCK; k++) {
          const [ax, ay] = edge(k)
          const [bx, by] = edge(k + 1)
          indices.push(middle)
          indices.push(vertex(ay, x0 + ax, y0 + ay))
          indices.push(vertex(by, x0 + bx, y0 + by))
        }
        continue
      }
      for (let r = 0; r < rows; r++) {
        for (let x = x0; x < x0 + columns; x++) {
          if (!isDrawn((y0 + r) * width + x)) continue
          const [a, b, c, d] = [vertex(r, x, y0 + r), vertex(r, x + 1, y0 + r), vertex(r + 1, x, y0 + r + 1), vertex(r + 1, x + 1, y0 + r + 1)]
          indices.reserve(6)
          for (const v of [a, c, b, b, c, d]) indices.push(v)
        }
      }
    }
    vertices.copyWithin(0, rows * width, (rows + 1) * width)
    vertices.fill(0, width)
  }
  return { positions: positions.done(), indices: indices.done() }
}
