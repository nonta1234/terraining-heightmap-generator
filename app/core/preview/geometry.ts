/**
 * Geometry of the preview scene besides the terrain planes: the water surface triangles and the strips along the
 * area edges (water sides and ground cross-section)
 */
import { BufferAttribute, BufferGeometry, Sphere } from 'three'
import { meshSample } from './meshLimits'
import type { SampleGrid } from '~/types/grid'
import type { MeshSegments } from '~/types/preview'
import type { FreshMesh } from '~/types/water'

/** The surface of the fresh water (x, y = grid coordinates; the vertex shader lifts them to its level) */
export const createFreshGeometry = (mesh: FreshMesh) => {
  if (!mesh.indices.length) return undefined
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(mesh.positions, 2))
  geometry.setIndex(new BufferAttribute(mesh.indices, 1))
  // three.js would work it out from x, y and z to sort the meshes: NaN without a z. Never culled, and sorted by renderOrder
  geometry.boundingSphere = new Sphere()
  return geometry
}

/** The sea: one rectangle over the area (x, y = grid coordinates), which the terrain cuts at the coast */
export const createSeaGeometry = ({ padding, nx, ny }: SampleGrid) => {
  const [x0, y0, x1, y1] = [padding, padding, padding + nx - 1, padding + ny - 1]
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([x0, y0, 0, x1, y0, 0, x0, y1, 0, x1, y1, 0]), 3))
  geometry.setIndex([0, 2, 1, 1, 2, 3])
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
