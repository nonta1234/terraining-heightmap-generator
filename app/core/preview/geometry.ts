/**
 * Geometry of the preview scene besides the terrain planes: the water surface triangles and the strips along the
 * area edges (water sides and ground cross-section)
 */
import { BufferAttribute, BufferGeometry } from 'three'
import type { RasterSize, SampleGrid } from '~/types/grid'
import type { MeshSegments } from '~/types/preview'
import type { WaterMesh } from '~/types/water'

/** Water polygons as triangles (x, y = grid coordinates, z = 0; the vertex shader lifts them to the surface) */
export const createWaterGeometry = (mesh: WaterMesh) => {
  const count = mesh.positions.length / 2
  const positions = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    positions[i * 3] = mesh.positions[i * 2]!
    positions[i * 3 + 1] = mesh.positions[i * 2 + 1]!
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setAttribute('aType', new BufferAttribute(Float32Array.from(mesh.types), 1))
  geometry.setIndex(new BufferAttribute(mesh.indices, 1))
  return geometry
}

/** The sea: one rectangle over the area (x, y = grid coordinates), which the terrain cuts at the coast */
export const createSeaGeometry = ({ padding, nx, ny }: SampleGrid) => {
  const [x0, y0, x1, y1] = [padding, padding, padding + nx - 1, padding + ny - 1]
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([x0, y0, 0, x1, y0, 0, x0, y1, 0, x1, y1, 0]), 3))
  geometry.setAttribute('aType', new BufferAttribute(new Float32Array(4).fill(1), 1))
  geometry.setIndex([0, 2, 1, 1, 2, 3])
  return geometry
}

/** Most land samples the strip of createShoreGeometry covers beyond MIN_SHORE_SAMPLES from the water */
const MAX_SHORE_VERTICES = 300_000
/** How far (samples) the strip goes into the land at least */
const MIN_SHORE_SAMPLES = 2

/**
 * The edge of the fresh water surface: the polygons end at the mapped shoreline, somewhere between the water samples and the
 * land samples, and leave a gap to the carved slope; this strip carries the surface on into the land, where the ground
 * cuts it (waterVertexShader with SHORE). It reaches over a cell of the 3D mesh (reach, samples), as the mesh slopes down to the water from
 * as far away. undefined without a shore
 */
export const createShoreGeometry = (mask: Uint8Array, { width, height }: RasterSize, reach: number) => {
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
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setAttribute('aBank', new BufferAttribute(new Float32Array(bankAt), 2))
  geometry.setAttribute('aType', new BufferAttribute(new Float32Array(types), 1))
  geometry.setIndex(new BufferAttribute(new Uint32Array(indices), 1))
  return geometry
}

/**
 * The surface in the channels of the water lines: the cells of the samples within reach (m) of a line, with a vertex per
 * sample; the shader cuts it to the line width. undefined without lines
 */
export const createLineGeometry = (lineDist: Float32Array, { width, height }: RasterSize, reach: number) => {
  const near = (i: number) => lineDist[i]! <= reach
  const positions: number[] = []
  const indices: number[] = []
  // Vertices of the sample rows above and below the cells, + 1 (0: none yet)
  let above = new Uint32Array(width)
  let below = new Uint32Array(width)
  const vertex = (row: Uint32Array, x: number, y: number) => {
    if (!row[x]) row[x] = positions.push(x, y, 0) / 3
    return row[x] - 1
  }
  for (let y = 0; y < height - 1; y++) {
    for (let x = 0; x < width - 1; x++) {
      const i = y * width + x
      if (!near(i) && !near(i + 1) && !near(i + width) && !near(i + width + 1)) continue
      const [a, b, c, d] = [vertex(above, x, y), vertex(above, x + 1, y), vertex(below, x, y + 1), vertex(below, x + 1, y + 1)]
      indices.push(a, c, b, b, c, d)
    }
    ;[above, below] = [below, above]
    below.fill(0)
  }
  if (!indices.length) return undefined
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Uint16Array(positions), 3))
  geometry.setIndex(new BufferAttribute(new Uint32Array(indices), 1))
  return geometry
}

/**
 * Sides of the water and of the ground along the 4 edges of the area: a strip per edge with the vertices of the finest terrain mesh along it
 * (TerrainMesh picks those of the levels drawn, so that the strip follows the terrain's edge exactly), each as a pair (x, y = grid coordinates, z = 0 bottom /
 * 1 top). The vertex shader raises the top to the water surface where the edge is in water
 */
export const createWallGeometry = (grid: SampleGrid, segments: MeshSegments) => {
  const a = grid.padding
  const bx = grid.padding + grid.nx - 1
  const by = grid.padding + grid.ny - 1
  const edges: [number, number, number, number][] = [[a, a, bx, a], [bx, a, bx, by], [bx, by, a, by], [a, by, a, a]]
  const positions: number[] = []
  const faces: number[] = []
  const indices: number[] = []
  for (const [f, [x0, y0, x1, y1]] of edges.entries()) {
    const base = positions.length / 3
    const count = y0 === y1 ? segments.x : segments.y
    for (let k = 0; k <= count; k++) {
      const t = k / count
      const x = x0 + (x1 - x0) * t
      const y = y0 + (y1 - y0) * t
      positions.push(x, y, 0, x, y, 1)
      faces.push(f, f)
      if (k < count) {
        const i = base + k * 2
        indices.push(i, i + 2, i + 1, i + 1, i + 2, i + 3)
      }
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  // 0 north, 1 east, 2 south, 3 west (grid y grows to the south)
  geometry.setAttribute('aFace', new BufferAttribute(new Float32Array(faces), 1))
  geometry.setIndex(indices)
  return geometry
}
