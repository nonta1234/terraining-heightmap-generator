/**
 * A closed canopy close to the camera as models: clumps of many small crowns, each a dome or (where conifers grow) a
 * cone standing on the ground, packed so that no ground shows between them. They take the place of the trees one by one
 * (nearTrees.ts) where the canopy is closed, which would stand apart there. Which clumps stand is worked out in the
 * vertex shader from the tree density: here only the clump cells in view are listed
 */
import { DynamicDrawUsage, Float32BufferAttribute, Frustum, Group, InstancedBufferAttribute, InstancedBufferGeometry, Matrix4, Mesh, ShaderMaterial, Vector2, type Camera } from 'three'
import { BlockGrid } from './blockGrid'
import type { SceneMaterials } from './materials'
import { CLUMP_CELLS_MOST } from './forestTuning'
import { blocksKept, cardKept, cellsKept, CLUMP_CELL_M, GROUP_CARD_M, GROUP_RANKS, thinVariant } from './cardThinning'
import { canopyClumpFragmentShader, canopyClumpVertexShader, CLUMP_GROUND_RING } from './shaders'

// Side (m) of the cells of the clumps, one in each; the clumps are wider, so that they overlap
export { CLUMP_CELL_M }
const CELL_M = CLUMP_CELL_M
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

/** The clump of cell cx, cy: its foot (m on the grid), random number, radius (m) and shape */
export const clumpOf = (cx: number, cy: number) => ({
  footX: (cx + 0.15 + 0.7 * hashOf(cx, cy, 1)) * CELL_M,
  footY: (cy + 0.15 + 0.7 * hashOf(cx, cy, 2)) * CELL_M,
  seed: hashOf(cx, cy, 4),
  radius: RADIUS_M[0]! + RADIUS_M[1]! * hashOf(cx, cy, 5),
  shape: Math.floor(hashOf(cx, cy, 3) * SHAPES),
})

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
  /** The blocks in view and their heights; the clumps reach out from their cell up to their largest radius */
  private blocks = new BlockGrid(BLOCK_M, RELIEF_MARGIN_M, RADIUS_M[0]! + RADIUS_M[1]!, CLUMP_MAX_M)

  /** false: the cells are listed but no clumps drawn (others draw there: treeCards.ts) */
  drawn = true

  /** Distance (m) from which the clumps are lighter models; 0: none */
  private lightFromM = 0

  /** Distance (m) up to which clumps are listed, set by update */
  private rangeM = 0

  constructor(private terrain: SceneMaterials['terrain3d']) {
    // For the cards over the whole area: as many as stand by their size on the screen (cardThinning.ts), at most this
    const most = CLUMP_CELLS_MOST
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
   * half the size of the grid (m); reliefAt, reliefKey as in NearTrees.update; rangeM: distance (m) up to which they stand; lightFrom:
   * distance (m) from which the clumps are lighter models (0: none). Returns how many are listed
   */
  update(camera: Camera, ex: number, ey: number, ez: number, halfX: number, halfY: number, reliefAt: (x: number, y: number) => number, reliefKey: readonly unknown[], rangeM: number, lightFrom: number, on: boolean) {
    this.rangeM = rangeM
    this.lightFromM = lightFrom
    this.counts.fill(0)
    if (on) this.list(camera, ex, ey, ez, halfX, halfY, reliefAt, reliefKey)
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

  private list(camera: Camera, ex: number, ey: number, ez: number, halfX: number, halfY: number, reliefAt: (x: number, y: number) => number, reliefKey: readonly unknown[]) {
    this.frustum.setFromProjectionMatrix(this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    // For the cards, fewer where they are small on the screen (cardThinning.ts)
    const u = this.terrain.uniforms
    const kept = (away: number) => cardKept(GROUP_CARD_M, away, u.uCardPxPerM.value, u.uCardMinPx.value, BLOCK * BLOCK)
    const thinning = this.drawn ? undefined : { kept, blocks: (away: number) => blocksKept(kept(away), BLOCK * BLOCK) }
    this.blocks.heightShare = this.terrain.uniforms.uDisplace.value
    this.blocks.forEach(this.frustum, ex, ey, ez, halfX, halfY, this.rangeM, reliefAt, reliefKey, thinning, (bx, by, nearest, margin) => {
      // Which models the clumps of the block may be, as they turn lighter between 0.8 and 1.2 times lightFrom
      const farthest = nearest + Math.SQRT2 * BLOCK_M + 2 * margin
      const light = this.lightFromM
      const sets = (!light || nearest < 1.2 * light ? [0] : []).concat(light && farthest >= 0.8 * light ? [SHAPES] : [])
      // For the cards, only the cells that may stand
      const n = this.drawn ? BLOCK * BLOCK : cellsKept(kept(nearest), BLOCK * BLOCK)
      const variant = thinVariant(bx, by) * BLOCK * BLOCK
      for (let r = 0; r < n; r++) {
        const k = this.drawn ? r : GROUP_RANKS.cell[variant + r]!
        const cx = bx * BLOCK + k % BLOCK
        const cy = by * BLOCK + Math.floor(k / BLOCK)
        const { footX, footY, seed, radius, shape } = clumpOf(cx, cy)
        if (footX > 2 * halfX || footY > 2 * halfY) continue
        for (const set of sets) {
          const attribute = this.clumps[set + shape]!
          if (this.counts[set + shape]! < attribute.count) attribute.setXYZW(this.counts[set + shape]!++, footX, footY, seed, radius)
        }
      }
    })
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
