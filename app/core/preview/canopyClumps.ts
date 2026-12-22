/**
 * A closed canopy close to the camera as models: clumps of many small crowns, each a dome or (where conifers grow) a
 * cone standing on the ground, packed so that no ground shows between them. They take the place of the trees one by one
 * (nearTrees.ts) where the canopy is closed, which would stand apart there. Which clumps stand is worked out in the
 * vertex shader from the tree density: here only the clump cells in view are listed
 */
import { Box3, DynamicDrawUsage, Float32BufferAttribute, Frustum, Group, InstancedBufferAttribute, InstancedBufferGeometry, Matrix4, Mesh, ShaderMaterial, Vector2, type Camera } from 'three'
import { UNITS_PER_METER, type SceneMaterials } from './materials'
import { canopyClumpFragmentShader, canopyClumpVertexShader, CLUMP_GROUND_RING } from './shaders'

/** Side (m) of the cells of the clumps, one in each; the clumps are wider, so that they overlap */
const CELL_M = 22
/** Radius (m) of a clump, from the first value to the sum */
const RADIUS_M = [15, 5]
/** Cells along the side of a block */
const BLOCK = 4
const BLOCK_M = BLOCK * CELL_M
/** Height (m) of the highest clumps, and room (m) for ground between the points where a block looks up its height */
const CLUMP_MAX_M = 30
const RELIEF_MARGIN_M = 20
/** Shapes of clump, each also lighter */
const SHAPES = 4
/** Crowns: as many as fit up to this number, radius in the clump of radius 1 (from, range) */
const CROWNS = 28
const CROWN_RADIUS = [0.15, 0.09]
/** Around the crown and latitudes (deg) of its rings above the ring on the ground, of the full and the lighter clumps */
const DOMES = [
  { around: 8, latitudes: [-20, 15, 45, 72] },
  { around: 6, latitudes: [-10, 40] },
]

/** The clumps are the same at every start */
const createRandom = (seed: number) => {
  let state = seed
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7FFFFFFF
    return state / 0x7FFFFFFF
  }
}

/** Random number 0..1 of a cell, one for each k */
const hashOf = (x: number, y: number, k: number) => {
  const h = Math.imul(Math.imul(x, 0x27D4EB2D) ^ Math.imul(y, 0x165667B1) ^ Math.imul(k, 0x2C1B3C6D), 0x9E3779B1)
  return ((h ^ (h >>> 15)) >>> 0) / 0x100000000
}

type Crown = { x: number, y: number, r: number, top: number, blob: number }

/** Crowns of a clump of radius 1, apart enough that each shows as its own; lower toward the edge */
function crownsOf(shape: number): Crown[] {
  const random = createRandom(7 + shape * 101)
  const crowns: Crown[] = []
  for (let k = 0; k < 600 && crowns.length < CROWNS; k++) {
    const r = CROWN_RADIUS[0]! + CROWN_RADIUS[1]! * random()
    const a = 2 * Math.PI * random()
    const d = Math.sqrt(random()) * (1 - 0.6 * r)
    const x = Math.cos(a) * d
    const y = Math.sin(a) * d
    if (crowns.some(c => Math.hypot(c.x - x, c.y - y) < 0.72 * (c.r + r))) continue
    crowns.push({ x, y, r, top: (0.7 + 0.3 * random()) * (1 - 0.25 * d), blob: random() })
  }
  return crowns
}

/** A clump: each crown a dome of rings, from a ring on the ground to the top (canopyClumpVertexShader) */
function clumpGeometry(crowns: Crown[], dome: typeof DOMES[number]) {
  const { around, latitudes } = dome
  const positions: number[] = []
  const crownData: number[] = []
  const blobs: number[] = []
  const index: number[] = []
  for (const c of crowns) {
    const base = positions.length / 3
    const corner = (x: number, y: number, z: number) => {
      positions.push(x, y, z)
      crownData.push(c.x, c.y, c.r, c.top)
      blobs.push(c.blob)
    }
    for (let i = 0; i < around; i++) corner(Math.cos(2 * Math.PI * i / around), Math.sin(2 * Math.PI * i / around), CLUMP_GROUND_RING)
    for (const [k, latitude] of latitudes.entries()) {
      const l = latitude * Math.PI / 180
      for (let i = 0; i < around; i++) {
        // Every other ring half a step around: triangles of even size
        const a = 2 * Math.PI * (i + 0.5 * (k % 2)) / around
        corner(Math.cos(l) * Math.cos(a), Math.cos(l) * Math.sin(a), Math.sin(l))
      }
    }
    corner(0, 0, 1)
    const rings = latitudes.length + 1
    for (let k = 0; k < rings - 1; k++) {
      for (let i = 0; i < around; i++) {
        const a0 = base + k * around + i
        const a1 = base + k * around + (i + 1) % around
        const b0 = a0 + around
        const b1 = a1 + around
        index.push(a0, a1, b1, a0, b1, b0)
      }
    }
    const top = base + rings * around
    const last = base + (rings - 1) * around
    for (let i = 0; i < around; i++) index.push(last + i, last + (i + 1) % around, top)
  }
  const geometry = new InstancedBufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setAttribute('aCrown', new Float32BufferAttribute(crownData, 4))
  geometry.setAttribute('aBlob', new Float32BufferAttribute(blobs, 1))
  geometry.setIndex(index)
  return geometry
}

export class CanopyClumps {
  readonly group = new Group()
  /** Clump cells of the blocks in view, for each shape, full then lighter: x, y (m on the grid), random number, radius (m) */
  private clumps: InstancedBufferAttribute[]
  private counts: number[]
  private meshes: Mesh<InstancedBufferGeometry, ShaderMaterial>[]
  private frustum = new Frustum()
  private viewProjection = new Matrix4()
  private box = new Box3()

  /** false: the cells are listed but no clumps drawn (others draw there: treeCards.ts) */
  drawn = true

  /** Distance (m) from which the clumps are lighter models; 0: none */
  private lightFromM = 0

  /** Distance (m) up to which clumps are listed, set by update */
  private rangeM = 0

  /** mostRangeM: the largest range update is given */
  constructor(terrain: SceneMaterials['terrain3d'], mostRangeM: number) {
    const most = (2 * Math.ceil(mostRangeM / BLOCK_M) + 2) ** 2 * BLOCK * BLOCK
    const shapes = Array.from({ length: SHAPES }, (_, k) => crownsOf(k))
    const kinds = DOMES.flatMap(dome => shapes.map(crowns => clumpGeometry(crowns, dome)))
    this.counts = kinds.map(() => 0)
    this.clumps = kinds.map(() => new InstancedBufferAttribute(new Float32Array(most * 4), 4).setUsage(DynamicDrawUsage))
    this.meshes = kinds.map((geometry, k) => {
      geometry.setAttribute('aClump', this.clumps[k]!)
      const material = new ShaderMaterial({
        vertexShader: canopyClumpVertexShader,
        fragmentShader: canopyClumpFragmentShader,
        // The uniform objects of the terrain: the clumps follow its heights, density and light
        uniforms: { ...terrain.uniforms, uModelLod: { value: new Vector2(0, k < SHAPES ? 0 : 1) } },
        defines: 'STAGED_HEIGHTS' in terrain.defines ? { STAGED_HEIGHTS: '' } : {},
      })
      const mesh = new Mesh(geometry, material)
      mesh.frustumCulled = false // done by block
      // As the trees one by one: after the depth of the terrain is drawn again (terrainMesh.ts), before the water
      mesh.renderOrder = -0.1
      mesh.visible = false
      this.group.add(mesh)
      return mesh
    })
  }

  /**
   * List the clump cells in view around the camera (ex, ey, ez: m on the grid, x right, y down, z up). halfX, halfY:
   * half the size of the grid (m); reliefAt as in NearTrees.update; rangeM: distance (m) up to which they stand; lightFrom:
   * distance (m) from which the clumps are lighter models (0: none). Returns how many are listed
   */
  update(camera: Camera, ex: number, ey: number, ez: number, halfX: number, halfY: number, reliefAt: (x: number, y: number) => number, rangeM: number, lightFrom: number, on: boolean) {
    this.rangeM = rangeM
    this.lightFromM = lightFrom
    this.counts.fill(0)
    if (on) this.list(camera, ex, ey, ez, halfX, halfY, reliefAt)
    for (const [k, mesh] of this.meshes.entries()) {
      ;(mesh.material.uniforms.uModelLod!.value as Vector2).x = lightFrom
      const count = this.counts[k]!
      mesh.visible = this.drawn && count > 0
      mesh.geometry.instanceCount = count
      if (!count) continue
      const clumps = this.clumps[k]!
      clumps.clearUpdateRanges()
      clumps.addUpdateRange(0, count * 4)
      clumps.needsUpdate = true
    }
    return this.counts.reduce((a, b) => a + b, 0)
  }

  private list(camera: Camera, ex: number, ey: number, ez: number, halfX: number, halfY: number, reliefAt: (x: number, y: number) => number) {
    const range = this.rangeM
    this.frustum.setFromProjectionMatrix(this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const first = (e: number) => Math.max(Math.floor((e - range) / BLOCK_M), 0)
    const last = (e: number, half: number) => Math.floor(Math.min(e + range, 2 * half) / BLOCK_M)
    const reach = RADIUS_M[0]! + RADIUS_M[1]!
    for (let by = first(ey); by <= last(ey, halfY); by++) {
      for (let bx = first(ex); bx <= last(ex, halfX); bx++) {
        const [x0, y0] = [bx * BLOCK_M, by * BLOCK_M]
        const dx = Math.max(x0 - ex, ex - x0 - BLOCK_M, 0)
        const dy = Math.max(y0 - ey, ey - y0 - BLOCK_M, 0)
        if (dx * dx + dy * dy > range * range) continue
        let low = Infinity
        let high = -Infinity
        for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]] as const) {
          const x = Math.min(x0 + u * BLOCK_M, 2 * halfX) - halfX
          const y = Math.min(y0 + v * BLOCK_M, 2 * halfY) - halfY
          const z = reliefAt(x * UNITS_PER_METER, -y * UNITS_PER_METER) / UNITS_PER_METER
          low = Math.min(low, z)
          high = Math.max(high, z)
        }
        // More room where the ground is rough
        const margin = RELIEF_MARGIN_M + (high - low) / 2
        const dz = Math.max(low - margin - ez, ez - high - margin, 0)
        if (dx * dx + dy * dy + dz * dz > range * range) continue
        this.box.min.set(x0 - halfX - reach, low - margin, y0 - halfY - reach).multiplyScalar(UNITS_PER_METER)
        this.box.max.set(x0 + BLOCK_M - halfX + reach, high + margin + CLUMP_MAX_M, y0 + BLOCK_M - halfY + reach).multiplyScalar(UNITS_PER_METER)
        if (!this.frustum.intersectsBox(this.box)) continue
        // Which models the clumps of the block may be, as they turn lighter between 0.8 and 1.2 times lightFrom
        const nearest = Math.sqrt(dx * dx + dy * dy + dz * dz)
        const farthest = nearest + Math.SQRT2 * BLOCK_M + 2 * margin
        const light = this.lightFromM
        const sets = (!light || nearest < 1.2 * light ? [0] : []).concat(light && farthest >= 0.8 * light ? [SHAPES] : [])
        for (let y = 0; y < BLOCK; y++) {
          for (let x = 0; x < BLOCK; x++) {
            const cx = bx * BLOCK + x
            const cy = by * BLOCK + y
            const shape = Math.floor(hashOf(cx, cy, 3) * SHAPES)
            const footX = (cx + 0.15 + 0.7 * hashOf(cx, cy, 1)) * CELL_M
            const footY = (cy + 0.15 + 0.7 * hashOf(cx, cy, 2)) * CELL_M
            if (footX > 2 * halfX || footY > 2 * halfY) continue
            const seed = hashOf(cx, cy, 4)
            const radius = RADIUS_M[0]! + RADIUS_M[1]! * hashOf(cx, cy, 5)
            for (const set of sets) this.clumps[set + shape]!.setXYZW(this.counts[set + shape]!++, footX, footY, seed, radius)
          }
        }
      }
    }
  }

  /** The cells listed for one shape (of the full clumps, all of them when lightFrom is 0): x, y (m on the grid), random number, radius (m) */
  cellsOf(shape: number) {
    return { cells: this.clumps[shape]!, count: this.counts[shape]! }
  }

  static readonly SHAPES = SHAPES

  dispose() {
    for (const { geometry, material } of this.meshes) {
      geometry.dispose()
      material.dispose()
    }
  }
}
