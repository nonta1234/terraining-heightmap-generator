/**
 * Elevation labels of the preview contours (user decision 2026-12-12): one label per 100 m contour, 2D and 3D, the
 * text always horizontal and of a constant size on the screen.
 *
 * The candidates (core/contours/labels.ts) come from the last read-back of the final heights, so the labels stay as
 * they were until the next one (user decision 2026-12-12). On each drawn frame whose camera changed, the candidates
 * are projected and thinned out on the CPU: in priority order (coarse lattice tiers first) a label is shown when it is
 * on the screen, does not overlap a shown one and is far enough from a shown one of the same height. In 3D a label is
 * also left out when the terrain is between the camera and it: a ray march over the 3D mesh heights, label by label,
 * so that a label is either whole or gone (a depth test would cut it in half on slopes)
 */
import { CanvasTexture, InstancedBufferAttribute, InstancedBufferGeometry, LinearFilter, Matrix4, Mesh, PlaneGeometry, ShaderMaterial, Vector2, Vector3, type Camera, type IUniform, type Scene } from 'three'
import type { RasterSize } from '~/types/grid'
import type { LabelCandidates, LabelGrid, MeshSegments, ViewMode } from '~/types/preview'

/** Most labels shown at once */
const MAX_SHOWN = 300
/** Free space kept around each label (CSS px) */
const MARGIN_PX = 8
/** Least distance between two labels of the same height (CSS px), so that one contour is not labeled over and over */
const SAME_LEVEL_PX = 220
/** Cell of the screen hash of the shown labels (CSS px) */
const HASH_PX = 64
/** Ray march: steps from the camera to the label, and how far below the ray the terrain may come (m) */
const RAY_STEPS = 64
const RAY_TOLERANCE_M = 8
/** The last part of the ray (in mesh cells) is not tested: the label stands on the terrain there */
const RAY_SKIP_CELLS = 1.5

/** Label text: font and the halo around the letters (provisional, to be chosen by the user) */
const FONT_PX = 12
const FONT = `700 ${FONT_PX}px Inter, sans-serif`
const HALO_PX = 3
/** Colors: [text, halo] for the land colors, and for grayscale and the realistic colors */
const COLORS_LAND = [[0.30, 0.18, 0.08], [1.0, 0.97, 0.90]] as const
const COLORS_GRAY = [[1.0, 1.0, 1.0], [0.0, 0.0, 0.0]] as const
const HALO_ALPHA = 0.75

const vertexShader = /* glsl */ `
precision highp float;
uniform float uExaggeration;
uniform float uUnitsPerMeter;
uniform float uDisplace;
/** Size of the view (CSS px) */
uniform vec2 uViewport;
/** Plane x, y (scene units) and the height (m) */
attribute vec3 aAnchor;
/** Atlas rectangle (u0, v0, u1, v1) */
attribute vec4 aRect;
/** Label size (CSS px) */
attribute vec2 aSize;
varying vec2 vUv;

void main() {
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(aAnchor.xy, aAnchor.z * uExaggeration * uUnitsPerMeter * uDisplace, 1.0);
  // position: the quad corners -0.5..0.5, spread on the screen around the anchor
  clip.xy += position.xy * aSize * 2.0 / uViewport * clip.w;
  gl_Position = clip;
  vUv = mix(aRect.xy, aRect.zw, position.xy + 0.5);
}
`

const fragmentShader = /* glsl */ `
precision highp float;
uniform sampler2D uAtlas;
uniform vec3 uTextColor;
uniform vec3 uHaloColor;
uniform float uHaloAlpha;
varying vec2 vUv;

void main() {
  // r: letters, g: letters with their halo
  vec2 c = texture2D(uAtlas, vUv).rg;
  // The letters over the halo
  float halo = c.g * uHaloAlpha * (1.0 - c.r);
  float alpha = c.r + halo;
  if (alpha < 0.01) discard;
  gl_FragColor = vec4((uTextColor * c.r + uHaloColor * halo) / alpha, alpha);
}
`

interface Glyph {
  /** Atlas rectangle */
  rect: [number, number, number, number]
  /** Size (CSS px) */
  w: number
  h: number
}

/** Shared by the 2D and 3D materials: the 3D one takes the terrain's own exaggeration and relief objects */
interface SharedUniforms {
  uExaggeration: IUniform<number>
  uUnitsPerMeter: IUniform<number>
  uDisplace: IUniform<number>
}

export class ContourLabels {
  private geometry = new InstancedBufferGeometry()
  private anchor = new InstancedBufferAttribute(new Float32Array(MAX_SHOWN * 3), 3)
  private rect = new InstancedBufferAttribute(new Float32Array(MAX_SHOWN * 4), 4)
  private size = new InstancedBufferAttribute(new Float32Array(MAX_SHOWN * 2), 2)
  private canvas = document.createElement('canvas')
  private atlas = new CanvasTexture(this.canvas)
  private common = {
    uAtlas: { value: this.atlas },
    uViewport: { value: new Vector2(1, 1) },
    uTextColor: { value: new Vector3(...COLORS_GRAY[0]) },
    uHaloColor: { value: new Vector3(...COLORS_GRAY[1]) },
    uHaloAlpha: { value: HALO_ALPHA },
  }

  private material2d: ShaderMaterial
  private material3d: ShaderMaterial
  readonly mesh2d: Mesh
  readonly mesh3d: Mesh

  private glyphs = new Map<number, Glyph>()
  private candidates?: LabelCandidates
  private grid?: LabelGrid
  /** Plane x, y of each candidate (scene units) */
  private planeX = new Float32Array(0)
  private planeY = new Float32Array(0)
  private heights?: Float32Array
  private segments: MeshSegments = { x: 1, y: 1 }
  /** Plane (km) */
  private plane: RasterSize = { width: 1, height: 1 }
  private enabled = false
  /** State of the last thinning out, to skip frames whose view did not change */
  private lastKey = ''
  private version = 0
  private viewMatrix = new Matrix4()

  /** requestDraw: draw again on the next frame (the atlas changed outside a draw) */
  constructor(shared3d: SharedUniforms, private requestDraw: () => void) {
    const base = new PlaneGeometry(1, 1)
    this.geometry.index = base.index
    this.geometry.setAttribute('position', base.getAttribute('position'))
    this.geometry.setAttribute('aAnchor', this.anchor)
    this.geometry.setAttribute('aRect', this.rect)
    this.geometry.setAttribute('aSize', this.size)
    this.geometry.instanceCount = 0
    const params = { vertexShader, fragmentShader, transparent: true, depthTest: false, depthWrite: false }
    this.material2d = new ShaderMaterial({ ...params, uniforms: { ...this.common, uExaggeration: { value: 1 }, uUnitsPerMeter: { value: 1 }, uDisplace: { value: 0 } } })
    this.material3d = new ShaderMaterial({ ...params, uniforms: { ...this.common, ...shared3d } })
    this.mesh2d = new Mesh(this.geometry, this.material2d)
    this.mesh3d = new Mesh(this.geometry, this.material3d)
    this.mesh3d.rotation.x = -Math.PI / 2 // like the terrain: plane z -> world y
    for (const m of [this.mesh2d, this.mesh3d]) {
      m.frustumCulled = false
      m.renderOrder = 2 // over the water
    }
    this.atlas.minFilter = LinearFilter
    this.atlas.generateMipmaps = false
    // The atlas is drawn again with Inter once it is loaded (the first one may fall back to sans-serif)
    document.fonts?.load(FONT).then(() => {
      if (!this.candidates) return
      // The glyph rectangles move: place the labels again and draw
      this.buildAtlas()
      this.invalidate()
      this.requestDraw()
    }).catch(() => {})
  }

  /** Put the meshes into the scenes (the viewer clears them on every new DEM) */
  addTo(scene2d: Scene, scene3d: Scene) {
    scene2d.add(this.mesh2d)
    scene3d.add(this.mesh3d)
  }

  /** Contours shown (any step): labels on */
  setEnabled(on: boolean) {
    this.enabled = on
    this.invalidate()
  }

  /** Label colors for the land colors (true), or for grayscale and the realistic colors */
  setLandColors(land: boolean) {
    const [text, halo] = land ? COLORS_LAND : COLORS_GRAY
    this.common.uTextColor.value.set(text[0], text[1], text[2])
    this.common.uHaloColor.value.set(halo[0], halo[1], halo[2])
  }

  setViewport(w: number, h: number) {
    this.common.uViewport.value.set(w, h)
    this.invalidate()
  }

  /** New candidates from a read-back; plane: km; heights: the 3D mesh heights (meshHeights) */
  setCandidates(grid: LabelGrid, plane: RasterSize, candidates: LabelCandidates, heights: Float32Array, segments: MeshSegments) {
    this.grid = grid
    this.plane = plane
    this.candidates = candidates
    this.heights = heights
    this.segments = segments
    const { count, sx, sy } = candidates
    this.planeX = new Float32Array(count)
    this.planeY = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      this.planeX[i] = ((sx[i]! - grid.padding) / (grid.nx - 1) - 0.5) * plane.width
      this.planeY[i] = -((sy[i]! - grid.padding) / (grid.ny - 1) - 0.5) * plane.height
    }
    this.buildAtlas()
    this.invalidate()
  }

  clear() {
    this.candidates = undefined
    this.heights = undefined
    this.geometry.instanceCount = 0
    this.invalidate()
  }

  private invalidate() {
    this.version++
  }

  /** One text per height of the candidates: r = letters, g = letters with the halo, on black (no alpha) */
  private buildAtlas() {
    const c = this.candidates
    if (!c) return
    const levels = [...new Set(c.level.subarray(0, c.count))].sort((a, b) => a - b)
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const ctx = this.canvas.getContext('2d')!
    ctx.font = FONT
    const h = FONT_PX + HALO_PX * 2 + 2
    const widths = levels.map(l => Math.ceil(ctx.measureText(String(l)).width) + HALO_PX * 2 + 2)
    // Rows of at most 1024 CSS px
    const rowMax = 1024
    let x = 0
    let rows = 1
    for (const w of widths) {
      if (x + w > rowMax) {
        rows++
        x = 0
      }
      x += w
    }
    this.canvas.width = Math.ceil(rowMax * dpr)
    this.canvas.height = Math.ceil(rows * h * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, rowMax, rows * h)
    ctx.font = FONT
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.globalCompositeOperation = 'lighter'
    this.glyphs.clear()
    const W = rowMax
    const H = rows * h
    x = 0
    let y = 0
    levels.forEach((level, i) => {
      const w = widths[i]!
      if (x + w > rowMax) {
        x = 0
        y += h
      }
      const text = String(level)
      const tx = x + HALO_PX + 1
      const ty = y + h / 2
      // Halo with the letters in green, then the letters in red on top (added: channels stay apart)
      ctx.strokeStyle = ctx.fillStyle = '#00ff00'
      ctx.lineWidth = HALO_PX * 2
      ctx.strokeText(text, tx, ty)
      ctx.fillText(text, tx, ty)
      ctx.fillStyle = '#ff0000'
      ctx.fillText(text, tx, ty)
      // v = 1 at the top of the texture (flipY)
      this.glyphs.set(level, { rect: [x / W, 1 - (y + h) / H, (x + w) / W, 1 - y / H], w, h })
      x += w
    })
    ctx.globalCompositeOperation = 'source-over'
    this.atlas.dispose() // the size may have changed: upload anew
    this.atlas.needsUpdate = true
  }

  /**
   * Choose the labels shown for this frame, before it is drawn. mode: the scene drawn; displace: the relief of 3D
   * (0..1); exaggeration: the vertical exaggeration
   */
  update(mode: ViewMode, camera: Camera, displace: number, exaggeration: number) {
    const c = this.candidates
    const show = this.enabled && !!c && c.count > 0
    this.mesh2d.visible = show && mode === '2d'
    this.mesh3d.visible = show && mode === '3d'
    if (!show) return
    camera.updateMatrixWorld()
    const key = `${this.version}|${mode}|${displace}|${exaggeration}|${camera.matrixWorld.elements.join(',')}|${camera.projectionMatrix.elements.join(',')}`
    if (key === this.lastKey) return
    this.lastKey = key

    const { x: vw, y: vh } = this.common.uViewport.value
    const m = this.viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements
    const zScale = mode === '3d' ? exaggeration * displace / 1000 : 0
    const cam = camera.position
    const hash = new Map<number, { x0: number, y0: number, x1: number, y1: number }[]>()
    const byLevel = new Map<number, { x: number, y: number }[]>()
    const sameSq = SAME_LEVEL_PX ** 2
    let shown = 0
    const anchors = this.anchor.array as Float32Array
    const rects = this.rect.array as Float32Array
    const sizes = this.size.array as Float32Array

    for (let i = 0; i < c.count && shown < MAX_SHOWN; i++) {
      const level = c.level[i]!
      const glyph = this.glyphs.get(level)
      if (!glyph) continue
      // World position: 2D plane (x, y, 0); 3D mesh rotated, plane (x, y, z) -> world (x, z, -y)
      const px = this.planeX[i]!
      const py = this.planeY[i]!
      const wx = px
      const wy = mode === '3d' ? level * zScale : py
      const wz = mode === '3d' ? -py : 0
      const cw = m[3]! * wx + m[7]! * wy + m[11]! * wz + m[15]!
      if (cw <= 0) continue
      const sx = ((m[0]! * wx + m[4]! * wy + m[8]! * wz + m[12]!) / cw + 1) / 2 * vw
      const sy = (1 - (m[1]! * wx + m[5]! * wy + m[9]! * wz + m[13]!) / cw) / 2 * vh
      const hw = glyph.w / 2 + MARGIN_PX
      const hh = glyph.h / 2 + MARGIN_PX
      if (sx - glyph.w / 2 < 0 || sx + glyph.w / 2 > vw || sy - glyph.h / 2 < 0 || sy + glyph.h / 2 > vh) continue
      const box = { x0: sx - hw, y0: sy - hh, x1: sx + hw, y1: sy + hh }
      if (this.overlaps(hash, box)) continue
      const same = byLevel.get(level)
      if (same?.some(p => (p.x - sx) ** 2 + (p.y - sy) ** 2 < sameSq)) continue
      if (mode === '3d' && this.hiddenByTerrain(cam, wx, wy, wz, zScale)) continue

      this.addToHash(hash, box)
      if (same) same.push({ x: sx, y: sy })
      else byLevel.set(level, [{ x: sx, y: sy }])
      anchors.set([px, py, level], shown * 3)
      rects.set(glyph.rect, shown * 4)
      sizes.set([glyph.w, glyph.h], shown * 2)
      shown++
    }
    this.geometry.instanceCount = shown
    for (const a of [this.anchor, this.rect, this.size]) a.needsUpdate = true
  }

  private overlaps(hash: Map<number, { x0: number, y0: number, x1: number, y1: number }[]>, b: { x0: number, y0: number, x1: number, y1: number }) {
    for (let gy = Math.floor(b.y0 / HASH_PX); gy <= Math.floor(b.y1 / HASH_PX); gy++) {
      for (let gx = Math.floor(b.x0 / HASH_PX); gx <= Math.floor(b.x1 / HASH_PX); gx++) {
        for (const o of hash.get(gy * 4096 + gx) ?? []) {
          if (b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0) return true
        }
      }
    }
    return false
  }

  private addToHash(hash: Map<number, { x0: number, y0: number, x1: number, y1: number }[]>, b: { x0: number, y0: number, x1: number, y1: number }) {
    for (let gy = Math.floor(b.y0 / HASH_PX); gy <= Math.floor(b.y1 / HASH_PX); gy++) {
      for (let gx = Math.floor(b.x0 / HASH_PX); gx <= Math.floor(b.x1 / HASH_PX); gx++) {
        const k = gy * 4096 + gx
        const list = hash.get(k)
        if (list) list.push(b)
        else hash.set(k, [b])
      }
    }
  }

  /** 3D: the terrain (the mesh heights, scaled as drawn) comes above the ray from the camera to the label */
  private hiddenByTerrain(cam: Vector3, ax: number, ay: number, az: number, zScale: number) {
    const heights = this.heights
    const g = this.grid
    if (!heights || !g || zScale <= 0) return false
    const seg = this.segments
    const { width, height } = this.plane
    const dx = ax - cam.x
    const dy = ay - cam.y
    const dz = az - cam.z
    // Leave out the end near the label, where the ray meets the terrain it stands on
    const length = Math.hypot(dx, dz)
    const skip = length > 0 ? Math.min(RAY_SKIP_CELLS * width / seg.x / length, 1) : 1
    const tolerance = RAY_TOLERANCE_M * zScale
    for (let s = 1; s < RAY_STEPS; s++) {
      const t = s / RAY_STEPS
      if (t > 1 - skip) break
      const x = cam.x + dx * t
      const y = cam.y + dy * t
      const z = cam.z + dz * t
      // World (x, z) -> mesh cell coordinates: plane x = x, plane y = -z; row 0 is the north edge
      const u = (x / width + 0.5) * seg.x
      const v = (0.5 + z / height) * seg.y
      if (u < 0 || v < 0 || u > seg.x || v > seg.y) continue
      const i0 = Math.min(Math.floor(u), seg.x - 1)
      const j0 = Math.min(Math.floor(v), seg.y - 1)
      const tu = u - i0
      const tv = v - j0
      const r = seg.x + 1
      const top = heights[j0 * r + i0]! * (1 - tu) + heights[j0 * r + i0 + 1]! * tu
      const bottom = heights[(j0 + 1) * r + i0]! * (1 - tu) + heights[(j0 + 1) * r + i0 + 1]! * tu
      if ((top * (1 - tv) + bottom * tv) * zScale > y + tolerance) return true
    }
    return false
  }

  dispose() {
    this.geometry.dispose()
    this.material2d.dispose()
    this.material3d.dispose()
    this.atlas.dispose()
  }
}
