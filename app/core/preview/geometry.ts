/**
 * Geometry of the preview scene besides the terrain planes: the water surface triangles and the strips along the
 * area edges (water sides and ground cross-section)
 */
import { BufferAttribute, BufferGeometry } from 'three'
import { meshSample } from './meshLimits'
import type { RasterSize, SampleGrid } from '~/types/grid'
import type { MeshSegments } from '~/types/preview'
import type { ShoreStrip, WaterMesh } from '~/types/water'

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

/** The strip along the fresh water as a geometry (shoreStrip.ts) */
export const createShoreGeometry = ({ positions, banks, types, indices }: ShoreStrip) => {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setAttribute('aBank', new BufferAttribute(banks, 2))
  geometry.setAttribute('aType', new BufferAttribute(types, 1))
  geometry.setIndex(new BufferAttribute(indices, 1))
  return geometry
}

/**
 * The surface in the channels of the water lines and the thin water: the cells of the samples near one, with a vertex per
 * sample; the shader cuts it to the channel. undefined without channels
 */
export const createLineGeometry = ({ width, height }: RasterSize, near: (i: number) => boolean) => {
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
      // On the samples, as the mesh; counted from the start of its side, not of the edge
      const back = x1 < x0 || y1 < y0
      const n = y0 === y1 ? grid.nx : grid.ny
      const at = meshSample(back ? count - k : k, count, n) / (n - 1)
      const t = back ? 1 - at : at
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
