/**
 * Cuts the fresh water triangles of the preview so that the surface follows the terrain in 3D. The polygons have corners
 * on the banks only, and the surface is straight in between: in the mountains the valley floor would rise through it and
 * break the river up.
 *
 * The triangles are cut along the lines of a quadtree over the samples: a square stays whole where its terrain is level
 * (lakes, slow rivers) and is cut down to single samples where it is not. The lines are the same for all triangles, so
 * their shared edges stay together; where a large square meets smaller ones the two sides differ by less than the
 * tolerance. The sea has one height everywhere and stays as it is
 */
import type { SampleGrid } from '~/types/grid'
import type { Pt } from '~/types/geometry'
import type { WaterMesh } from '~/types/water'

/** What the cutting needs of the grid */
export type WaterGrid = Pick<SampleGrid, 'width' | 'height'>

/** Type of the fresh water vertices (the mask bit) */
const FRESH = 2
/** A square counts as level when its heights differ by less than this (m) */
const LEVEL_M = 0.5
/** Most triangles; with more, the tolerance grows */
const MAX_TRIANGLES = 400_000
/** Squares of this size and larger have their height range worked out ahead */
const TABLE_SIZE = 8

/** heights: the terrain on the same grid; onShare: called with the share done (0–1) at every triangle */
export const refineWaterMesh = (mesh: WaterMesh, grid: WaterGrid, heights: Float32Array, onShare?: (share: number) => void): WaterMesh => {
  if (!mesh.types.includes(FRESH)) return mesh
  const range = heightRanges(grid, heights)
  const max = Math.max(MAX_TRIANGLES, mesh.indices.length)
  // A try that takes too many triangles starts over: the next one takes what is left of the share
  let share = 0
  for (let tolerance = LEVEL_M; ; tolerance *= 2) {
    const start = share
    const cut = cutMesh(mesh, grid, range, tolerance, max, onShare && ((s) => {
      share = start + (1 - start) * s
      onShare(share)
    }))
    if (cut) return cut
  }
}

/** undefined when it takes more triangles than max */
const cutMesh = (mesh: WaterMesh, { width, height }: WaterGrid, range: (x: number, y: number, size: number) => number, tolerance: number, max: number, onShare?: (share: number) => void): WaterMesh | undefined => {
  const positions: number[] = []
  const types: number[] = []
  const indices: number[] = []
  const add = (polygon: Pt[], type: number) => {
    const base = types.length
    for (const p of polygon) {
      positions.push(p.x, p.y)
      types.push(type)
    }
    for (let i = 1; i + 1 < polygon.length; i++) indices.push(base, base + i, base + i + 1)
  }
  /** The part of a polygon in the square from x, y on; false when there are too many triangles */
  const cut = (polygon: Pt[], x: number, y: number, size: number): boolean => {
    if (polygon.length < 3) return true
    if (size <= 1 || range(x, y, size) < tolerance) {
      add(polygon, FRESH)
      return indices.length <= max * 3
    }
    const half = size / 2
    const [left, right] = split(polygon, 'x', x + half)
    const [a, b] = split(left, 'y', y + half)
    const [c, d] = split(right, 'y', y + half)
    return cut(a, x, y, half) && cut(b, x, y + half, half) && cut(c, x + half, y, half) && cut(d, x + half, y + half, half)
  }
  const root = 2 ** Math.ceil(Math.log2(Math.max(width, height)))
  for (let t = 0; t < mesh.indices.length; t += 3) {
    onShare?.(t / mesh.indices.length)
    const type = mesh.types[mesh.indices[t]!]!
    let polygon = [0, 1, 2].map((k) => {
      const i = mesh.indices[t + k]!
      return { x: mesh.positions[i * 2]!, y: mesh.positions[i * 2 + 1]! }
    })
    if (type !== FRESH) {
      add(polygon, type)
      continue
    }
    // The polygons reach beyond the grid, where nothing is shown
    polygon = split(split(polygon, 'x', 0)[1], 'x', width - 1)[0]
    polygon = split(split(polygon, 'y', 0)[1], 'y', height - 1)[0]
    if (polygon.length < 3) continue
    // Start at the smallest square around it
    const xs = polygon.map(p => p.x)
    const ys = polygon.map(p => p.y)
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
    let size = 1
    while (size < root && (x1 > (Math.floor(x0 / size) + 1) * size || y1 > (Math.floor(y0 / size) + 1) * size)) size *= 2
    if (!cut(polygon, Math.floor(x0 / size) * size, Math.floor(y0 / size) * size, size)) return undefined
  }
  return { positions: new Float32Array(positions), types: new Uint8Array(types), indices: new Uint32Array(indices) }
}

/** The parts of a convex polygon below and above a line across an axis */
const split = (polygon: Pt[], axis: 'x' | 'y', at: number): [Pt[], Pt[]] => {
  let below = false
  let above = false
  for (const p of polygon) {
    if (p[axis] < at) below = true
    else if (p[axis] > at) above = true
  }
  if (!above) return [polygon, []]
  if (!below) return [[], polygon]
  const low: Pt[] = []
  const high: Pt[] = []
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!
    const b = polygon[(i + 1) % polygon.length]!
    if (a[axis] <= at) low.push(a)
    if (a[axis] >= at) high.push(a)
    if ((a[axis] < at && b[axis] > at) || (a[axis] > at && b[axis] < at)) {
      const t = (at - a[axis]) / (b[axis] - a[axis])
      const p = axis === 'x' ? { x: at, y: a.y + (b.y - a.y) * t } : { x: a.x + (b.x - a.x) * t, y: at }
      low.push(p)
      high.push(p)
    }
  }
  return [low, high]
}

/** Highest minus lowest height of the squares of the quadtree, their borders included */
const heightRanges = ({ width, height }: WaterGrid, heights: Float32Array) => {
  let lowest = 0
  let highest = 0
  const scan = (x: number, y: number, size: number) => {
    lowest = Infinity
    highest = -Infinity
    for (let j = y; j <= Math.min(y + size, height - 1); j++) {
      for (let i = x; i <= Math.min(x + size, width - 1); i++) {
        const v = heights[j * width + i]!
        if (v < lowest) lowest = v
        if (v > highest) highest = v
      }
    }
  }
  // One table of [lowest, highest] for each size from TABLE_SIZE on, each from the one before
  const tables: { columns: number, rows: number, values: Float32Array }[] = []
  for (let size = TABLE_SIZE; ; size *= 2) {
    const columns = Math.ceil(width / size)
    const rows = Math.ceil(height / size)
    const values = new Float32Array(columns * rows * 2)
    const finer = tables[tables.length - 1]
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        if (!finer) {
          scan(c * size, r * size, size)
        } else {
          lowest = Infinity
          highest = -Infinity
          for (let j = r * 2; j < Math.min(r * 2 + 2, finer.rows); j++) {
            for (let i = c * 2; i < Math.min(c * 2 + 2, finer.columns); i++) {
              const k = (j * finer.columns + i) * 2
              lowest = Math.min(lowest, finer.values[k]!)
              highest = Math.max(highest, finer.values[k + 1]!)
            }
          }
        }
        values[(r * columns + c) * 2] = lowest
        values[(r * columns + c) * 2 + 1] = highest
      }
    }
    tables.push({ columns, rows, values })
    if (columns === 1 && rows === 1) break
  }
  return (x: number, y: number, size: number) => {
    if (size < TABLE_SIZE) {
      scan(x, y, size)
      return highest - lowest
    }
    const table = tables[Math.min(Math.log2(size / TABLE_SIZE), tables.length - 1)]!
    const k = (Math.min(Math.floor(y / size), table.rows - 1) * table.columns + Math.min(Math.floor(x / size), table.columns - 1)) * 2
    return table.values[k + 1]! - table.values[k]!
  }
}
