/**
 * Trees close to the camera as models: a trunk with limbs that carry clumps of leaves (cards), in a few shapes, or with
 * skirts of twigs for a conifer. Farther away the terrain shader draws the trees onto the ground (treeLayer in shaders.ts). Both take them from
 * the same cells, so that a tree keeps its place, kind, width and color when it turns into a model.
 * Which cells have a tree is worked out in the vertex shader: here only the blocks of cells in view are listed
 */
import { Box3, CanvasTexture, DoubleSide, DynamicDrawUsage, Float32BufferAttribute, Frustum, Group, InstancedBufferAttribute, InstancedBufferGeometry, LinearMipmapLinearFilter, Matrix4, Mesh, RepeatWrapping, ShaderMaterial, Vector2, type Camera, type Texture } from 'three'
import type { SampleGrid } from '~/types/grid'
import { CanopyClumps } from './canopyClumps'
import { UNITS_PER_METER, type SceneMaterials } from './materials'
import { nearTreeFragmentShader, nearTreeVertexShader, NEAR_TREE_PART, TREE_CELL_M, TREE_CELL_ORIGIN } from './shaders'
import { TreeCards } from './treeCards'

/** Distance (m) up to which trees are models; from 3/4 of it on, more and more of them are not */
const RANGE_M = 1000
/**
 * Distance (m) up to which the trees are cards once their pictures are loaded (treeCards.ts): they are cheap, and the
 * crowns of the ground beside them read as balls, so they end where the trees are a few pixels. The models and clumps
 * that stand in before keep RANGE_M
 */
const CARD_RANGE_M = 2500
/** Cells along the side of a block */
const BLOCK = 8
const BLOCK_M = BLOCK * TREE_CELL_M
const blocksWithin = (range: number) => (2 * Math.ceil(range / BLOCK_M) + 2) ** 2
/** Height (m) of the tallest trees, and room (m) for ground between the points where a block looks up its height */
const TREE_MAX_M = 25
const RELIEF_MARGIN_M = 20
/**
 * Distance (m) from which the trees are lighter models (each between 0.8 and 1.2 times it): there they are a few dozen
 * pixels high, and the finer models cost time for detail that does not show
 */
const LIGHT_FROM_M = 300

/** About how many times its crown radius a broadleaf tree is high: keeps what is round in a model round in the scene */
const HEIGHT = 2.2

/** The models are the same at every start */
const createRandom = (seed = 7) => {
  let state = seed
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7FFFFFFF
    return state / 0x7FFFFFFF
  }
}

type Vec3 = [number, number, number]
const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k]
const unit = (a: Vec3) => scale(a, 1 / (Math.hypot(...a) || 1))
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

/** Corner of a quad: position, normal, texture coordinates, how much light gets there between the leaves 0..1 */
type Corner = [position: Vec3, normal: Vec3, u: number, v: number, open: number]

/** A model: its crown has the radius 1, its height goes from 0 to 1 (z up) */
class Model {
  private positions: number[] = []
  private normals: number[] = []
  /** Texture coordinates, the part (NEAR_TREE_PART) and the openness */
  private parts: number[] = []
  private index: number[] = []

  quad(part: number, ...corners: [Corner, Corner, Corner, Corner]) {
    const k = this.positions.length / 3
    for (const [position, normal, u, v, open] of corners) {
      this.positions.push(...position)
      this.normals.push(...normal)
      this.parts.push(u, v, part, open)
    }
    this.index.push(k, k + 1, k + 2, k, k + 2, k + 3)
  }

  /**
   * A piece of trunk or limb between two points, thinner at its end. Heights count HEIGHT times as much as widths.
   * sides 2: a flat strip, lit as facing across it
   */
  wood(from: Vec3, to: Vec3, r0: number, r1: number, sides: number, open0: number, open1: number) {
    const along = unit([to[0] - from[0], to[1] - from[1], (to[2] - from[2]) * HEIGHT])
    const x = unit(Math.abs(along[2]) > 0.9 ? cross(along, [0, 1, 0]) : cross(along, [0, 0, 1]))
    const y = cross(along, x)
    const at = (n: number, end: boolean): Corner => {
      const a = n / sides * 2 * Math.PI
      const side = add(scale(x, Math.cos(a)), y, Math.sin(a))
      const p = add(end ? to : from, [side[0], side[1], side[2] / HEIGHT], end ? r1 : r0)
      return [p, sides === 2 ? y : side, 0, 0, end ? open1 : open0]
    }
    for (let k = 0; k < (sides === 2 ? 1 : sides); k++) this.quad(NEAR_TREE_PART.wood, at(k, false), at(k + 1, false), at(k + 1, true), at(k, true))
  }

  geometry(cells: InstancedBufferAttribute) {
    const g = new InstancedBufferGeometry()
    g.setAttribute('position', new Float32BufferAttribute(this.positions, 3))
    g.setAttribute('normal', new Float32BufferAttribute(this.normals, 3))
    g.setAttribute('aPart', new Float32BufferAttribute(this.parts, 4))
    g.setAttribute('aCell', cells)
    g.setIndex(this.index)
    return g
  }
}

/** Shape of a broadleaf tree */
interface Shape {
  /** Heights at which the crown starts and the lowest limbs leave the trunk */
  bottom: number
  fork: number
  /** Height up to which the trunk goes on as one */
  trunk: number
  /** Radius of the crown from its bottom (t = 0) to its top (1) */
  radius: (t: number) => number
  clumps: number
  /** Size of the clumps, and their height over their width */
  size: number
  flat: number
}

const SHAPES: Shape[] = [
  // Broad and round, on a strong trunk (maple, oak)
  { bottom: 0.34, fork: 0.24, trunk: 0.62, radius: t => Math.sin(Math.PI * (0.16 + 0.74 * t)) ** 0.6, clumps: 17, size: 0.36, flat: 0.85 },
  // Upright, like an egg (ginkgo, birch)
  { bottom: 0.26, fork: 0.22, trunk: 0.88, radius: t => 0.74 * Math.sin(Math.PI * (0.2 + 0.76 * t) ** 0.8) ** 0.7, clumps: 16, size: 0.29, flat: 0.9 },
  // Limbs that open like a fan, with flat layers of leaves (zelkova)
  { bottom: 0.48, fork: 0.14, trunk: 0.3, radius: t => Math.sin(Math.PI * (0.28 + 0.6 * t)) ** 0.7, clumps: 16, size: 0.37, flat: 0.5 },
]

/** Limbs from the trunk to clumps of leaves over the whole crown, with gaps between them */
const broadleaf = (shape: Shape, seed: number, light = false) => {
  const random = createRandom(seed)
  const model = new Model()
  // Not quite straight
  const axis = (z: number): Vec3 => [0.07 * Math.sin(z * 5 + seed), 0.07 * Math.sin(z * 4 + 2 * seed), z]
  const thick = (z: number) => 0.075 * (1 - 0.8 * Math.min(z / shape.trunk, 1))
  // The lighter model: the same leaves (they make the tree, and the same random numbers keep them in place), simpler
  // wood: most of the triangles
  const STEPS = light ? 1 : 3
  const SIDES = light ? 4 : 6
  // Down into the ground, which may be a slope
  model.wood(add(axis(0.04), [0, 0, -0.16]), axis(0.04), 0.12, thick(0.04) + 0.01, SIDES, 0.9, 0.9)
  for (let k = 0; k < STEPS; k++) {
    const [z0, z1] = [k, k + 1].map(n => 0.04 + (shape.trunk - 0.04) * n / STEPS) as [number, number]
    model.wood(axis(z0), axis(z1), thick(z0) + 0.01, thick(z1) + 0.01, SIDES, z0 < shape.bottom ? 0.9 : 0.4, z1 < shape.bottom ? 0.9 : 0.4)
  }
  for (let k = 0; k < shape.clumps; k++) {
    const t = (k + 0.5) / shape.clumps
    const around = k * 2.39996 + 0.5 * random()
    // Most on the outside, some within
    const away = Math.max(shape.radius(t) - shape.size * 0.75, 0) * (k % 4 === 3 ? 0.4 : 0.85 + 0.25 * random())
    const z = shape.bottom + (1 - shape.bottom) * (0.1 + 0.8 * t)
    const center: Vec3 = [Math.cos(around) * away, Math.sin(around) * away, z]
    // The limb leaves the trunk well below its clump and bends up to it
    const root = Math.min(shape.fork + (z - shape.fork) * (0.25 + 0.35 * t), shape.trunk)
    const start = axis(root)
    const bend: Vec3 = [start[0] + (center[0] - start[0]) * 0.55, start[1] + (center[1] - start[1]) * 0.55, root + (z - root) * 0.45]
    const r = Math.max(thick(root) * 0.6, 0.016)
    if (light) model.wood(start, center, r, r * 0.25, 2, 0.6, 0.4)
    else {
      model.wood(start, bend, r, r * 0.65, 4, 0.6, 0.5)
      model.wood(bend, center, r * 0.65, r * 0.25, 3, 0.5, 0.4)
    }
    const CARDS = 5
    for (let n = 0; n < CARDS; n++) {
      const a = n / CARDS * 2 * Math.PI + random()
      const tilt = n === 0 ? 1 : 0.25 + 0.5 * random()
      const facing = unit([Math.cos(a) * (1 - tilt), Math.sin(a) * (1 - tilt), tilt])
      const side = unit(cross(facing, Math.abs(facing[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]))
      const up = cross(facing, side)
      const turn = random() * 2 * Math.PI
      const size = shape.size * (0.85 + 0.35 * random())
      const x = scale(add(scale(side, Math.cos(turn)), up, Math.sin(turn)), size)
      const y = scale(add(scale(up, Math.cos(turn)), side, -Math.sin(turn)), size)
      const shift = scale(facing, 0.3 * shape.size)
      const corner = (i: number, j: number): Corner => {
        const d = add(add(shift, x, i), y, j)
        const p: Vec3 = [center[0] + d[0], center[1] + d[1], Math.min(center[2] + d[2] * shape.flat / HEIGHT, 1.04)]
        // The light falls on it as on a round clump in a round crown, not as on a flat card
        const crown: Vec3 = [p[0], p[1], (p[2] - (shape.bottom + 1) / 2) * HEIGHT]
        const normal = unit(add(unit(crown), unit(add(d, [0, 0, 0.3 * shape.size])), 0.8))
        // Dark within the crown and under it
        const out = Math.hypot(p[0], p[1]) / Math.max(shape.radius(Math.min(Math.max((p[2] - shape.bottom) / (1 - shape.bottom), 0), 1)), 0.3)
        const high = Math.min(Math.max((p[2] - shape.bottom) / (1 - shape.bottom), 0), 1)
        return [p, normal, (i + 1) / 2, (j + 1) / 2, Math.min(0.15 + 0.45 * Math.min(out, 1) ** 2 + 0.5 * high, 1)]
      }
      model.quad(NEAR_TREE_PART.leaves, corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1))
    }
  }
  return model
}

/** Skirts of twigs, one above the other */
const conifer = (light = false) => {
  const random = createRandom()
  const model = new Model()
  model.wood([0, 0, -0.12], [0, 0, 0.85], 0.11, 0.03, light ? 4 : 5, 1, 0.2)
  // The lighter model: fewer and deeper skirts
  const SKIRTS = light ? 7 : 9
  const SIDES = light ? 6 : 7
  for (let s = 0; s < SKIRTS; s++) {
    const f = s / (SKIRTS - 1)
    const z = 0.1 + 0.78 * f
    const radius = (1 - 0.86 * f) * (0.92 + 0.16 * random())
    const rise = (0.1 + 0.1 * (1 - f)) * (light ? 1.3 : 1)
    const turn = random() * 2 * Math.PI
    for (let k = 0; k < SIDES; k++) {
      const reach = 0.88 + 0.24 * random()
      const at = (n: number, top: boolean): Corner => {
        const a = n / SIDES * 2 * Math.PI + turn
        const r = radius * (top ? 0.06 : reach)
        return [[Math.cos(a) * r, Math.sin(a) * r, top ? z + rise : z - 0.03 * reach], [Math.cos(a) * 0.8, Math.sin(a) * 0.8, top ? 0.8 : 0.45], n / SIDES * 2, top ? 1 : 0, (0.45 + 0.55 * z) * (top ? 0.4 : 1)]
      }
      model.quad(NEAR_TREE_PART.leaves, at(k, false), at(k + 1, false), at(k + 1, true), at(k, true))
    }
  }
  return model
}

/** A card: its brightness in the colors, its shape in the alpha */
const cardTexture = (width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) => {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  draw(canvas.getContext('2d')!)
  const texture = new CanvasTexture(canvas)
  texture.wrapS = RepeatWrapping
  texture.minFilter = LinearMipmapLinearFilter
  texture.anisotropy = 4
  // The smaller sizes mix only the colors of what is there; the shader divides by the alpha
  texture.premultiplyAlpha = true
  return texture
}

const gray = (v: number) => `rgb(${Math.round(v)} ${Math.round(v)} ${Math.round(v)})`

/** Twigs from the middle with small leaves along them, and gaps between */
const leafTexture = () => cardTexture(256, 256, (ctx) => {
  const random = createRandom()
  const TWIGS = 30
  const LEAVES = 15
  ctx.translate(128, 128)
  for (let k = 0; k < TWIGS; k++) {
    const a = k * 2.39996
    const length = 70 + 48 * random()
    const bend = random() - 0.5
    const at = (f: number): [number, number] => [Math.cos(a + bend * f) * length * f, Math.sin(a + bend * f) * length * f]
    ctx.strokeStyle = gray(70)
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(...at(0.5))
    ctx.lineTo(...at(1))
    ctx.stroke()
    for (let n = 0; n < LEAVES; n++) {
      const [x, y] = at(0.2 + 0.8 * (n + random()) / LEAVES)
      ctx.fillStyle = gray(95 + 150 * random())
      ctx.beginPath()
      ctx.ellipse(x + 16 * (random() - 0.5), y + 16 * (random() - 0.5), 6.5, 4, random() * 2 * Math.PI, 0, 2 * Math.PI)
      ctx.fill()
    }
  }
})

const twigTexture = () => cardTexture(512, 128, (ctx) => {
  const random = createRandom()
  const TWIGS = 26
  const STEPS = 15
  const gap = 512 / TWIGS
  for (let k = 0; k < TWIGS; k++) {
    const length = 128 * (0.72 + 0.28 * random())
    ctx.fillStyle = gray(120 + 120 * random())
    // Again on both sides: the texture repeats around the tree
    for (const shift of [-512, 0, 512]) {
      const x = (k + 0.5) * gap + shift
      for (let s = 0; s < STEPS; s++) {
        for (const side of [-1, 1]) {
          ctx.save()
          ctx.translate(x, length * s / STEPS)
          ctx.rotate(side * 0.75)
          ctx.fillRect(-2, 0, 4.6, 1.9 * gap * (1.25 - 0.95 * s / STEPS))
          ctx.restore()
        }
      }
      ctx.fillRect(x - 3, 0, 6, length)
    }
  }
  // Closed toward the trunk
  ctx.globalCompositeOperation = 'destination-over'
  ctx.fillStyle = gray(70)
  ctx.fillRect(0, 0, 512, 38)
})

/** Which broadleaf shape a cell has: any hash does, as only this list knows it */
const shapeOf = (x: number, y: number) => {
  const h = Math.imul(Math.imul(x, 0x27D4EB2D) ^ Math.imul(y, 0x165667B1), 0x9E3779B1)
  return (h >>> 16) % SHAPES.length
}

/** The kinds of model: the conifer and the broadleaf shapes, each also lighter */
const KINDS = 1 + SHAPES.length

export class NearTrees {
  readonly group = new Group()
  /** Distance (m) from which the trees are lighter models; 0: none */
  lightFrom = LIGHT_FROM_M
  /**
   * Cells (counted as in the shader) of the blocks in view: for the conifers all, for each broadleaf shape its share;
   * the finer models first, then the lighter ones (KINDS on)
   */
  private cells: InstancedBufferAttribute[]
  private counts: number[]
  private meshes: Mesh<InstancedBufferGeometry, ShaderMaterial>[]
  private textures: Texture[]
  private frustum = new Frustum()
  private viewProjection = new Matrix4()
  private box = new Box3()
  /** Where the canopy is closed, clumps of crowns stand in place of the trees one by one */
  private clumps: CanopyClumps
  /** Once their pictures are loaded, cards of trees and of groups of trees stand in place of the models and clumps */
  private cards: TreeCards

  /** onCards: called when the cards are ready, to draw again */
  constructor(private terrain: SceneMaterials['terrain3d'], onCards: () => void) {
    this.clumps = new CanopyClumps(terrain, CARD_RANGE_M)
    this.group.add(this.clumps.group)
    this.textures = [leafTexture(), twigTexture()]
    const models = [false, true].flatMap(light => [conifer(light), ...SHAPES.map((shape, k) => broadleaf(shape, k + 3, light))])
    this.counts = models.map(() => 0)
    // The first set lists all cells, also for the cards (farther)
    this.cells = models.map((_, k) => new InstancedBufferAttribute(new Float32Array(blocksWithin(k ? RANGE_M : CARD_RANGE_M) * BLOCK * BLOCK * 2), 2).setUsage(DynamicDrawUsage))
    this.meshes = models.map((model, k) => {
      const material = new ShaderMaterial({
        vertexShader: nearTreeVertexShader,
        fragmentShader: nearTreeFragmentShader,
        // The uniform objects of the terrain: the trees follow its heights, water and light
        uniforms: { ...terrain.uniforms, uConifer: { value: k % KINDS === 0 }, uCards: { value: this.textures[k % KINDS === 0 ? 1 : 0] }, uModelLod: { value: new Vector2(0, k < KINDS ? 0 : 1) } },
        defines: 'STAGED_HEIGHTS' in terrain.defines ? { STAGED_HEIGHTS: '' } : {},
        side: DoubleSide,
        // Smooth edges of the leaves without sorting the cards
        alphaToCoverage: true,
      })
      const mesh = new Mesh(model.geometry(this.cells[k]!), material)
      mesh.frustumCulled = false // done by block
      // After the depth of the terrain is drawn again (terrainMesh.ts), before the water
      mesh.renderOrder = -0.1
      mesh.visible = false
      this.group.add(mesh)
      return mesh
    })
    this.cards = new TreeCards(terrain, this.cells[0]!, Array.from({ length: CanopyClumps.SHAPES }, (_, k) => this.clumps.cellsOf(k).cells), onCards)
    this.group.add(this.cards.group)
  }

  /**
   * List the cells in view and tell the shaders where the models end. reliefAt: height of the relief (scene units) at a
   * position on the plane (scene units, y north); on: false while there are no models (2D, other colors)
   */
  update(camera: Camera, grid: SampleGrid, reliefAt: (x: number, y: number) => number, on: boolean) {
    const halfX = (grid.nx - 1) * grid.spacing / 2
    const halfY = (grid.ny - 1) * grid.spacing / 2
    // The camera in meters on the grid: x right, y down, z up
    const ex = camera.position.x / UNITS_PER_METER + halfX
    const ey = camera.position.z / UNITS_PER_METER + halfY
    const ez = camera.position.y / UNITS_PER_METER
    this.counts.fill(0)
    // The cards have no lighter kind: all cells in the first set, which lists them all
    const cards = this.cards.ready
    const lightFrom = cards ? 0 : this.lightFrom
    const range = cards ? CARD_RANGE_M : RANGE_M
    if (on) this.list(camera, ex, ey, ez, halfX, halfY, reliefAt, range, lightFrom, cards)
    this.clumps.drawn = !cards
    const clumps = this.clumps.update(camera, ex, ey, ez, halfX, halfY, reliefAt, range, lightFrom, on)
    this.terrain.uniforms.uTreeEye.value.set(ex, ey, ez, this.counts[0] || this.counts[KINDS] || clumps ? range : 0)
    if (cards) this.cards.update(this.counts[0]!, Array.from({ length: CanopyClumps.SHAPES }, (_, k) => this.clumps.cellsOf(k).count))
    for (const [k, mesh] of this.meshes.entries()) {
      ;(mesh.material.uniforms.uModelLod!.value as Vector2).x = lightFrom
      const count = this.counts[k]!
      mesh.visible = !cards && count > 0
      mesh.geometry.instanceCount = count
      if (!count) continue
      const cells = this.cells[k]!
      cells.clearUpdateRanges()
      cells.addUpdateRange(0, count * 2)
      cells.needsUpdate = true
    }
  }

  /** cards: only the first set, which the cards draw */
  private list(camera: Camera, ex: number, ey: number, ez: number, halfX: number, halfY: number, reliefAt: (x: number, y: number) => number, range: number, lightFrom: number, cards: boolean) {
    this.frustum.setFromProjectionMatrix(this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const first = (e: number) => Math.max(Math.floor((e - range) / BLOCK_M), 0)
    const last = (e: number, half: number) => Math.floor(Math.min(e + range, 2 * half) / BLOCK_M)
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
        this.box.min.set(x0 - halfX - TREE_CELL_M, low - margin, y0 - halfY - TREE_CELL_M).multiplyScalar(UNITS_PER_METER)
        this.box.max.set(x0 + BLOCK_M - halfX + TREE_CELL_M, high + margin + TREE_MAX_M, y0 + BLOCK_M - halfY + TREE_CELL_M).multiplyScalar(UNITS_PER_METER)
        if (!this.frustum.intersectsBox(this.box)) continue
        // Which models the trees of the block may be, as they turn lighter between 0.8 and 1.2 times lightFrom
        const nearest = Math.sqrt(dx * dx + dy * dy + dz * dz)
        const farthest = nearest + Math.SQRT2 * BLOCK_M + 2 * margin + TREE_CELL_M
        const sets = (!lightFrom || nearest < 1.2 * lightFrom ? [0] : []).concat(lightFrom && farthest >= 0.8 * lightFrom ? [KINDS] : [])
        for (let y = 0; y < BLOCK; y++) {
          for (let x = 0; x < BLOCK; x++) {
            const cellX = bx * BLOCK + x + TREE_CELL_ORIGIN
            const cellY = by * BLOCK + y + TREE_CELL_ORIGIN
            if (cards) {
              this.cells[0]!.setXY(this.counts[0]!++, cellX, cellY)
              continue
            }
            for (const set of sets) {
              for (const k of [set, set + 1 + shapeOf(cellX, cellY)]) this.cells[k]!.setXY(this.counts[k]!++, cellX, cellY)
            }
          }
        }
      }
    }
  }

  dispose() {
    for (const { geometry, material } of this.meshes) {
      geometry.dispose()
      material.dispose()
    }
    for (const texture of this.textures) texture.dispose()
    this.clumps.dispose()
    this.cards.dispose()
  }
}
