/**
 * What the realistic colors of the water need to know of its surroundings: how wide the river is, and how much the water is
 * sea or fresh water around a river mouth. Four bytes per cell, for one texture filtered between the cells:
 *
 * - r: half width of the fresh water, 0..HALF_WIDE_M: narrow rivers are lighter (user decision 2026-12-31)
 * - g: sea 255, fresh water 0, 128 at a mouth between them. A wide river changes over ESTUARY_M (user decision
 *   2026-12-30), a small one over a few samples
 * - b: 0 at river mouths, 255 away from them: no foam of the sea there
 * - a: as g, but on the side of the sea over a short way only: for the opacity, so that the coast beside a mouth keeps its clear edge
 */
import { smoothstep } from '~/utils/math'
import type { RasterSize } from '~/types/grid'
import type { WaterLook } from '~/types/water'

/** Half width (m) from which on a river looks like a lake */
export const HALF_WIDE_M = 75
/** Half width (m) up to which it looks like a brook */
export const HALF_NARROW_M = 8
/** The width does not change faster than over this (m) along the water */
const EVEN_M = 40
/** How far from a mouth (m) the water changes: of a wide river, and at least (m, samples) */
const ESTUARY_M = 400
const ESTUARY_LEAST_M = 40
const ESTUARY_LEAST_SAMPLES = 3
/** The same for the opacity on the side of the sea (m) */
const CLEAR_M = 60
/** No foam of the sea this close (m, samples) to a mouth; full from twice as far on */
const MOUTH_M = 120
const MOUTH_SAMPLES = 6
/** Cells are at least this large (m): enough for colors */
const LEAST_CELL_M = 4
/** The width goes on this far beyond the water (cells), for the filter */
const MARGIN_CELLS = 2
/** Samples in the sea hold 0 in `sea`, the others their distance to it in these parts of a sample */
export const SEA_PARTS = 8

/** Mean of the values that are not 0 over a square of radius r, in place; 0 where there is none */
const evenOut = (v: Float32Array, { width, height }: RasterSize, r: number) => {
  const n = Math.max(width, height)
  const line = new Float32Array(n)
  const pass = (length: number, count: number, step: number, next: number) => {
    for (let l = 0; l < count; l++) {
      const at = l * next
      let sum = 0
      let some = 0
      const add = (k: number, sign: number) => {
        if (k < 0 || k >= length) return
        const x = v[at + k * step]!
        if (x <= 0) return
        sum += sign * x
        some += sign
      }
      for (let k = 0; k < r; k++) add(k, 1)
      let any = false
      for (let k = 0; k < length; k++) {
        add(k + r, 1)
        line[k] = some > 0 ? sum / some : 0
        if (some > 0) any = true
        // Taken away again after its last use; rounding does not add up, as the sum starts over where there is no water
        add(k - r, -1)
        if (some === 0) sum = 0
      }
      if (any) for (let k = 0; k < length; k++) v[at + k * step] = line[k]!
    }
  }
  pass(width, height, 1, width)
  pass(height, width, width, 1)
}

/** shape and halfWidth: as in WaterLevelFields; sea: as SEA_PARTS; spacing in m */
export const buildWaterLook = (shapes: Float32Array, halfWidth: Float32Array, sea: Uint8Array, size: RasterSize, spacing: number): WaterLook => {
  const step = Math.max(1, Math.ceil(LEAST_CELL_M / spacing))
  const cell = step * spacing
  const width = Math.ceil(size.width / step)
  const height = Math.ceil(size.height / step)
  const out = new Uint8Array(4 * width * height)
  /** Half width of the fresh water at a cell, 0 out of it; the shape decides whether land goes with the fresh water */
  const half = new Float32Array(width * height)
  const middle = step >> 1
  for (let y = 0, k = 0; y < height; y++) {
    for (let x = 0; x < width; x++, k++) {
      const c = Math.min(y * step + middle, size.height - 1) * size.width + Math.min(x * step + middle, size.width - 1)
      let shape = Infinity
      for (let j = y * step; j < Math.min((y + 1) * step, size.height); j++) {
        for (let i = j * size.width + x * step; i < j * size.width + Math.min((x + 1) * step, size.width); i++) {
          shape = Math.min(shape, shapes[i]!)
          if (shapes[i]! < 0) half[k] = Math.min(Math.max(half[k]!, halfWidth[i]!), HALF_WIDE_M)
        }
      }
      const isSea = sea[c] === 0
      if (isSea) half[k] = 0
      const salt = isSea || shape > sea[c]! / SEA_PARTS * spacing ? 255 : 0
      out[4 * k + 1] = salt
      out[4 * k + 2] = 255
      out[4 * k + 3] = salt
    }
  }

  /** visit(cell, distance in m) of the cells within reach (m) */
  const disc = (k: number, reach: number, visit: (k: number, d: number) => void) => {
    const r = reach / cell
    const x0 = k % width
    const y0 = (k - x0) / width
    for (let y = Math.max(0, Math.ceil(y0 - r)); y <= Math.min(height - 1, Math.floor(y0 + r)); y++) {
      const across = Math.sqrt(r * r - (y - y0) ** 2)
      for (let x = Math.max(0, Math.ceil(x0 - across)); x <= Math.min(width - 1, Math.floor(x0 + across)); x++) {
        visit(y * width + x, Math.hypot(x - x0, y - y0) * cell)
      }
    }
  }
  /** The largest circle in the water over each cell. From the middle of the water only; it is as wide as it gets on both sides of there */
  const wide = new Float32Array(width * height)
  for (let y = 0, k = 0; y < height; y++) {
    for (let x = 0; x < width; x++, k++) {
      const h = half[k]!
      if (h <= 0) continue
      wide[k] = Math.max(wide[k]!, h)
      let isMiddle = h < HALF_WIDE_M
      let isRim = false
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
        if (x + dx < 0 || y + dy < 0 || x + dx >= width || y + dy >= height) continue
        const other = half[k + dy * width + dx]!
        if (other > h + 0.3 * cell) isMiddle = false
        if (other < HALF_WIDE_M) isRim = true
      }
      if (isMiddle || (h >= HALF_WIDE_M && isRim)) {
        disc(k, h + MARGIN_CELLS * cell, (n) => {
          if (wide[n]! < h) wide[n] = h
        })
      }
    }
  }

  const mouths: number[] = []
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const k = y * width + x
      if (half[k]! <= 0) continue
      const isSea = (n: number) => half[n] === 0 && sea[Math.min(Math.floor(n / width) * step + middle, size.height - 1) * size.width + Math.min(n % width * step + middle, size.width - 1)] === 0
      if (isSea(k - 1) || isSea(k + 1) || isSea(k - width) || isSea(k + width)) mouths.push(k)
    }
  }
  const mouthWidths = mouths.map(k => wide[k]!)
  evenOut(wide, { width, height }, Math.max(1, Math.round(EVEN_M / cell)))
  const widthByte = (m: number) => Math.round(255 * Math.min(m / HALF_WIDE_M, 1))
  for (let k = 0; k < wide.length; k++) out[4 * k] = widthByte(wide[k]!)

  const least = Math.max(ESTUARY_LEAST_M, ESTUARY_LEAST_SAMPLES * spacing)
  const bare = Math.max(MOUTH_M, MOUTH_SAMPLES * spacing)
  mouths.forEach((m, i) => {
    const w = mouthWidths[i]!
    const reach = least + Math.max(ESTUARY_M - least, 0) * smoothstep(HALF_NARROW_M, HALF_WIDE_M, w)
    const clear = Math.min(reach, Math.max(CLEAR_M, ESTUARY_LEAST_SAMPLES * spacing))
    disc(m, Math.max(reach, 2 * bare), (k, d) => {
      const at = 4 * k
      out[at + 2] = Math.min(out[at + 2]!, Math.round(255 * smoothstep(bare, 2 * bare, d)))
      if (d >= reach) return
      const far = 127.5 * smoothstep(0, reach, d)
      if (out[at + 1]! >= 128) {
        const salt = Math.ceil(127.5 + far)
        if (salt < out[at + 1]!) {
          out[at + 1] = salt
          out[at] = widthByte(w)
        }
        out[at + 3] = Math.min(out[at + 3]!, Math.ceil(127.5 + 127.5 * smoothstep(0, clear, d)))
      } else {
        out[at + 1] = out[at + 3] = Math.max(out[at + 1]!, Math.floor(127.5 - far))
      }
    })
  })
  return { data: out, width, height, step }
}
