/**
 * Geometry of the preview scene besides the terrain planes: the water surface triangles and the strips along the
 * area edges (water sides and ground cross-section)
 */
import { BufferAttribute, BufferGeometry } from 'three'
import type { SampleGrid } from '~/types/grid'
import type { MeshSegments } from '~/types/preview'
import type { WaterMesh } from '~/types/water'

/** Maximum mesh segments along the longer side in 3D (ADR 0008: a coarse grid, details come from the fragment shader) */
export const MAX_SEGMENTS = 511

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

/**
 * Sides of the water and of the ground along the 4 edges of the area: a strip per edge with the terrain mesh's vertices along it (so the
 * bottom of the strip follows the terrain's edge exactly), each as a pair (x, y = grid coordinates, z = 0 bottom /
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
