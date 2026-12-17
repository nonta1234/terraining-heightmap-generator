/**
 * The edge of the fresh water surface as arrays, without three.js, so that the fetch worker can make it (waterSurface.ts);
 * geometry.ts turns them into the geometry
 */
import type { RasterSize } from '~/types/grid'
import type { ShoreStrip } from '~/types/water'

/** Most land samples the strip covers beyond MIN_SHORE_SAMPLES from the water */
const MAX_SHORE_VERTICES = 300_000
/** How far (samples) the strip goes into the land at least */
const MIN_SHORE_SAMPLES = 2

/**
 * The edge of the fresh water surface: the polygons end at the mapped shoreline, somewhere between the water samples and the
 * land samples, and leave a gap to the carved slope; this strip carries the surface on into the land, where the ground
 * cuts it (waterVertexShader with SHORE). It reaches over a cell of the 3D mesh (reach, samples), as the mesh slopes down to the water from
 * as far away. undefined without a shore
 */
export const shoreStrip = (mask: Uint8Array, { width, height }: RasterSize, reach: number): ShoreStrip | undefined => {
  const isWater = (i: number) => (mask[i]! & 3) !== 0
  const forNeighbors = (key: number, visit: (n: number, beside: boolean) => void) => {
    const [x, y] = [key % width, Math.floor(key / width)]
    for (let j = Math.max(y - 1, 0); j <= Math.min(y + 1, height - 1); j++) {
      for (let i = Math.max(x - 1, 0); i <= Math.min(x + 1, width - 1); i++) {
        if (i !== x || j !== y) visit(j * width + i, i === x || j === y)
      }
    }
  }
  // Land samples of the strip with the water sample whose level they take: first those next to fresh water, the ones beside it before the diagonal ones
  const banks = new Map<number, number>()
  for (const side of [true, false]) {
    for (let i = 0; i < mask.length; i++) {
      if ((mask[i]! & 3) !== 2) continue
      forNeighbors(i, (n, beside) => {
        if (beside === side && mask[n] === 0 && !banks.has(n)) banks.set(n, i)
      })
    }
  }
  if (!banks.size) return undefined
  let ring = [...banks.keys()]
  for (let r = 1; r < Math.max(reach, MIN_SHORE_SAMPLES); r++) {
    if (r >= MIN_SHORE_SAMPLES && banks.size > MAX_SHORE_VERTICES) break
    const next: number[] = []
    for (const key of ring) {
      const bank = banks.get(key)!
      forNeighbors(key, (n) => {
        if (mask[n] !== 0 || banks.has(n)) return
        banks.set(n, bank)
        next.push(n)
      })
    }
    ring = next
  }

  const vertices = new Map<number, number>()
  const positions: number[] = []
  const bankAt: number[] = []
  const types: number[] = []
  const indices: number[] = []
  const vertex = (key: number) => {
    let v = vertices.get(key)
    if (v !== undefined) return v
    v = types.length
    vertices.set(key, v)
    const bank = banks.get(key) ?? key
    // z: 1 on land, where the surface ends in the ground
    positions.push(key % width, Math.floor(key / width), isWater(key) ? 0 : 1)
    bankAt.push(bank % width, Math.floor(bank / width))
    types.push((mask[bank]! & 1) !== 0 ? 1 : 2)
    return v
  }
  const covered = (i: number) => isWater(i) ? (mask[i]! & 4) === 0 : banks.has(i)
  const cells = new Set<number>()
  const addCellsAround = (key: number) => {
    const [x, y] = [key % width, Math.floor(key / width)]
    for (const [cx, cy] of [[x - 1, y - 1], [x, y - 1], [x - 1, y], [x, y]] as const) {
      if (cx < 0 || cy < 0 || cx >= width - 1 || cy >= height - 1) continue
      const i = cy * width + cx
      if (cells.has(i)) continue
      cells.add(i)
      if (![i, i + 1, i + width, i + width + 1].every(covered)) continue
      const [a, b, c, d] = [vertex(i), vertex(i + 1), vertex(i + width), vertex(i + width + 1)]
      indices.push(a, c, b, b, c, d)
    }
  }
  for (const key of banks.keys()) addCellsAround(key)
  // One cell into the water too: the polygons may leave out a corner between its samples
  for (const key of [...vertices.keys()]) if (isWater(key)) addCellsAround(key)
  if (!indices.length) return undefined
  return {
    positions: new Float32Array(positions),
    banks: new Float32Array(bankAt),
    types: new Float32Array(types),
    indices: new Uint32Array(indices),
  }
}
