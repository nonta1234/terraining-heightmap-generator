/**
 * The 3D terrain mesh: square chunks of one fine grid, each drawn with as few triangles as its shape allows from where
 * the camera is (level of detail). The colors are worked out per pixel and cost far more than the vertices, and triangles
 * of a few pixels have them worked out several times over: what makes a fine mesh slow is its far part.
 * All chunks share one grid of vertices, which the vertex shader (CHUNKED) puts in place; those with the same triangles are
 * drawn together
 */
import { Box3, BufferAttribute, DynamicDrawUsage, Frustum, Group, InstancedBufferAttribute, InstancedBufferGeometry, Matrix4, Mesh, PlaneGeometry, type BufferGeometry, type Camera, type Material } from 'three'
import type { RasterSize } from '~/types/grid'
import type { MeshSegments } from '~/types/preview'

/** Segments along the side of a chunk */
export const CHUNK = 64
/** Coarsest level; level l takes every 2^l-th vertex. Half a chunk, so that an edge can still be joined to the next level */
const MAX_LEVEL = 5
/** A level is good enough while the shape is off by less than this on the screen (device pixels) */
const ERROR_PX = 3
/** Cells get at least this large on the screen (device pixels), whatever the shape: smaller ones cost far views a third of their speed */
const MIN_CELL_PX = 8
/** The same while the grid of the samples is shown (showSampleGrid): the mesh is there to be looked at */
const GRID_ERROR_PX = 0.5
const GRID_MIN_CELL_PX = 3
/** Order in the scene, after the sky (-1) and before all that is tested against the depth: the colors, then the depth anew */
const ORDER_COLOR = -0.75
const ORDER_CLEAR = -0.5
const ORDER_DEPTH = -0.25
/** Room (m) above and below the heights of a chunk before it counts as out of view: they are those of the last read-back */
const CULL_MARGIN_M = 200

/**
 * Mesh segments of an area: whole chunks with a vertex on every sample. Banks and shores are a sample or two wide, and a mesh
 * that leaves samples out opens gaps beside the water. The levels keep the far part cheap
 */
export const meshSegments = ({ nx, ny }: { nx: number, ny: number }): MeshSegments => {
  const along = (n: number) => Math.max(1, Math.ceil((n - 1) / CHUNK)) * CHUNK
  return { x: along(nx), y: along(ny) }
}

/**
 * Largest height (m) a chunk is off by when it takes every step-th vertex; origin: its first vertex in the heights.
 * A function of its own, called chunk by chunk: it runs over every sample after each change of the heights, and the
 * browser makes a short function fast sooner than one long loop
 */
const shapeError = (heights: Float32Array, origin: number, stride: number, step: number) => {
  const part = 1 / step
  let error = 0
  for (let cy = 0; cy < CHUNK; cy += step) {
    for (let cx = 0; cx < CHUNK; cx += step) {
      const i = origin + cy * stride + cx
      const a = heights[i]!
      const b = heights[i + step * stride]!
      const c = heights[i + step * stride + step]!
      const d = heights[i + step]!
      const top = (d - a) * part
      const bottom = (c - b) * part
      // Row by row along the two triangles: a-b-d, then b-c-d
      for (let y = 0; y <= step; y++) {
        const row = i + y * stride
        const turn = step - y
        const first = a + (b - a) * part * y
        const second = b + (d - b) * part * turn - bottom * turn
        for (let x = 0; x < turn; x++) error = Math.max(error, Math.abs(heights[row + x]! - first - top * x))
        for (let x = turn; x <= step; x++) error = Math.max(error, Math.abs(heights[row + x]! - second - bottom * x))
      }
    }
  }
  return error
}

interface Chunk {
  /** Center on the plane (scene units, y north) */
  x: number
  y: number
  /** Lowest and highest height (m) */
  min: number
  max: number
  /** Largest height error (m) of each level */
  errors: Float32Array
  level: number
}

/** Chunks with the same triangles: one draw call */
interface Batch {
  mesh: Mesh<InstancedBufferGeometry, Material>
  /** The same triangles with the depth material */
  depth: Mesh<InstancedBufferGeometry, Material>
  /** Column and row of each chunk */
  places: InstancedBufferAttribute
  count: number
}

export class TerrainMesh {
  readonly group = new Group()
  private chunks: Chunk[] = []
  private across: number
  private down: number
  /** The vertices of a chunk: 0 .. CHUNK on each axis */
  private vertices: BufferAttribute
  /** By level and the sides next to a coarser chunk */
  private batches = new Map<number, Batch>()
  private frustum = new Frustum()
  private viewProjection = new Matrix4()
  private box = new Box3()

  /**
   * depthMaterial: draws the depth again after the colors while it is visible (materials.ts terrainDepth).
   * wall: the strip along the area edges (createWallGeometry) with the same segments, which follows the levels of the edge.
   * sampleGrid: the grid of the samples is shown, so the levels stay finer
   */
  constructor(private plane: RasterSize, readonly segments: MeshSegments, private material: Material, private depthMaterial: Material, clearMaterial: Material, private wall: BufferGeometry, private sampleGrid = false) {
    this.across = segments.x / CHUNK
    this.down = segments.y / CHUNK
    this.group.rotation.x = -Math.PI / 2 // plane z (height) -> world y; uv v = 1 at the far side (north)
    const vertices = new Float32Array((CHUNK + 1) ** 2 * 3)
    for (let y = 0, k = 0; y <= CHUNK; y++) {
      for (let x = 0; x <= CHUNK; x++, k += 3) {
        vertices[k] = x
        vertices[k + 1] = y
      }
    }
    this.vertices = new BufferAttribute(vertices, 3)
    // The depth set back over the whole view between the colors and the depth, while the depth material is visible (but
    // not where the cards of the trees are: materials.ts terrainDepthClear)
    const clear = new Mesh(new PlaneGeometry(2, 2), clearMaterial)
    clear.frustumCulled = false
    clear.renderOrder = ORDER_CLEAR
    this.group.add(clear)
    for (let cy = 0; cy < this.down; cy++) {
      for (let cx = 0; cx < this.across; cx++) {
        this.chunks.push({
          x: ((cx + 0.5) / this.across - 0.5) * plane.width,
          y: (0.5 - (cy + 0.5) / this.down) * plane.height,
          min: 0,
          max: 0,
          errors: new Float32Array(MAX_LEVEL + 1),
          level: 0,
        })
      }
    }
  }

  /** Triangles of a chunk at a level; coarser: the sides (1 west, 2 east, 4 north, 8 south) whose neighbor is one level coarser */
  private triangles(level: number, coarser: number) {
    const step = 1 << level
    const list: number[] = []
    // Vertices the neighbor does not have move along the side to one it has, so that no crack opens
    const snap = (v: number) => v % (2 * step) === 0 ? v : v - step
    const at = (x: number, y: number) => {
      const side = (x === 0 && (coarser & 1) !== 0) || (x === CHUNK && (coarser & 2) !== 0)
      const end = (y === 0 && (coarser & 4) !== 0) || (y === CHUNK && (coarser & 8) !== 0)
      return (side ? snap(y) : y) * (CHUNK + 1) + (end ? snap(x) : x)
    }
    const triangle = (a: number, b: number, c: number) => {
      if (a !== b && b !== c && a !== c) list.push(a, b, c)
    }
    for (let y = 0; y < CHUNK; y += step) {
      for (let x = 0; x < CHUNK; x += step) {
        const [a, b, c, d] = [at(x, y), at(x, y + step), at(x + step, y + step), at(x + step, y)]
        triangle(a, b, d)
        triangle(b, c, d)
      }
    }
    return new BufferAttribute(new Uint16Array(list), 1)
  }

  private batch(level: number, coarser: number) {
    const key = level * 16 + coarser
    let batch = this.batches.get(key)
    if (!batch) {
      const geometry = new InstancedBufferGeometry()
      const places = new InstancedBufferAttribute(new Float32Array(this.chunks.length * 2), 2).setUsage(DynamicDrawUsage)
      geometry.setAttribute('position', this.vertices)
      geometry.setAttribute('aChunk', places)
      geometry.setIndex(this.triangles(level, coarser))
      const mesh = new Mesh(geometry, this.material)
      const depth = new Mesh(geometry, this.depthMaterial)
      mesh.renderOrder = ORDER_COLOR
      depth.renderOrder = ORDER_DEPTH
      for (const m of [mesh, depth]) m.frustumCulled = false // done by chunk
      this.group.add(mesh, depth)
      batch = { mesh, depth, places, count: 0 }
      this.batches.set(key, batch)
    }
    return batch
  }

  /** Heights (m) at the vertices of the whole mesh (meshHeights): how much shape each level of a chunk loses */
  setHeights(heights: Float32Array) {
    const stride = this.segments.x + 1
    for (const [n, chunk] of this.chunks.entries()) {
      const origin = Math.floor(n / this.across) * CHUNK * stride + (n % this.across) * CHUNK
      let min = Infinity
      let max = -Infinity
      for (let y = 0; y <= CHUNK; y++) {
        for (let x = 0; x <= CHUNK; x++) {
          const h = heights[origin + y * stride + x]!
          if (h < min) min = h
          if (h > max) max = h
        }
      }
      chunk.min = min
      chunk.max = max
      for (let level = 1; level <= MAX_LEVEL; level++) chunk.errors[level] = Math.max(chunk.errors[level - 1]!, shapeError(heights, origin, stride, 1 << level))
    }
  }

  /** Choose the levels for a camera; viewHeight: device pixels, scale: scene units per meter of height */
  update(camera: Camera, viewHeight: number, scale: number) {
    const { x: ex, y: ey, z: ez } = camera.position
    const focal = viewHeight / 2 * camera.projectionMatrix.elements[5]!
    const cell = Math.min(this.plane.width / this.segments.x, this.plane.height / this.segments.y)
    const halfX = this.plane.width / this.across / 2
    const halfY = this.plane.height / this.down / 2
    const [errorPx, minCellPx] = this.sampleGrid ? [GRID_ERROR_PX, GRID_MIN_CELL_PX] : [ERROR_PX, MIN_CELL_PX]
    for (const chunk of this.chunks) {
      const dx = Math.max(Math.abs(ex - chunk.x) - halfX, 0)
      const dy = Math.max(Math.abs(-ez - chunk.y) - halfY, 0)
      const dz = Math.max(chunk.min * scale - ey, ey - chunk.max * scale, 0)
      const pixels = focal / Math.max(Math.hypot(dx, dy, dz), 1e-6) // per scene unit
      let level = 0
      while (level < MAX_LEVEL && (chunk.errors[level + 1]! * scale * pixels < errorPx || cell * (1 << level) * pixels < minCellPx)) level++
      chunk.level = level
    }
    const { across, down, chunks } = this
    // Neighbors differ by one level at most: the finer one wins
    for (let changed = true; changed;) {
      changed = false
      for (const [n, chunk] of chunks.entries()) {
        const x = n % across
        const y = Math.floor(n / across)
        for (const other of [x > 0 ? n - 1 : n, x < across - 1 ? n + 1 : n, y > 0 ? n - across : n, y < down - 1 ? n + across : n]) {
          if (chunk.level <= chunks[other]!.level + 1) continue
          chunk.level = chunks[other]!.level + 1
          changed = true
        }
      }
    }
    for (const batch of this.batches.values()) batch.count = 0
    this.frustum.setFromProjectionMatrix(this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    for (const [n, chunk] of chunks.entries()) {
      // From the flat plane on: the relief rises out of it while switching to 3D
      this.box.min.set(chunk.x - halfX, Math.min(chunk.min - CULL_MARGIN_M, 0) * scale, -chunk.y - halfY)
      this.box.max.set(chunk.x + halfX, Math.max(chunk.max + CULL_MARGIN_M, 0) * scale, -chunk.y + halfY)
      if (!this.frustum.intersectsBox(this.box)) continue
      const x = n % across
      const y = Math.floor(n / across)
      const coarser = (other: number) => chunks[other]!.level > chunk.level
      const sides = (x > 0 && coarser(n - 1) ? 1 : 0) | (x < across - 1 && coarser(n + 1) ? 2 : 0)
        | (y > 0 && coarser(n - across) ? 4 : 0) | (y < down - 1 && coarser(n + across) ? 8 : 0)
      const batch = this.batch(chunk.level, sides)
      batch.places.setXY(batch.count++, x, y)
    }
    for (const { mesh, depth, places, count } of this.batches.values()) {
      mesh.visible = count > 0
      depth.visible = count > 0
      mesh.geometry.instanceCount = count
      if (!count) continue
      places.clearUpdateRanges()
      places.addUpdateRange(0, count * 2)
      places.needsUpdate = true
    }
    this.updateWall()
  }

  private wallKey = ''

  /** The strip along the edges takes the vertices of the chunks there, in the order of createWallGeometry: north, east, south, west */
  private updateWall() {
    const { across, down, chunks } = this
    const edges = [
      Array.from({ length: across }, (_, i) => chunks[i]!.level),
      Array.from({ length: down }, (_, i) => chunks[(i + 1) * across - 1]!.level),
      Array.from({ length: across }, (_, i) => chunks[down * across - 1 - i]!.level),
      Array.from({ length: down }, (_, i) => chunks[(down - 1 - i) * across]!.level),
    ]
    const key = edges.join('|')
    if (key === this.wallKey) return
    this.wallKey = key
    const index = this.wall.index!
    let vertex = 0
    let count = 0
    for (const levels of edges) {
      for (const level of levels) {
        const step = 2 << level
        for (const end = vertex + CHUNK * 2; vertex < end; vertex += step) {
          for (const v of [vertex, vertex + step, vertex + 1, vertex + 1, vertex + step, vertex + step + 1]) index.setX(count++, v)
        }
      }
      vertex += 2 // the last pair of the edge
    }
    index.needsUpdate = true
    this.wall.setDrawRange(0, count)
  }

  dispose() {
    for (const { mesh } of this.batches.values()) mesh.geometry.dispose()
  }
}
