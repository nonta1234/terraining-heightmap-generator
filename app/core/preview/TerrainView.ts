/**
 * Terrain preview with Three.js (ADR 0008, ADR 0015 §3 / §6). Display only; no pipeline stages yet.
 * - 3D: coarse mesh displaced in the vertex shader from the R32F height texture, Mapbox-like controls
 *   (left drag: pan, right drag: rotate / tilt, wheel: zoom to cursor)
 * - 2D: one quad in the output orientation, pan and zoom only
 * Load lazily (dynamic import) so that Three.js stays out of the initial bundle.
 * The CPU-side preview DEM stays the source of truth; the GPU textures are rebuilt after a context loss.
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
  Spherical,
  UnsignedByteType,
  Vector3,
  WebGLRenderer,
  type Texture,
} from 'three'
import { MapControls } from 'three/examples/jsm/controls/MapControls.js'
import type { SampleGrid } from '~/core/grid/sampleGrid'
import { normalizedToSample, sampleToNormalized } from '~/core/water/depthCorrection'
import type { WaterMesh } from '~/core/water/polygons'
import { PROFILE_LUT_SIZE, profileTable, type WaterProfile } from '~/core/water/profile'
import { applyBlurSharpen } from '~/core/effects/blurSharpen'
import { applyNoise } from '~/core/effects/noise'
import { applyWaterStage } from '~/core/water/stage'
import { EffectPipeline, vertexShader as passVertexShader } from './effectPasses'
import { EFFECT_DEFAULTS, type EffectParams } from '~/core/effects/params'
import { COLOR_PRESETS, WATER_DEFAULT, type ColorStops } from './colors'
import { stageReadbackFragmentShader, terrainFragmentShader, terrainVertexShader, waterFragmentShader, waterVertexShader, strataFragmentShader, strataVertexShader, waterWallFragmentShader, waterWallVertexShader } from './shaders'

export type ViewMode = '2d' | '3d'

export { COLOR_PRESETS, WATER_DEFAULT, type ColorStops }

/** Water stage parameters for the test (ADR 0005 §22). Lengths in m */
export interface WaterStageParams {
  depthOcean: number
  depthFresh: number
  ocean: WaterProfile
  fresh: WaterProfile
  /** Land offset F, common to ocean and fresh water */
  landOffset: number
}


/** Difference between the preview (GPU) and the CPU reference of a stage (m) */
export interface ParityDiff {
  max: number
  mean: number
  /** Sample with the largest difference */
  at: { x: number, y: number }
}

const diffOf = (gpu: Float32Array, cpu: Float32Array, side: number): ParityDiff => {
  let max = 0
  let sum = 0
  let at = 0
  for (let i = 0; i < gpu.length; i++) {
    const d = Math.abs(gpu[i]! - cpu[i]!)
    sum += d
    if (d > max) {
      max = d
      at = i
    }
  }
  return { max, mean: sum / gpu.length, at: { x: at % side, y: Math.floor(at / side) } }
}

/** All effect stages off */
const NO_EFFECTS: EffectParams = EFFECT_DEFAULTS

/** Maximum mesh segments per side in 3D (ADR 0008: a coarse grid, details come from the fragment shader) */
const MAX_SEGMENTS = 511
/** The scene is in km */
const UNITS_PER_METER = 1 / 1000
/** Duration of the eased camera reset (ms) */
const CAMERA_EASE_MS = 600
/**
 * Keyboard moves on the focused view (like the Map tab, mapbox-gl's keyboard handler): arrow keys pan by KEY_PAN_PX
 * screen pixels, + / - zoom in / out by KEY_ZOOM_FACTOR, Shift + Left / Right rotates by KEY_ROTATE_DEG (2D and 3D)
 * and in 3D Shift + Up / Down tilts by KEY_TILT_DEG (user decisions 2026-12-09). Each move eases over KEY_EASE_MS; repeated keys
 * add up
 */
const KEY_PAN_PX = 100
const KEY_ROTATE_DEG = 15
const KEY_TILT_DEG = 10
/** One zoom level, as on the map */
const KEY_ZOOM_FACTOR = 2
const KEY_EASE_MS = 300
/**
 * 2D <-> 3D switch (user decision 2026-12-09): the 3D camera turns between straight down and its tilt while the
 * relief rises from flat, over SWITCH_MS. Straight down and flat, the perspective view of the plane matches the 2D
 * view, so 2D takes over (or hands over) without a jump
 */
const SWITCH_MS = 300
/** Polar angle (rad) of "straight down": not 0, so that the camera keeps its bearing */
const TOP_PHI = 1e-3

/** Textures the uniforms start with */
interface UniformTextures {
  ramp: DataTexture
  emptyMask: DataTexture
  emptySdf: DataTexture
  profile: DataTexture
}

/** Uniforms of the terrain shaders (shaders.ts) */
const terrainUniforms = (t: UniformTextures) => ({
  uHeight: { value: null as Texture | null },
  uRamp: { value: t.ramp },
  uSide: { value: 1 },
  uPadding: { value: 0 },
  uInner: { value: 1 },
  uSpacing: { value: 1 },
  uMinHeight: { value: 0 },
  uMaxHeight: { value: 1 },
  uLandRamp: { value: false },
  uLandMin: { value: 0 },
  uExaggeration: { value: 1 },
  uUnitsPerMeter: { value: UNITS_PER_METER },
  uDisplace: { value: 0 },
  uWaterMask: { value: t.emptyMask },
  uSdf: { value: t.emptySdf },
  uToOcean: { value: t.emptySdf },
  uToFresh: { value: t.emptySdf },
  uWaterStage: { value: false },
  uBathymetry: { value: t.emptySdf },
  uUseBathymetry: { value: false },
  uCorrection: { value: t.emptySdf },
  uUseCorrection: { value: false },
  uEstuary: { value: t.emptySdf },
  uThinDist: { value: t.emptySdf },
  uThinHalf: { value: t.emptySdf },
  uThinWater: { value: false },
  uLineDist: { value: t.emptySdf },
  uWaterLines: { value: false },
  uLineWidth: { value: 10 },
  uDepthOcean: { value: 0 },
  uDepthFresh: { value: 0 },
  uWidthOcean: { value: 0 },
  uWidthFresh: { value: 0 },
  uLandWidthOcean: { value: 0 },
  uLandWidthFresh: { value: 0 },
  uLandOffset: { value: 0 },
  uProfile: { value: t.profile },
  uShowWater: { value: false },
  uShowDistance: { value: false },
  uDistanceStep: { value: 100 },
  uShowCorrection: { value: false },
})

type TerrainUniforms = ReturnType<typeof terrainUniforms>

/**
 * Terrain uniforms the water surface also reads: the grid, the heights and the water stages, so that it finds the
 * bottom under the surface exactly where the terrain is drawn
 */
const SHARED_WITH_WATER = [
  'uHeight',
  'uSide',
  'uPadding',
  'uInner',
  'uSpacing',
  'uExaggeration',
  'uWaterMask',
  'uSdf',
  'uToOcean',
  'uToFresh',
  'uWaterStage',
  'uBathymetry',
  'uUseBathymetry',
  'uCorrection',
  'uUseCorrection',
  'uEstuary',
  'uThinDist',
  'uThinHalf',
  'uThinWater',
  'uLineDist',
  'uWaterLines',
  'uLineWidth',
  'uDepthOcean',
  'uDepthFresh',
  'uWidthOcean',
  'uWidthFresh',
  'uLandWidthOcean',
  'uLandWidthFresh',
  'uLandOffset',
  'uProfile',
] as const satisfies readonly (keyof TerrainUniforms)[]

/**
 * Uniforms of the water surface shaders (shaders.ts). The shared ones are the terrain material's own objects, so
 * every change to the terrain reaches the water without being set twice
 */
const waterUniforms = (terrain: TerrainUniforms, displace: number) => ({
  ...(Object.fromEntries(SHARED_WITH_WATER.map(k => [k, terrain[k]])) as Pick<TerrainUniforms, typeof SHARED_WITH_WATER[number]>),
  uUnitsPerMeter: { value: UNITS_PER_METER },
  uDisplace: { value: displace },
  uSize: { value: 1 },
  uOpacity: { value: WATER_DEFAULT.opacity as number },
  uWaterColor: { value: new Vector3(...hexToUnit(WATER_DEFAULT.color)) },
  uCorrectionShade: { value: false },
})

/** Materials with their uniforms typed by name (ShaderMaterial types them as a string index) */
type TerrainMaterial = ShaderMaterial & { uniforms: ReturnType<typeof terrainUniforms> }
type WaterMaterial = ShaderMaterial & { uniforms: ReturnType<typeof waterUniforms> }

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
  private material2d: TerrainMaterial
  private material3d: TerrainMaterial
  private mesh2d?: Mesh
  private mesh3d?: Mesh
  private heightTexture?: DataTexture
  /** Stage 2 (Blur / Sharpen) on the GPU; its output feeds the later stages */
  private effects: EffectPipeline
  private effectParams: EffectParams | null = null
  private effectsDirty = false
  /** Stage 4: erosion as a change of height on top of the stage input (ADR 0015 §3) */
  private erosionTexture?: DataTexture
  /** Called when stage 2 cannot run (message), or with '' when it runs again */
  public onEffectError?: (message: string) => void
  private rampTexture: DataTexture
  private emptyMask = createDataTexture(new Uint8Array(1), 1, UnsignedByteType)
  private emptySdf = createDataTexture(new Float32Array([1e9]), 1, FloatType)
  private maskTexture?: DataTexture
  private sdfTexture?: DataTexture
  private toOceanTexture?: DataTexture
  private toFreshTexture?: DataTexture
  private estuaryTexture?: DataTexture
  private thinDistTexture?: DataTexture
  private thinHalfTexture?: DataTexture
  private thinWater = false
  private lineDistTexture?: DataTexture
  private waterLines = { on: false, width: 10 }
  private bathymetryTexture?: DataTexture
  private bathymetryMin = 0
  private useBathymetry = true
  private correctionTexture?: DataTexture
  private correctionMax = 0
  private correctionShade = false
  private grid?: SampleGrid
  /** Called after each render (camera or content changed); used by overlays */
  public onRender?: () => void
  /** Called when the shown heights may have changed (a new preview DEM, a stage parameter, the erosion, the water layers) */
  public onHeightsChange?: () => void
  private stage: WaterStageParams | null = null
  private heightRange = { min: 0, max: 1 }
  /** Lowest land height (m) inside the area: the land colors start there. Preview DEM heights outside the water mask */
  private landMin = 0
  /** Kept by reference for the lowest land height */
  private demData?: Float32Array
  private maskData?: Uint8Array
  private profileData = new Float32Array(PROFILE_LUT_SIZE * 4)
  private profileTexture = createProfileTexture(this.profileData)
  private showWater = true
  private waterGeometry?: BufferGeometry
  private waterMaterial2d: WaterMaterial
  private waterMaterial3d: WaterMaterial
  private water2d?: Mesh
  private water3d?: Mesh
  /** 3D only: the sides of the water along the area edges, from the surface down to the bottom */
  private wallGeometry?: BufferGeometry
  private wallMaterial: WaterMaterial
  private wall3d?: Mesh
  /** 3D only: the cross-section of the ground along the area edges, from the terrain down to a base below the lowest point */
  private strataMaterial: ShaderMaterial
  private strata3d?: Mesh
  private showDistance = false
  private sizeKm = 1
  private resizeObserver: ResizeObserver
  private frame = 0
  /** Frame of the eased camera move (reset or keyboard), 0 when none */
  private cameraFrame = 0
  /** Where the keyboard move under way ends, so that a key pressed during it adds to it */
  private keyGoal2d?: { x: number, y: number, zoom: number, bearing: number }
  private keyGoal3d?: { target: Vector3, orbit: Spherical }
  /** A 2D <-> 3D switch under way: sets its end state at once */
  private finishSwitch?: () => void

  constructor(container: HTMLElement) {
    this.container = container
    this.renderer = new WebGLRenderer({ antialias: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    container.appendChild(this.renderer.domElement)
    // Focusable for the keyboard moves; a click on the view focuses it too
    const view = this.renderer.domElement
    view.tabIndex = 0
    view.setAttribute('role', 'application')
    view.setAttribute('aria-label', 'Terrain preview. Arrow keys move the view, the plus and minus keys zoom, and Shift with the left and right arrow keys rotates it; in 3D, Shift with the up and down arrow keys tilts it.')
    view.addEventListener('keydown', this.onKeyDown)
    view.addEventListener('pointerdown', this.onPointerDown)

    this.rampTexture = createRampTexture(COLOR_PRESETS.grayscale)
    const textures: UniformTextures = { ramp: this.rampTexture, emptyMask: this.emptyMask, emptySdf: this.emptySdf, profile: this.profileTexture }
    const materialParams = { vertexShader: terrainVertexShader, fragmentShader: terrainFragmentShader }
    this.material2d = new ShaderMaterial({ ...materialParams, uniforms: terrainUniforms(textures) }) as TerrainMaterial
    this.material3d = new ShaderMaterial({ ...materialParams, uniforms: { ...terrainUniforms(textures), uDisplace: { value: 1 } } }) as TerrainMaterial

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
    this.waterMaterial2d = new ShaderMaterial({ ...waterParams, uniforms: waterUniforms(this.material2d.uniforms, 0) }) as WaterMaterial
    this.waterMaterial3d = new ShaderMaterial({ ...waterParams, uniforms: waterUniforms(this.material3d.uniforms, 1) }) as WaterMaterial
    this.wallMaterial = new ShaderMaterial({
      vertexShader: waterWallVertexShader,
      fragmentShader: waterWallFragmentShader,
      uniforms: waterUniforms(this.material3d.uniforms, 1),
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    }) as WaterMaterial
    const t3 = this.material3d.uniforms
    this.strataMaterial = new ShaderMaterial({
      vertexShader: strataVertexShader,
      fragmentShader: strataFragmentShader,
      // The color range sets the base and the layer thickness; shared, so it follows the carving
      uniforms: { ...waterUniforms(t3, 1), uMinHeight: t3.uMinHeight, uMaxHeight: t3.uMaxHeight },
      side: DoubleSide,
    })

    this.effects = new EffectPipeline(this.renderer)

    const canvas = this.renderer.domElement
    this.controls2d = new MapControls(this.camera2d, canvas)
    this.controls2d.enableRotate = false
    this.controls2d.screenSpacePanning = true
    this.controls2d.zoomToCursor = true
    this.controls2d.enabled = false
    this.controls2d.addEventListener('change', this.requestRender)
    this.controls2d.addEventListener('start', this.stopCameraAnimation)

    this.controls3d = new MapControls(this.camera3d, canvas)
    this.controls3d.zoomToCursor = true
    this.controls3d.maxPolarAngle = Math.PI / 2 - 0.05
    this.controls3d.addEventListener('change', this.requestRender)
    this.controls3d.addEventListener('start', this.stopCameraAnimation)

    canvas.addEventListener('webglcontextlost', this.onContextLost)
    canvas.addEventListener('webglcontextrestored', this.onContextRestored)

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(container)
    this.resize()
  }

  /** Show a preview DEM. The data is kept by reference (do not transfer it away afterwards). */
  public setDem(grid: SampleGrid, data: Float32Array) {
    const maxSize = this.renderer.capabilities.maxTextureSize
    if (grid.side > maxSize) {
      throw new Error(`The preview (${grid.side} px) exceeds this device's maximum texture size (${maxSize} px). Lower the preview resolution.`)
    }

    if (this.erosionTexture && this.grid?.side !== grid.side) {
      this.erosionTexture.dispose()
      this.erosionTexture = undefined
    }
    this.grid = grid
    this.heightTexture?.dispose()
    const texture = createDataTexture(data, grid.side, FloatType)
    this.heightTexture = texture

    const { min, max } = innerRange(grid, data)
    this.heightRange = { min, max }
    this.demData = data
    this.updateLandMin()
    const sizeKmForWater = (grid.n - 1) * grid.spacing * UNITS_PER_METER
    for (const m of [this.waterMaterial2d, this.waterMaterial3d]) m.uniforms.uSize.value = sizeKmForWater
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
    this.wallGeometry?.dispose()
    this.wallGeometry = createWallGeometry(grid, segments)
    this.wallMaterial.uniforms.uSize.value = sizeKm
    this.strataMaterial.uniforms.uSize!.value = sizeKm
    this.strata3d = new Mesh(this.wallGeometry, this.strataMaterial)
    this.strata3d.rotation.x = -Math.PI / 2
    this.strata3d.frustumCulled = false
    this.scene3d.add(this.strata3d)
    this.addWaterMeshes()

    this.effectsDirty = true
    this.onHeightsChange?.()
    if (sizeChanged) this.resetCamera()
    this.requestRender()
  }

  /** Stage 2 parameters (ADR 0015); null turns the stage off */
  public setEffects(params: EffectParams | null) {
    this.effectParams = params
    this.effectsDirty = true
    this.onHeightsChange?.()
    this.requestRender()
  }

  /** Erosion delta (m per sample, side²) or null; kept by reference */
  public setErosionDelta(side: number, data: Float32Array | null) {
    this.erosionTexture?.dispose()
    this.erosionTexture = data && this.grid && side === this.grid.side ? createDataTexture(data, side, FloatType) : undefined
    this.effectsDirty = true
    this.onHeightsChange?.()
    this.requestRender()
  }

  /**
   * Development: compare the preview shaders with the CPU references (blurSharpen.ts, noise.ts, water/stage.ts,
   * which the Wasm port matches bit for bit). Effects: stages 2–3 from the raw preview DEM. Water: the water stages
   * on the heights the view currently shows (after effects and erosion). null where a stage is off
   */
  public parityCheck(): { effects: ParityDiff | null, water: ParityDiff | null } | null {
    const raw = this.heightTexture
    const g = this.grid
    if (!raw || !g) return null
    const { side, padding, n, spacing } = g
    const heights = raw.image.data as Float32Array
    const mask = this.maskTexture?.image.data as Uint8Array | undefined
    const sdf = this.sdfTexture?.image.data as Float32Array | undefined
    const waterArrays = mask && sdf ? { mask, sdf } : null
    let effects: ParityDiff | null = null
    const p = this.effectParams ?? NO_EFFECTS
    const tex = this.effects.run(raw, g, p, this.effectWater(), null)
    if (tex !== raw) {
      const gpu = this.effects.readback(tex, side)
      let cpu = applyBlurSharpen(heights, side, spacing, p.blur, p.sharpen)
      if (p.noise.enabled && p.noise.amplitude > 0) cpu = applyNoise(cpu, { side, padding, n, spacing }, p.noise, waterArrays)
      effects = diffOf(gpu, cpu, side)
    }
    this.effectsDirty = true
    this.requestRender()
    let water: ParityDiff | null = null
    const st = this.stage
    const data = (t?: DataTexture) => t?.image.data as Float32Array | undefined
    if (st && mask && sdf) {
      const shown = this.material2d.uniforms.uHeight.value as Texture
      const input = shown === raw ? heights : this.effects.readback(shown, side)
      const material = new ShaderMaterial({
        vertexShader: passVertexShader,
        fragmentShader: stageReadbackFragmentShader,
        uniforms: this.material2d.uniforms,
        depthTest: false,
        depthWrite: false,
      })
      try {
        const gpu = this.effects.renderAndRead(material, side)
        const cpu = applyWaterStage(input, {
          mask,
          sdf,
          toOcean: data(this.toOceanTexture)!,
          toFresh: data(this.toFreshTexture)!,
          estuary: data(this.estuaryTexture)!,
          thinDist: data(this.thinDistTexture)!,
          thinHalf: data(this.thinHalfTexture)!,
          lineDist: data(this.lineDistTexture)!,
          correction: data(this.correctionTexture) ?? null,
          bathymetry: data(this.bathymetryTexture) ?? null,
        }, {
          depthOcean: st.depthOcean,
          depthFresh: st.depthFresh,
          widthOcean: st.ocean.waterWidth,
          widthFresh: st.fresh.waterWidth,
          landWidthOcean: st.ocean.landWidth,
          landWidthFresh: st.fresh.landWidth,
          landOffset: st.landOffset,
          useBathymetry: this.useBathymetry,
          thinWater: this.thinWater,
          waterLines: this.waterLines.on,
          lineWidth: this.waterLines.width,
          spacing,
        }, this.profileData)
        water = diffOf(gpu, cpu, side)
      } finally {
        material.dispose()
      }
    }
    return { effects, water }
  }

  /**
   * Lowest and highest final height (m) inside the area, padding excluded: the heights as shown, after the effects,
   * the erosion and the water stages (depths, area correction, land offset). Reads the whole grid back from the GPU,
   * so call it debounced. null before a preview DEM is shown or where float read-back is not supported
   */
  public finalHeightRange(): { min: number, max: number } | null {
    const g = this.grid
    if (!this.heightTexture || !g || !this.effects.supported) return null
    if (this.effectsDirty) this.updateEffects()
    const material = new ShaderMaterial({
      vertexShader: passVertexShader,
      fragmentShader: stageReadbackFragmentShader,
      uniforms: this.material2d.uniforms,
      depthTest: false,
      depthWrite: false,
    })
    try {
      const out = this.effects.renderAndRead(material, g.side)
      let min = Infinity
      let max = -Infinity
      for (let j = g.padding; j < g.padding + g.n; j++) {
        const row = j * g.side
        for (let i = g.padding; i < g.padding + g.n; i++) {
          const v = out[row + i]!
          if (v < min) min = v
          if (v > max) max = v
        }
      }
      return Number.isFinite(min) ? { min, max } : null
    } finally {
      material.dispose()
    }
  }

  /** Heights after stages 2–3 (the erosion input, read back from the GPU) and before them (the reference); null before a preview DEM is shown */
  public readErosionInput(): { input: Float32Array, reference: Float32Array } | null {
    const raw = this.heightTexture
    const g = this.grid
    if (!raw || !g) return null
    const tex = this.effects.run(raw, g, this.effectParams ?? NO_EFFECTS, this.effectWater(), null)
    // The run reused the display targets: draw the displayed result again on the next frame
    this.effectsDirty = true
    this.requestRender()
    const reference = (raw.image.data as Float32Array).slice()
    return { input: tex === raw ? reference.slice() : this.effects.readback(tex, g.side), reference }
  }

  /** Water data for the effect stages (land only, shore fade of the noise); null until the water arrives */
  private effectWater() {
    return this.maskTexture && this.sdfTexture ? { mask: this.maskTexture, sdf: this.sdfTexture } : null
  }

  /** Run stage 2 and point every material at its output */
  private updateEffects() {
    this.effectsDirty = false
    const raw = this.heightTexture
    const g = this.grid
    if (!raw || !g) return
    let out: Texture = raw
    if (this.effectParams || this.erosionTexture) {
      try {
        out = this.effects.run(raw, g, this.effectParams ?? NO_EFFECTS, this.effectWater(), this.erosionTexture ?? null)
        this.onEffectError?.('')
      } catch (error) {
        this.onEffectError?.((error as Error).message)
      }
    }
    for (const m of [this.material2d, this.material3d]) m.uniforms.uHeight.value = out
  }

  /**
   * Water type mask, signed distance field (same grid as the preview DEM; ADR 0005 §20 / §21)
   * and the water polygons for the semi-transparent water surface
   */
  public setWater(side: number, water: { mask: Uint8Array, sdf: Float32Array, toOcean: Float32Array, toFresh: Float32Array, estuary: Float32Array, thinDist: Float32Array, thinHalf: Float32Array, lineDist: Float32Array, mesh: WaterMesh }) {
    const { mask, sdf, toOcean, toFresh, estuary, thinDist, thinHalf, lineDist, mesh } = water
    this.maskData = mask
    this.updateLandMin()
    this.disposeWaterTextures()
    this.maskTexture = createDataTexture(mask, side, UnsignedByteType)
    this.sdfTexture = createDataTexture(sdf, side, FloatType)
    this.toOceanTexture = createDataTexture(toOcean, side, FloatType)
    this.toFreshTexture = createDataTexture(toFresh, side, FloatType)
    this.estuaryTexture = createDataTexture(estuary, side, FloatType)
    this.thinDistTexture = createDataTexture(thinDist, side, FloatType)
    this.thinHalfTexture = createDataTexture(thinHalf, side, FloatType)
    this.lineDistTexture = createDataTexture(lineDist, side, FloatType)

    this.waterGeometry?.dispose()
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
    this.waterGeometry = geometry
    this.addWaterMeshes()
    this.effectsDirty = true // noise is land only
    this.applyWaterUniforms()
  }

  public clearWater() {
    this.maskData = undefined
    this.updateLandMin()
    this.effectsDirty = true
    this.disposeWaterTextures()
    this.waterGeometry?.dispose()
    this.waterGeometry = undefined
    this.addWaterMeshes()
    this.applyWaterUniforms()
  }

  private disposeWaterTextures() {
    for (const t of [this.maskTexture, this.sdfTexture, this.toOceanTexture, this.toFreshTexture, this.estuaryTexture, this.thinDistTexture, this.thinHalfTexture, this.lineDistTexture]) t?.dispose()
    this.lineDistTexture = undefined
    this.estuaryTexture = undefined
    this.thinDistTexture = undefined
    this.thinHalfTexture = undefined
    this.maskTexture = undefined
    this.sdfTexture = undefined
    this.toOceanTexture = undefined
    this.toFreshTexture = undefined
  }

  /** Seabed on the sample grid (ADR 0006); null removes it */
  public setBathymetry(side: number, data: Float32Array | null) {
    this.bathymetryTexture?.dispose()
    this.bathymetryTexture = data ? createDataTexture(data, side, FloatType) : undefined
    let min = 0
    if (data) for (let i = 0; i < data.length; i++) if (data[i]! < min) min = data[i]!
    this.bathymetryMin = min
    this.applyWaterUniforms()
  }

  /**
   * Area depth correction on the sample grid (ADR 0007); null removes it. Kept by reference. Called on every frame
   * while a depth point is dragged: a texture of the same size takes the new data (uploaded into its storage) instead
   * of a new texture being allocated on the GPU
   */
  public setDepthCorrection(side: number, data: Float32Array | null) {
    const t = this.correctionTexture
    if (data && t && t.image.width === side) {
      t.image.data = data
      t.needsUpdate = true
    } else {
      t?.dispose()
      this.correctionTexture = data ? createDataTexture(data, side, FloatType) : undefined
    }
    let max = 0
    if (data) for (let i = 0; i < data.length; i++) if (data[i]! > max) max = data[i]!
    this.correctionMax = max
    this.applyWaterUniforms()
  }

  /**
   * 2D view only: normalized map coordinates (x right, y down, 0..1; ADR 0007 §3) <-> CSS pixels in the container.
   * The 2D plane spans the inner samples, sample padding + k at plane offset (k / (n − 1) − 0.5) × size.
   */
  public normalizedToScreen(x: number, y: number): { x: number, y: number } | undefined {
    const g = this.grid
    // Not while 3D is shown or turning into 2D: the overlay appears once 2D shows
    if (!g || this.mode !== '2d') return undefined
    const toPlane = (u: number) => ((normalizedToSample(g, u) - g.padding) / (g.n - 1) - 0.5) * this.sizeKm
    const p = new Vector3(toPlane(x), -toPlane(y), 0).project(this.camera2d)
    return { x: (p.x + 1) / 2 * this.container.clientWidth, y: (1 - p.y) / 2 * this.container.clientHeight }
  }

  public screenToNormalized(px: number, py: number): { x: number, y: number } | undefined {
    const g = this.grid
    if (!g || this.mode !== '2d') return undefined
    const p = new Vector3(px / this.container.clientWidth * 2 - 1, 1 - py / this.container.clientHeight * 2, 0).unproject(this.camera2d)
    const fromPlane = (v: number) => sampleToNormalized(g, g.padding + (v / this.sizeKm + 0.5) * (g.n - 1))
    return { x: fromPlane(p.x), y: fromPlane(-p.y) }
  }

  /** Shade the water surface by the correction: darker blue for deeper (the correction editing screen) */
  /** Water color (#rrggbb) and opacity (0..1), the same for ocean and fresh water */
  public setWaterColor(color: string, opacity: number) {
    for (const m of [this.waterMaterial2d, this.waterMaterial3d, this.wallMaterial]) {
      ;(m.uniforms.uWaterColor.value as Vector3).set(...hexToUnit(color))
      m.uniforms.uOpacity.value = opacity
    }
    this.requestRender()
  }

  public setCorrectionShade(on: boolean) {
    this.correctionShade = on
    this.applyWaterUniforms()
  }

  /** Contour lines of the correction (check display) */
  public setShowCorrection(show: boolean) {
    for (const m of [this.material2d, this.material3d]) m.uniforms.uShowCorrection.value = show
    this.requestRender()
  }

  /** Channels through water narrower than the grid (ADR 0005 §25) */
  public setThinWater(on: boolean) {
    this.thinWater = on
    this.applyWaterUniforms()
  }

  /** Channels along waterway lines (ADR 0005 §26); width in m */
  public setWaterLines(on: boolean, width: number) {
    this.waterLines = { on, width }
    this.applyWaterUniforms()
  }

  public setUseBathymetry(use: boolean) {
    this.useBathymetry = use
    this.applyWaterUniforms()
  }

  /** Water stages for the test; null turns them off */
  public setWaterStage(params: WaterStageParams | null) {
    this.stage = params
    if (params) {
      this.profileData.set(profileTable(params.ocean, params.fresh))
      this.profileTexture.needsUpdate = true
    }
    this.applyWaterUniforms()
  }

  /**
   * Lowest preview DEM height outside the water (mask bits 1 and 2) inside the area, so that land below sea level (polders,
   * the Dead Sea) still takes the land colors. All heights before the water arrives; 0 m when there is no land
   */
  private updateLandMin() {
    const g = this.grid
    const data = this.demData
    if (!g || !data) return
    const mask = this.maskData && this.maskData.length === data.length ? this.maskData : undefined
    let min = Infinity
    for (let y = g.padding; y < g.padding + g.n; y++) {
      const row = y * g.side
      for (let x = g.padding; x < g.padding + g.n; x++) {
        if (mask && (mask[row + x]! & 3) !== 0) continue
        const v = data[row + x]!
        if (v < min) min = v
      }
    }
    this.landMin = Number.isFinite(min) ? min : 0
    for (const m of [this.material2d, this.material3d]) m.uniforms.uLandMin.value = this.landMin
  }

  private addWaterMeshes() {
    if (this.water2d) this.scene2d.remove(this.water2d)
    if (this.water3d) this.scene3d.remove(this.water3d)
    if (this.wall3d) this.scene3d.remove(this.wall3d)
    this.water2d = undefined
    this.water3d = undefined
    this.wall3d = undefined
    if (!this.waterGeometry) return
    if (this.wallGeometry) {
      this.wall3d = new Mesh(this.wallGeometry, this.wallMaterial)
      this.wall3d.rotation.x = -Math.PI / 2
      this.wall3d.frustumCulled = false
      this.wall3d.renderOrder = 1
      this.wall3d.visible = this.showWater
      this.scene3d.add(this.wall3d)
    }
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
    this.onHeightsChange?.()
    const has = !!this.maskTexture
    for (const m of [this.material2d, this.material3d]) {
      const u = m.uniforms
      u.uWaterMask.value = this.maskTexture ?? this.emptyMask
      u.uSdf.value = this.sdfTexture ?? this.emptySdf
      u.uShowWater.value = has && this.showWater
      u.uShowDistance.value = has && this.showDistance
      u.uToOcean.value = this.toOceanTexture ?? this.emptySdf
      u.uToFresh.value = this.toFreshTexture ?? this.emptySdf
      u.uEstuary.value = this.estuaryTexture ?? this.emptySdf
      u.uThinDist.value = this.thinDistTexture ?? this.emptySdf
      u.uThinHalf.value = this.thinHalfTexture ?? this.emptySdf
      u.uThinWater.value = this.thinWater && !!this.thinDistTexture
      u.uLineDist.value = this.lineDistTexture ?? this.emptySdf
      u.uWaterLines.value = this.waterLines.on && !!this.lineDistTexture
      u.uLineWidth.value = this.waterLines.width
      const st = this.stage
      u.uWaterStage.value = has && !!st
      const bathy = !!this.bathymetryTexture && this.useBathymetry
      u.uBathymetry.value = this.bathymetryTexture ?? this.emptySdf
      u.uUseBathymetry.value = bathy
      u.uCorrection.value = this.correctionTexture ?? this.emptySdf
      u.uUseCorrection.value = !!this.correctionTexture
      if (st) {
        u.uDepthOcean.value = st.depthOcean
        u.uDepthFresh.value = st.depthFresh
        u.uWidthOcean.value = st.ocean.waterWidth
        u.uWidthFresh.value = st.fresh.waterWidth
        u.uLandWidthOcean.value = st.ocean.landWidth
        u.uLandWidthFresh.value = st.fresh.landWidth
        u.uLandOffset.value = st.landOffset
      }
      // Extend the color range down to the carved bottom
      const carve = has && st ? Math.max(bathy ? -this.bathymetryMin : st.depthOcean, st.depthFresh) + this.correctionMax : 0
      u.uMinHeight.value = this.heightRange.min - carve
      u.uMaxHeight.value = this.heightRange.max + (has && st ? Math.max(st.landOffset, 0) : 0)
      // A negative land offset lowers the land next to the water
      u.uLandMin.value = this.landMin + (has && st ? Math.min(st.landOffset, 0) : 0)
    }
    for (const m of [this.waterMaterial2d, this.waterMaterial3d]) m.uniforms.uCorrectionShade.value = this.correctionShade && !!this.correctionTexture
    if (this.water2d) this.water2d.visible = this.showWater
    if (this.water3d) this.water3d.visible = this.showWater
    if (this.wall3d) this.wall3d.visible = this.showWater
    this.requestRender()
  }

  /**
   * Switch between 2D and 3D, eased (SWITCH_MS); the view keeps its center, scale and bearing (user decisions
   * 2026-12-09). Without a preview DEM, or to the mode already shown, at once
   */
  public setMode(mode: ViewMode) {
    this.stopCameraAnimation() // ends a switch under way
    if (mode !== this.mode && this.heightTexture) {
      if (mode === '3d') this.switchTo3d()
      else this.switchTo2d()
      return
    }
    this.mode = mode
    this.controls2d.enabled = mode === '2d'
    this.controls3d.enabled = mode === '3d'
    this.requestRender()
  }

  /** Relief of the 3D terrain, water surface and edge sides: 1 normal, 0 flat */
  private setDisplace(value: number) {
    for (const m of [this.material3d, this.waterMaterial3d, this.wallMaterial, this.strataMaterial]) m.uniforms.uDisplace!.value = value
  }

  /**
   * 2D -> 3D: the 3D camera starts straight down over the 2D center, at the distance that shows the 2D visible height
   * and at the 2D bearing, with the relief flat; it turns to its last tilt while the relief rises
   */
  private switchTo3d() {
    const c2 = this.camera2d
    const c3 = this.camera3d
    const controls = this.controls3d
    const height = (c2.top - c2.bottom) / c2.zoom
    const target = new Vector3(c2.position.x, 0, -c2.position.y) // plane y (north) -> world -z
    const last = new Spherical().setFromVector3(c3.position.clone().sub(controls.target))
    const radius = Math.min(Math.max(height / (2 * Math.tan(c3.fov * Math.PI / 360)), controls.minDistance), controls.maxDistance)
    const theta = -this.bearing2d()
    // The last tilt, unless the camera was left straight down
    const tilt = last.phi > 0.05 ? last.phi : 50 * Math.PI / 180
    controls.target.copy(target)
    const orbit = new Spherical()
    const step = (t: number) => {
      orbit.set(radius, TOP_PHI + (tilt - TOP_PHI) * t, theta)
      c3.position.setFromSpherical(orbit).add(target)
      controls.update()
      this.setDisplace(t)
    }
    this.mode = '3d'
    this.controls2d.enabled = false
    this.controls3d.enabled = false
    step(0)
    this.startSwitch(step, () => {
      this.controls3d.enabled = true
    })
  }

  /**
   * 3D -> 2D: the 3D camera turns straight down (keeping its target, distance and bearing) while the relief flattens;
   * then 2D shows the same view, and the 3D camera gets its tilt back for the next switch
   */
  private switchTo2d() {
    const c2 = this.camera2d
    const c3 = this.camera3d
    const controls = this.controls3d
    const target = controls.target.clone()
    const from = new Spherical().setFromVector3(c3.position.clone().sub(target))
    const orbit = new Spherical()
    const step = (t: number) => {
      orbit.set(from.radius, from.phi + (TOP_PHI - from.phi) * t, from.theta)
      c3.position.setFromSpherical(orbit).add(target)
      controls.update()
      this.setDisplace(1 - t)
    }
    this.controls3d.enabled = false
    this.startSwitch(step, () => {
      c2.position.set(target.x, -target.z, 10)
      this.controls2d.target.set(target.x, -target.z, 0)
      this.setBearing2d(-from.theta)
      c2.zoom = (c2.top - c2.bottom) / (2 * from.radius * Math.tan(c3.fov * Math.PI / 360))
      c2.updateProjectionMatrix()
      this.controls2d.update()
      c3.position.setFromSpherical(from).add(target)
      controls.update()
      this.setDisplace(1)
      this.mode = '2d'
      this.controls2d.enabled = true
    })
  }

  /** Runs a switch: step(t) eased over SWITCH_MS, then end(); stopCameraAnimation() jumps to the end */
  private startSwitch(step: (t: number) => void, end: () => void) {
    const finish = () => {
      this.finishSwitch = undefined
      step(1)
      end()
      this.requestRender()
    }
    this.finishSwitch = finish
    this.animateCamera(step, SWITCH_MS, false, finish)
  }

  public setExaggeration(value: number) {
    for (const m of [this.material2d, this.material3d]) m.uniforms.uExaggeration.value = value
    this.requestRender()
  }

  /**
   * Color ramp. landRange: the stops span the lowest land height to the highest height, and anything lower (the
   * carved seabed and lake beds) is rock (the land colors); otherwise they span the lowest to the highest height
   * (grayscale)
   */
  public setColorStops(stops: ColorStops, landRange = false) {
    const old = this.rampTexture
    this.rampTexture = createRampTexture(stops)
    for (const m of [this.material2d, this.material3d]) {
      m.uniforms.uRamp.value = this.rampTexture
      m.uniforms.uLandRamp.value = landRange
    }
    old.dispose()
    this.requestRender()
  }

  /** Fit the whole range: 2D top-down, 3D from the south at 50 deg tilt */
  /**
   * Back to the default camera. animate: the camera of the current mode eases there (the reset button, user decision
   * 2026-12-07); the other mode's camera jumps. Any drag or wheel during the move stops it where it is
   */
  public resetCamera(animate = false) {
    this.stopCameraAnimation()
    const s = this.sizeKm
    this.camera3d.near = s / 1000
    this.camera3d.far = s * 20
    this.controls3d.minDistance = s / 200
    this.controls3d.maxDistance = s * 5
    const tilt = 50 * Math.PI / 180
    const dist = s * 1.3
    const home3d = new Vector3(0, dist * Math.cos(tilt), dist * Math.sin(tilt))
    if (!animate) {
      this.camera2d.position.set(0, 0, 10)
      this.camera2d.up.set(0, 1, 0)
      this.camera2d.zoom = 1
      this.controls2d.target.set(0, 0, 0)
      this.camera3d.position.copy(home3d)
      this.controls3d.target.set(0, 0, 0)
      this.resize()
      this.controls2d.update()
      this.controls3d.update()
      return
    }
    if (this.mode === '2d') {
      this.camera3d.position.copy(home3d)
      this.controls3d.target.set(0, 0, 0)
      this.controls3d.update()
      const from = { x: this.camera2d.position.x, y: this.camera2d.position.y, zoom: this.camera2d.zoom, bearing: this.bearing2d() }
      // Back to north-up the shorter way round
      const dBearing = -wrapAngle(from.bearing)
      this.animateCamera((t) => {
        const x = from.x * (1 - t)
        const y = from.y * (1 - t)
        this.camera2d.position.set(x, y, 10)
        this.controls2d.target.set(x, y, 0)
        this.setBearing2d(from.bearing + dBearing * t)
        // Zoom eased in log space, so zooming out from far in does not rush at the start
        this.camera2d.zoom = Math.exp(Math.log(from.zoom) * (1 - t))
        this.camera2d.updateProjectionMatrix()
        this.controls2d.update()
      })
    } else {
      this.camera2d.position.set(0, 0, 10)
      this.camera2d.up.set(0, 1, 0)
      this.camera2d.zoom = 1
      this.controls2d.target.set(0, 0, 0)
      this.camera2d.updateProjectionMatrix()
      this.controls2d.update()
      // Orbit around the moving target: the target slides home, the camera's angles and distance ease to the default
      const fromTarget = this.controls3d.target.clone()
      const fromOrbit = new Spherical().setFromVector3(this.camera3d.position.clone().sub(fromTarget))
      const toOrbit = new Spherical().setFromVector3(home3d)
      // The shorter way round
      const dTheta = wrapAngle(toOrbit.theta - fromOrbit.theta)
      const orbit = new Spherical()
      this.animateCamera((t) => {
        this.controls3d.target.copy(fromTarget).multiplyScalar(1 - t)
        orbit.set(
          Math.exp(Math.log(fromOrbit.radius) * (1 - t) + Math.log(toOrbit.radius) * t),
          fromOrbit.phi + (toOrbit.phi - fromOrbit.phi) * t,
          fromOrbit.theta + dTheta * t,
        )
        this.camera3d.position.setFromSpherical(orbit).add(this.controls3d.target)
        this.controls3d.update()
      })
    }
  }

  /**
   * Eased camera move: step(t) with t eased 0..1 over ms. The reset eases in and out; the keyboard moves ease out
   * (they start at once, like the map)
   */
  private animateCamera(step: (t: number) => void, ms = CAMERA_EASE_MS, easeOut = false, done?: () => void) {
    const start = performance.now()
    const tick = (now: number) => {
      // The frame time can be a little before start: never step backwards
      const u = Math.min(Math.max((now - start) / ms, 0), 1)
      // Cubic ease-out, or ease in-out
      step(easeOut ? 1 - (1 - u) ** 3 : u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2)
      this.requestRender()
      if (u < 1) {
        this.cameraFrame = requestAnimationFrame(tick)
      } else {
        this.cameraFrame = 0
        this.keyGoal2d = undefined
        this.keyGoal3d = undefined
        done?.()
      }
    }
    this.cameraFrame = requestAnimationFrame(tick)
  }

  private stopCameraAnimation = () => {
    if (this.cameraFrame) cancelAnimationFrame(this.cameraFrame)
    this.cameraFrame = 0
    this.keyGoal2d = undefined
    this.keyGoal3d = undefined
    this.finishSwitch?.()
  }

  // Focused by a click: no focus ring (it shows when the view is reached with Tab)
  private onPointerDown = () => {
    this.renderer.domElement.focus({ preventScroll: true, focusVisible: false })
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !this.heightTexture) return
    // Not while switching between 2D and 3D (the keys would act on the mode being left)
    if (this.finishSwitch) {
      if (e.key.startsWith('Arrow') || '+=-_'.includes(e.key)) e.preventDefault()
      return
    }
    // + (also = and the keypad +, with or without Shift) zooms in, - (also _) zooms out
    const zoom = e.key === '+' || e.key === '=' ? 1 : e.key === '-' || e.key === '_' ? -1 : 0
    const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    const dy = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0
    if (zoom) {
      e.preventDefault()
      if (this.mode === '2d') this.keyMove2d(0, 0, false, zoom)
      else this.keyMove3d(0, 0, false, zoom)
      return
    }
    if (!dx && !dy) return
    // 2D cannot tilt (it is seen from straight above)
    if (this.mode === '2d' && e.shiftKey && !dx) return
    e.preventDefault()
    if (this.mode === '2d') this.keyMove2d(dx, dy, e.shiftKey, 0)
    else this.keyMove3d(dx, dy, e.shiftKey, 0)
  }

  /** 2D rotation: the bearing (rad, clockwise from north) at the top of the screen */
  private bearing2d() {
    return Math.atan2(this.camera2d.up.x, this.camera2d.up.y)
  }

  private setBearing2d(bearing: number) {
    this.camera2d.up.set(Math.sin(bearing), Math.cos(bearing), 0)
  }

  /**
   * 2D: pan in the screen's directions (Up = towards the top of the screen), or with Shift rotate (Left / Right, the
   * bearing goes down / up as in 3D); zoom about the center
   */
  private keyMove2d(dx: number, dy: number, shift: boolean, zoom: number) {
    const c = this.camera2d
    const from = { x: c.position.x, y: c.position.y, zoom: c.zoom, bearing: this.bearing2d() }
    const base = this.keyGoal2d ?? from
    const goal = { ...base, zoom: base.zoom * KEY_ZOOM_FACTOR ** zoom }
    if (shift) {
      goal.bearing += dx * KEY_ROTATE_DEG * Math.PI / 180
    } else {
      const px = KEY_PAN_PX * (c.top - c.bottom) / base.zoom / Math.max(this.container.clientHeight, 1)
      const sin = Math.sin(base.bearing)
      const cos = Math.cos(base.bearing)
      // Screen up = (sin, cos), screen right = (cos, −sin) in the plane (x east, y north)
      goal.x += (dx * cos + dy * sin) * px
      goal.y += (dy * cos - dx * sin) * px
    }
    const dBearing = wrapAngle(goal.bearing - from.bearing)
    this.stopCameraAnimation()
    this.keyGoal2d = goal
    this.animateCamera((t) => {
      const x = from.x + (goal.x - from.x) * t
      const y = from.y + (goal.y - from.y) * t
      c.position.set(x, y, 10)
      this.controls2d.target.set(x, y, 0)
      this.setBearing2d(from.bearing + dBearing * t)
      // Zoom eased in log space, like the reset
      c.zoom = Math.exp(Math.log(from.zoom) + (Math.log(goal.zoom) - Math.log(from.zoom)) * t)
      c.updateProjectionMatrix()
      this.controls2d.update()
    }, KEY_EASE_MS, true)
  }

  /**
   * 3D: pan along the ground in the camera's heading (Up = forward), or with Shift rotate (Left / Right, the bearing
   * goes down / up as on the map) and tilt (Up = towards the horizon); zoom towards the target within the distance
   * limits
   */
  private keyMove3d(dx: number, dy: number, shift: boolean, zoom: number) {
    const c = this.camera3d
    const controls = this.controls3d
    const fromTarget = controls.target.clone()
    const fromOrbit = new Spherical().setFromVector3(c.position.clone().sub(fromTarget))
    const base = this.keyGoal3d ?? { target: fromTarget, orbit: fromOrbit }
    const goal = { target: base.target.clone(), orbit: base.orbit.clone() }
    if (zoom) {
      goal.orbit.radius = Math.min(Math.max(goal.orbit.radius / KEY_ZOOM_FACTOR ** zoom, controls.minDistance), controls.maxDistance)
    } else if (shift) {
      // theta = −bearing: the camera sits south of the target at bearing 0
      goal.orbit.theta -= dx * KEY_ROTATE_DEG * Math.PI / 180
      goal.orbit.phi = Math.min(Math.max(goal.orbit.phi + dy * KEY_TILT_DEG * Math.PI / 180, controls.minPolarAngle + 1e-3), controls.maxPolarAngle)
    } else {
      const perPx = 2 * goal.orbit.radius * Math.tan(c.fov * Math.PI / 360) / Math.max(this.container.clientHeight, 1)
      const th = goal.orbit.theta
      const forward = new Vector3(-Math.sin(th), 0, -Math.cos(th))
      const right = new Vector3(Math.cos(th), 0, -Math.sin(th))
      goal.target.addScaledVector(forward, dy * KEY_PAN_PX * perPx).addScaledVector(right, dx * KEY_PAN_PX * perPx)
    }
    // The shorter way round from where the camera is now
    const dTheta = wrapAngle(goal.orbit.theta - fromOrbit.theta)
    this.stopCameraAnimation()
    this.keyGoal3d = goal
    const orbit = new Spherical()
    this.animateCamera((t) => {
      controls.target.lerpVectors(fromTarget, goal.target, t)
      orbit.set(
        Math.exp(Math.log(fromOrbit.radius) + (Math.log(goal.orbit.radius) - Math.log(fromOrbit.radius)) * t),
        fromOrbit.phi + (goal.orbit.phi - fromOrbit.phi) * t,
        fromOrbit.theta + dTheta * t,
      )
      c.position.setFromSpherical(orbit).add(controls.target)
      controls.update()
    }, KEY_EASE_MS, true)
  }

  public dispose() {
    cancelAnimationFrame(this.frame)
    this.stopCameraAnimation()
    this.renderer.domElement.removeEventListener('keydown', this.onKeyDown)
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown)
    this.resizeObserver.disconnect()
    this.controls2d.dispose()
    this.controls3d.dispose()
    this.mesh2d?.geometry.dispose()
    this.mesh3d?.geometry.dispose()
    this.material2d.dispose()
    this.material3d.dispose()
    this.waterMaterial2d.dispose()
    this.waterMaterial3d.dispose()
    this.wallMaterial.dispose()
    this.strataMaterial.dispose()
    this.wallGeometry?.dispose()
    this.waterGeometry?.dispose()
    this.heightTexture?.dispose()
    this.disposeWaterTextures()
    this.bathymetryTexture?.dispose()
    this.correctionTexture?.dispose()
    this.erosionTexture?.dispose()
    this.effects.dispose()
    this.profileTexture.dispose()
    this.emptyMask.dispose()
    this.emptySdf.dispose()
    this.rampTexture.dispose()
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost)
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored)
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
      if (this.effectsDirty) this.updateEffects()
      if (this.mode === '2d') this.renderer.render(this.scene2d, this.camera2d)
      else this.renderer.render(this.scene3d, this.camera3d)
      this.onRender?.()
    })
  }

  private onContextRestored = () => {
    // Render targets lose their content
    this.effectsDirty = true
    this.requestRender()
  }

  private onContextLost = (e: Event) => {
    e.preventDefault() // allow restoring; Three.js re-uploads the textures from the CPU data
  }
}

/**
 * Sides of the water and of the ground along the 4 edges of the area: a strip per edge with the terrain mesh's vertices along it (so the
 * bottom of the strip follows the terrain's edge exactly), each as a pair (x, y = grid coordinates, z = 0 bottom /
 * 1 top). The vertex shader raises the top to the water surface where the edge is in water
 */
const createWallGeometry = (grid: SampleGrid, segments: number) => {
  const a = grid.padding
  const b = grid.padding + grid.n - 1
  const edges: [number, number, number, number][] = [[a, a, b, a], [b, a, b, b], [b, b, a, b], [a, b, a, a]]
  const positions: number[] = []
  const faces: number[] = []
  const indices: number[] = []
  for (const [f, [x0, y0, x1, y1]] of edges.entries()) {
    const base = positions.length / 3
    for (let k = 0; k <= segments; k++) {
      const t = k / segments
      const x = x0 + (x1 - x0) * t
      const y = y0 + (y1 - y0) * t
      positions.push(x, y, 0, x, y, 1)
      faces.push(f, f)
      if (k < segments) {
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

/** Angle (rad) into −π..π, for turning the shorter way round */
const wrapAngle = (a: number) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI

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

/** Profile table: PROFILE_LUT_SIZE x 4 R32F, read with texelFetch */
const createProfileTexture = (data: Float32Array) => {
  const texture = new DataTexture(data, PROFILE_LUT_SIZE, 4, RedFormat, FloatType)
  texture.internalFormat = 'R32F'
  texture.minFilter = NearestFilter
  texture.magFilter = NearestFilter
  texture.generateMipmaps = false
  texture.flipY = false
  texture.needsUpdate = true
  return texture
}

/** Min / max of the inner n x n (padding excluded) */
const innerRange = (grid: SampleGrid, data: Float32Array) => {
  let min = Infinity
  let max = -Infinity
  for (let y = grid.padding; y < grid.padding + grid.n; y++) {
    const row = y * grid.side
    for (let x = grid.padding; x < grid.padding + grid.n; x++) {
      const v = data[row + x]!
      if (v < min) min = v
      if (v > max) max = v
    }
  }
  return { min, max }
}

/** 256 x 1 color ramp (RGBA8, linear filtering is fine for 8-bit textures); at least 2 stops (MIN_STOPS) */
const createRampTexture = (stops: ColorStops) => {
  const width = 256
  const pixels = new Uint8Array(width * 4)
  const parsed = [...stops].sort((a, b) => a[0] - b[0]).map(([p, hex]) => ({ p, rgb: hexToRgb(hex) }))
  for (let i = 0; i < width; i++) {
    const t = i / (width - 1)
    let k = 0
    while (k < parsed.length - 2 && t > parsed[k + 1]!.p) k++
    const a = parsed[k]!
    const b = parsed[Math.min(k + 1, parsed.length - 1)]!
    const f = b.p > a.p ? Math.min(Math.max((t - a.p) / (b.p - a.p), 0), 1) : 0
    for (let c = 0; c < 3; c++) pixels[i * 4 + c] = Math.round(a.rgb[c]! + (b.rgb[c]! - a.rgb[c]!) * f)
    pixels[i * 4 + 3] = 255
  }
  const texture = new DataTexture(pixels, width, 1, RGBAFormat, UnsignedByteType)
  texture.minFilter = LinearFilter
  texture.magFilter = LinearFilter
  texture.colorSpace = NoColorSpace
  texture.needsUpdate = true
  return texture
}

const hexToRgb = (hex: string): [number, number, number] => {
  const v = Number.parseInt(hex.slice(1), 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}
const hexToUnit = (hex: string) => hexToRgb(hex).map(c => c / 255) as [number, number, number]
