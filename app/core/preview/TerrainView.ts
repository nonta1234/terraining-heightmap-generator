/**
 * Terrain preview with Three.js (ADR 0008, ADR 0015 §3 / §6). Display only; no pipeline stages yet.
 * - 3D: coarse mesh displaced in the vertex shader from the R32F height texture, Mapbox-like controls
 *   (left drag: pan, right drag: rotate / tilt, wheel: zoom to cursor)
 * - 2D: one quad in the output orientation, pan and zoom only
 * Load lazily (dynamic import) so that Three.js stays out of the initial bundle.
 * The CPU-side proxy stays the source of truth; the GPU textures are rebuilt after a context loss.
 */
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DoubleSide,
  FloatType,
  LinearFilter,
  Mesh,
  NearestFilter,
  NoColorSpace,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  RedFormat,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  WebGLRenderer,
} from 'three'
import { MapControls } from 'three/examples/jsm/controls/MapControls.js'
import type { ProxyGrid } from '~/core/proxy/grid'
import type { WaterMesh } from '~/core/water/polygons'
import { terrainFragmentShader, terrainVertexShader, waterFragmentShader, waterVertexShader } from './shaders'

export type ViewMode = '2d' | '3d'

/** Color stops: position 0..1 of the height range, sRGB hex */
export type ColorStops = readonly (readonly [number, string])[]

export const COLOR_PRESETS = {
  grayscale: [[0, '#000000'], [1, '#ffffff']],
  hypsometric: [[0, '#3f7f4f'], [0.25, '#a8c27a'], [0.5, '#e8d58c'], [0.75, '#a07a52'], [1, '#f4f1ec']],
} as const satisfies Record<string, ColorStops>

/** Maximum mesh segments per side in 3D (ADR 0008: a coarse grid, details come from the fragment shader) */
const MAX_SEGMENTS = 511
/** The scene is in km */
const UNITS_PER_METER = 1 / 1000

export class TerrainView {
  private renderer: WebGLRenderer
  private container: HTMLElement
  private mode: ViewMode = '3d'
  private scene2d = new Scene()
  private scene3d = new Scene()
  private camera2d = new OrthographicCamera(-1, 1, 1, -1, -1000, 1000)
  private camera3d = new PerspectiveCamera(45, 1, 0.01, 1000)
  private controls2d: MapControls
  private controls3d: MapControls
  private material2d: ShaderMaterial
  private material3d: ShaderMaterial
  private mesh2d?: Mesh
  private mesh3d?: Mesh
  private heightTexture?: DataTexture
  private rampTexture: DataTexture
  private emptyMask = createDataTexture(new Uint8Array(1), 1, UnsignedByteType)
  private emptySdf = createDataTexture(new Float32Array([1e9]), 1, FloatType)
  private maskTexture?: DataTexture
  private sdfTexture?: DataTexture
  private showWater = true
  private waterGeometry?: BufferGeometry
  private waterMaterial2d: ShaderMaterial
  private waterMaterial3d: ShaderMaterial
  private water2d?: Mesh
  private water3d?: Mesh
  private showDistance = false
  private sizeKm = 1
  private resizeObserver: ResizeObserver
  private frame = 0

  constructor(container: HTMLElement) {
    this.container = container
    this.renderer = new WebGLRenderer({ antialias: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    container.appendChild(this.renderer.domElement)

    this.rampTexture = createRampTexture(COLOR_PRESETS.grayscale)
    const uniforms = () => ({
      uHeight: { value: null as DataTexture | null },
      uRamp: { value: this.rampTexture },
      uSide: { value: 1 },
      uPadding: { value: 0 },
      uInner: { value: 1 },
      uSpacing: { value: 1 },
      uMinHeight: { value: 0 },
      uMaxHeight: { value: 1 },
      uExaggeration: { value: 1 },
      uUnitsPerMeter: { value: UNITS_PER_METER },
      uDisplace: { value: 0 },
      uWaterMask: { value: this.emptyMask },
      uSdf: { value: this.emptySdf },
      uShowWater: { value: false },
      uShowDistance: { value: false },
      uDistanceStep: { value: 100 },
    })
    const materialParams = { vertexShader: terrainVertexShader, fragmentShader: terrainFragmentShader }
    this.material2d = new ShaderMaterial({ ...materialParams, uniforms: uniforms() })
    this.material3d = new ShaderMaterial({ ...materialParams, uniforms: { ...uniforms(), uDisplace: { value: 1 } } })

    const waterUniforms = (displace: number) => ({
      uHeight: { value: null as DataTexture | null },
      uSide: { value: 1 },
      uPadding: { value: 0 },
      uInner: { value: 1 },
      uExaggeration: { value: 1 },
      uUnitsPerMeter: { value: UNITS_PER_METER },
      uDisplace: { value: displace },
      uSize: { value: 1 },
      uOpacity: { value: 0.45 },
    })
    const waterParams = {
      vertexShader: waterVertexShader,
      fragmentShader: waterFragmentShader,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      // Draw over the terrain at the same height
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }
    this.waterMaterial2d = new ShaderMaterial({ ...waterParams, uniforms: waterUniforms(0) })
    this.waterMaterial3d = new ShaderMaterial({ ...waterParams, uniforms: waterUniforms(1) })

    const canvas = this.renderer.domElement
    this.controls2d = new MapControls(this.camera2d, canvas)
    this.controls2d.enableRotate = false
    this.controls2d.screenSpacePanning = true
    this.controls2d.zoomToCursor = true
    this.controls2d.enabled = false
    this.controls2d.addEventListener('change', this.requestRender)

    this.controls3d = new MapControls(this.camera3d, canvas)
    this.controls3d.zoomToCursor = true
    this.controls3d.maxPolarAngle = Math.PI / 2 - 0.05
    this.controls3d.addEventListener('change', this.requestRender)

    canvas.addEventListener('webglcontextlost', this.onContextLost)
    canvas.addEventListener('webglcontextrestored', this.requestRender)

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(container)
    this.resize()
  }

  /** Show a proxy. The data is kept by reference (do not transfer it away afterwards). */
  public setProxy(grid: ProxyGrid, data: Float32Array) {
    const maxSize = this.renderer.capabilities.maxTextureSize
    if (grid.side > maxSize) {
      throw new Error(`The preview (${grid.side} px) exceeds this device's maximum texture size (${maxSize} px). Lower the preview resolution.`)
    }

    this.heightTexture?.dispose()
    const texture = createDataTexture(data, grid.side, FloatType)
    this.heightTexture = texture

    const { min, max } = innerRange(grid, data)
    const sizeKmForWater = (grid.n - 1) * grid.spacing * UNITS_PER_METER
    for (const m of [this.waterMaterial2d, this.waterMaterial3d]) {
      const u = m.uniforms
      u.uHeight.value = texture
      u.uSide.value = grid.side
      u.uPadding.value = grid.padding
      u.uInner.value = grid.n
      u.uSize.value = sizeKmForWater
    }
    for (const m of [this.material2d, this.material3d]) {
      const u = m.uniforms
      u.uHeight.value = texture
      u.uSide.value = grid.side
      u.uPadding.value = grid.padding
      u.uInner.value = grid.n
      u.uSpacing.value = grid.spacing
      u.uMinHeight.value = min
      u.uMaxHeight.value = max
    }

    // The plane spans the inner samples: (n - 1) * spacing
    const sizeKm = (grid.n - 1) * grid.spacing * UNITS_PER_METER
    const sizeChanged = Math.abs(sizeKm - this.sizeKm) > 1e-9 || !this.mesh2d
    this.sizeKm = sizeKm
    const segments = Math.min(grid.n - 1, MAX_SEGMENTS)

    this.mesh2d?.geometry.dispose()
    this.mesh3d?.geometry.dispose()
    this.scene2d.clear()
    this.scene3d.clear()
    this.mesh2d = new Mesh(new PlaneGeometry(sizeKm, sizeKm, 1, 1), this.material2d)
    this.mesh3d = new Mesh(new PlaneGeometry(sizeKm, sizeKm, segments, segments), this.material3d)
    this.mesh3d.rotation.x = -Math.PI / 2 // plane z (height) -> world y; uv v = 1 at the far side (north)
    this.mesh3d.frustumCulled = false // displaced in the vertex shader
    this.scene2d.add(this.mesh2d)
    this.scene3d.add(this.mesh3d)
    this.addWaterMeshes()

    if (sizeChanged) this.resetCamera()
    this.requestRender()
  }

  /**
   * Water type mask, signed distance field (same grid as the proxy; ADR 0005 §20 / §21)
   * and the water polygons for the semi-transparent water surface
   */
  public setWater(side: number, mask: Uint8Array, sdf: Float32Array, mesh: WaterMesh) {
    this.maskTexture?.dispose()
    this.sdfTexture?.dispose()
    this.maskTexture = createDataTexture(mask, side, UnsignedByteType)
    this.sdfTexture = createDataTexture(sdf, side, FloatType)

    this.waterGeometry?.dispose()
    const count = mesh.positions.length / 2
    const positions = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      positions[i * 3] = mesh.positions[i * 2]
      positions[i * 3 + 1] = mesh.positions[i * 2 + 1]
    }
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(positions, 3))
    geometry.setAttribute('aType', new BufferAttribute(Float32Array.from(mesh.types), 1))
    geometry.setIndex(new BufferAttribute(mesh.indices, 1))
    this.waterGeometry = geometry
    this.addWaterMeshes()
    this.applyWaterUniforms()
  }

  public clearWater() {
    this.maskTexture?.dispose()
    this.sdfTexture?.dispose()
    this.maskTexture = undefined
    this.sdfTexture = undefined
    this.waterGeometry?.dispose()
    this.waterGeometry = undefined
    this.addWaterMeshes()
    this.applyWaterUniforms()
  }

  private addWaterMeshes() {
    if (this.water2d) this.scene2d.remove(this.water2d)
    if (this.water3d) this.scene3d.remove(this.water3d)
    this.water2d = undefined
    this.water3d = undefined
    if (!this.waterGeometry) return
    this.water2d = new Mesh(this.waterGeometry, this.waterMaterial2d)
    this.water3d = new Mesh(this.waterGeometry, this.waterMaterial3d)
    this.water3d.rotation.x = -Math.PI / 2
    for (const m of [this.water2d, this.water3d]) {
      m.frustumCulled = false
      m.renderOrder = 1
      m.visible = this.showWater
    }
    this.scene2d.add(this.water2d)
    this.scene3d.add(this.water3d)
  }

  public setWaterDisplay(showWater: boolean, showDistance: boolean) {
    this.showWater = showWater
    this.showDistance = showDistance
    this.applyWaterUniforms()
  }

  private applyWaterUniforms() {
    const has = !!this.maskTexture
    for (const m of [this.material2d, this.material3d]) {
      const u = m.uniforms
      u.uWaterMask.value = this.maskTexture ?? this.emptyMask
      u.uSdf.value = this.sdfTexture ?? this.emptySdf
      u.uShowWater.value = has && this.showWater
      u.uShowDistance.value = has && this.showDistance
    }
    if (this.water2d) this.water2d.visible = this.showWater
    if (this.water3d) this.water3d.visible = this.showWater
    this.requestRender()
  }

  public setMode(mode: ViewMode) {
    this.mode = mode
    this.controls2d.enabled = mode === '2d'
    this.controls3d.enabled = mode === '3d'
    this.requestRender()
  }

  public setExaggeration(value: number) {
    for (const m of [this.material2d, this.material3d, this.waterMaterial2d, this.waterMaterial3d]) m.uniforms.uExaggeration.value = value
    this.requestRender()
  }

  public setColorStops(stops: ColorStops) {
    const old = this.rampTexture
    this.rampTexture = createRampTexture(stops)
    this.material2d.uniforms.uRamp.value = this.rampTexture
    this.material3d.uniforms.uRamp.value = this.rampTexture
    old.dispose()
    this.requestRender()
  }

  /** Fit the whole range: 2D top-down, 3D from the south at 50 deg tilt */
  public resetCamera() {
    const s = this.sizeKm
    this.camera2d.position.set(0, 0, 10)
    this.camera2d.zoom = 1
    this.controls2d.target.set(0, 0, 0)
    this.camera3d.near = s / 1000
    this.camera3d.far = s * 20
    const tilt = 50 * Math.PI / 180
    const dist = s * 1.3
    this.camera3d.position.set(0, dist * Math.cos(tilt), dist * Math.sin(tilt))
    this.controls3d.target.set(0, 0, 0)
    this.controls3d.minDistance = s / 200
    this.controls3d.maxDistance = s * 5
    this.resize()
    this.controls2d.update()
    this.controls3d.update()
  }

  public dispose() {
    cancelAnimationFrame(this.frame)
    this.resizeObserver.disconnect()
    this.controls2d.dispose()
    this.controls3d.dispose()
    this.mesh2d?.geometry.dispose()
    this.mesh3d?.geometry.dispose()
    this.material2d.dispose()
    this.material3d.dispose()
    this.waterMaterial2d.dispose()
    this.waterMaterial3d.dispose()
    this.waterGeometry?.dispose()
    this.heightTexture?.dispose()
    this.maskTexture?.dispose()
    this.sdfTexture?.dispose()
    this.emptyMask.dispose()
    this.emptySdf.dispose()
    this.rampTexture.dispose()
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost)
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.requestRender)
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }

  private resize() {
    const w = Math.max(this.container.clientWidth, 1)
    const h = Math.max(this.container.clientHeight, 1)
    this.renderer.setSize(w, h, false)
    const aspect = w / h
    const half = this.sizeKm / 2 * 1.05
    this.camera2d.left = -half * Math.max(aspect, 1)
    this.camera2d.right = half * Math.max(aspect, 1)
    this.camera2d.top = half / Math.min(aspect, 1)
    this.camera2d.bottom = -half / Math.min(aspect, 1)
    this.camera2d.updateProjectionMatrix()
    this.camera3d.aspect = aspect
    this.camera3d.updateProjectionMatrix()
    this.requestRender()
  }

  private requestRender = () => {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      if (!this.heightTexture) return
      if (this.mode === '2d') this.renderer.render(this.scene2d, this.camera2d)
      else this.renderer.render(this.scene3d, this.camera3d)
    })
  }

  private onContextLost = (e: Event) => {
    e.preventDefault() // allow restoring; Three.js re-uploads the textures from the CPU data
  }
}

/** Single-channel texture read with texelFetch (R32F for floats, R8 for the mask) */
const createDataTexture = (data: Float32Array | Uint8Array, side: number, type: typeof FloatType | typeof UnsignedByteType) => {
  const texture = new DataTexture(data, side, side, RedFormat, type)
  texture.internalFormat = type === FloatType ? 'R32F' : 'R8'
  texture.minFilter = NearestFilter
  texture.magFilter = NearestFilter
  texture.generateMipmaps = false
  texture.flipY = false
  texture.unpackAlignment = 1
  texture.needsUpdate = true
  return texture
}

/** Min / max of the inner n x n (padding excluded) */
const innerRange = (grid: ProxyGrid, data: Float32Array) => {
  let min = Infinity
  let max = -Infinity
  for (let y = grid.padding; y < grid.padding + grid.n; y++) {
    const row = y * grid.side
    for (let x = grid.padding; x < grid.padding + grid.n; x++) {
      const v = data[row + x]
      if (v < min) min = v
      if (v > max) max = v
    }
  }
  return { min, max }
}

/** 256 x 1 color ramp (RGBA8, linear filtering is fine for 8-bit textures) */
const createRampTexture = (stops: ColorStops) => {
  const width = 256
  const pixels = new Uint8Array(width * 4)
  const parsed = [...stops].sort((a, b) => a[0] - b[0]).map(([p, hex]) => ({ p, rgb: hexToRgb(hex) }))
  for (let i = 0; i < width; i++) {
    const t = i / (width - 1)
    let k = 0
    while (k < parsed.length - 2 && t > parsed[k + 1].p) k++
    const a = parsed[k]
    const b = parsed[Math.min(k + 1, parsed.length - 1)]
    const f = b.p > a.p ? Math.min(Math.max((t - a.p) / (b.p - a.p), 0), 1) : 0
    for (let c = 0; c < 3; c++) pixels[i * 4 + c] = Math.round(a.rgb[c] + (b.rgb[c] - a.rgb[c]) * f)
    pixels[i * 4 + 3] = 255
  }
  const texture = new DataTexture(pixels, width, 1, RGBAFormat, UnsignedByteType)
  texture.minFilter = LinearFilter
  texture.magFilter = LinearFilter
  texture.colorSpace = NoColorSpace
  texture.needsUpdate = true
  return texture
}

const hexToRgb = (hex: string) => {
  const v = Number.parseInt(hex.slice(1), 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}
