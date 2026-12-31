/**
 * Terrain preview with Three.js (ADR 0008, ADR 0015 §3 / §6): the renderer and the scenes, the preview DEM as the
 * height texture, stages 2–4 on the GPU (effectPasses.ts, then the erosion delta) feeding the shaders, and the color
 * ramp. The cameras and their controls are in cameraRig.ts, the water state in waterLayer.ts.
 * - 3D: mesh displaced in the vertex shader from the R32F height texture, coarser where that does not show (terrainMesh.ts)
 * - 2D: one quad in the output orientation
 * Load lazily (dynamic import) so that Three.js stays out of the initial bundle.
 * The CPU-side preview DEM stays the source of truth; the GPU textures are rebuilt after a context loss.
 */
import { FloatType, Matrix4, Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, Vector2, Vector3, WebGLRenderer, type BufferGeometry, type DataTexture, type Texture, type WebGLRenderTarget } from 'three'
import { normalizedToSample, sampleToNormalized } from '~/core/water/depthCorrection'
import { EFFECT_DEFAULTS } from '~/core/effects/params'
import { EffectPipeline, vertexShader as passVertexShader } from './effectPasses'
import { COLOR_PRESETS } from './colors'
import { lightFragmentShader, NO_WATER, skyFragmentShader, skyVertexShader, stagedHeightsFragmentShader, treeDensityFragmentShader, waterLevelFragmentShader } from './shaders'
import { createDataTexture, createEmptyGroundTexture, createFloatTarget, createFullLightTexture, createLandCoverTexture, createLightTarget, createNoLandCoverTexture, createRampTexture, createTreeTarget, hexToUnit, loadGroundTexture } from './textures'
import { MotionRatio } from './motionRatio'
import { createMaterials, disposeMaterials, FITS_ALL_M, UNITS_PER_METER, type SceneMaterials } from './materials'
import { createSeaGeometry, createWallGeometry } from './geometry'
import { meshSegments, TerrainMesh } from './terrainMesh'
import { NearTrees } from './nearTrees'
import { FOREST_UNIFORMS, type ForestTuning, type ForestTuningKey } from './forestTuning'
import { CameraRig } from './cameraRig'
import type { PickButton, Point } from './mouseGestures'
import { WaterLayer } from './waterLayer'
import { seaWarmth } from './seaColor'
import { aridityWeight, treeLineAt, treeLineRise } from './treeLine'
import { ContourLabels } from './contourLabels'
import { PlayAreaLine } from './playAreaLine'
import { groundSampler, landShares } from './landShares'
import { innerRange } from '~/core/grid/range'
import { gridToWorld, WORLD_TILE_SIZE } from '~/core/grid/sampleGrid'
import { WATER_FRESH, WATER_OCEAN } from '~/core/water/rasterize'
import { sameSize } from '~/utils/areaShape'
import { labelCandidates, meshHeights } from '~/core/contours/labels'
import type { EffectParams } from '~/types/effects'
import type { RasterSize, SampleGrid } from '~/types/grid'
import type { AreaPlace, CameraState, ColorStops, FinalHeights, GroundImages, PointReading, ViewMode, ViewState, WaterFieldsInput } from '~/types/preview'
import type { WaterStageParams } from '~/types/water'

/** Height between the four samples around a position, as the shaders read it */
const heightBetween = ({ width, height }: RasterSize, data: Float32Array, x: number, y: number) => {
  const i = Math.min(Math.floor(x), width - 2)
  const j = Math.min(Math.floor(y), height - 2)
  const u = x - i
  const v = y - j
  const k = j * width + i
  return (data[k]! * (1 - u) + data[k + 1]! * u) * (1 - v) + (data[k + width]! * (1 - u) + data[k + width + 1]! * u) * v
}

/** All effect stages off */
const NO_EFFECTS: EffectParams = EFFECT_DEFAULTS

/**
 * Light of the realistic colors (sun and sky, lightFragmentShader): at most this many points on the longer side, so
 * that drawing it stays short on large previews (the shadows are soft anyway)
 */
const LIGHT_MAX_SIDE = 2048
/** While the heights keep changing (a slider dragged), the light is drawn again only once they have rested this long (ms) */
const LIGHT_SETTLE_MS = 150

/**
 * The land cover in one texture (the terrain shader has no sampler to spare): the four values of each sample on top,
 * the wetland, mangroves, tree cover and the known share below, at the same position one grid height further down
 */
const stackLandCover = (data: Uint8Array, wet: Uint8Array | null, { width, height }: RasterSize) => {
  const out = new Uint8Array(width * height * 8)
  out.set(data)
  if (wet) out.set(wet, width * height * 4)
  return out
}

/** Height (m) over the plane of the camera that draws the cards in 2D, so that it looks straight down at all of them */
const TOP_CAMERA_M = 1e6

export class TerrainView {
  private renderer: WebGLRenderer
  private container: HTMLElement
  private rig: CameraRig
  private water = new WaterLayer()
  private materials: SceneMaterials
  private scene2d = new Scene()
  /** Camera of the cards in 2D (draw2d) */
  private topCamera = new OrthographicCamera()
  private screenUp = new Vector3()
  private scene3d = new Scene()
  private mesh2d?: Mesh
  private mesh3d?: TerrainMesh
  private heightTexture?: DataTexture
  /** Stages 2–3 (Blur / Sharpen, Noise) on the GPU; their output feeds the later stages */
  private effects: EffectPipeline
  private effectParams: EffectParams | null = null
  private effectsDirty = false
  /** Stage 4: erosion as a change of height on top of the stage input (ADR 0015 §3) */
  private erosionTexture?: DataTexture
  /** Called when stage 2 cannot run (message), or with '' when it runs again */
  public onEffectError?: (message: string) => void
  private rampTexture: DataTexture
  /** Images of the ground of the realistic colors: no rock pattern until it is loaded */
  private groundTexture: Texture = createEmptyGroundTexture()
  private groundRequested?: GroundImages
  /** The ground of the realistic colors loaded once (or failed); until then they are not shown (realisticPending) */
  private groundLoaded = false
  private realisticPending = false
  /** Tree density, conifers and the large noises of the ground at each sample (realistic colors); drawn again when the heights or the water change */
  private treeDensity?: WebGLRenderTarget
  private treeMaterial?: ShaderMaterial
  private treesDirty = true
  /** Sun and sky of the realistic colors; drawn again when the heights, the water or the exaggeration change */
  private light?: WebGLRenderTarget
  private lightMaterial?: ShaderMaterial
  private fullLight = createFullLightTexture()
  private noLandCover = createNoLandCoverTexture()
  private landCoverTexture?: DataTexture
  /** Rise (m) of the tree line in a dry land, from the land cover (treeLine.ts) */
  private treeLineRise = 0
  private lightDirty = true
  /** The light texture belongs to the current grid (else it is drawn at once, without waiting for the heights to rest) */
  private lightValid = false
  private lightChangedAt = 0
  private lightTimer = 0
  /** 3D only: the sky behind the terrain, with the realistic colors while the sky is on */
  private sky = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
    vertexShader: skyVertexShader,
    fragmentShader: skyFragmentShader,
    uniforms: { uProjectionInverse: { value: new Matrix4() }, uCameraWorld: { value: new Matrix4() } },
    depthTest: false,
    depthWrite: false,
  }))

  /**
   * Heights after the water stages at each sample, read by every shader of the scene; drawn again when the heights or the
   * water change. Without float render targets the shaders work them out at every read instead
   */
  private staged?: WebGLRenderTarget
  private stagedMaterial?: ShaderMaterial
  private stagedDirty = true
  private disposed = false
  private grid?: SampleGrid
  /** Called after each render (camera or content changed); used by overlays */
  public onRender?: () => void
  /** Frames drawn so far (the FPS meter, ?fps=true) */
  public drawCount = 0
  /** Called when the shown heights may have changed (a new preview DEM, a stage parameter, the erosion, the water layers) */
  public onHeightsChange?: () => void
  /** A click, right-click or tap on the view (CSS pixels in the container) */
  public onPick?: (p: Point, button: PickButton) => void
  /** The last pick was part of a gesture that zooms (double-click, tap and drag) */
  public onUnpick?: () => void
  private heightRange = { min: 0, max: 1 }
  /**
   * Lowest / highest final height inside the area as last read back (readFinalHeights): the color range once known,
   * so the colors follow the heights as shown (depths after the area correction, effects, land offset). Until the first
   * read-back of a preview DEM, or without float read-back, the colors use an estimate from the DEM and the stage settings
   */
  private finalRange?: { min: number, max: number }
  /** Lowest land height (m) inside the area: the land colors start there. Preview DEM heights outside the water mask */
  private landMin = 0
  /** Interval of the contours (m), 0 = none */
  private contourStep = 0
  /** Kept by reference for the lowest land height and the 3D relief */
  private demData?: Float32Array
  /** The final heights as last read back (readFinalHeights) */
  private finalData?: Float32Array
  private waterLevelMaterial?: ShaderMaterial
  private water2d?: Mesh
  private water3d?: Mesh
  /** The sea beyond its polygons, over all ground it gets to (seaReach.ts) */
  private seaGeometry?: BufferGeometry
  private sea2d?: Mesh
  private sea3d?: Mesh
  /** The fresh water surface carried on into the banks */
  private shore2d?: Mesh
  private shore3d?: Mesh
  /** The water in the channels of the water lines and the thin water; made when they are first on */
  private line2d?: Mesh
  private line3d?: Mesh
  /** 3D only: the sides of the water along the area edges, from the surface down to the bottom */
  private wallGeometry?: BufferGeometry
  private wall3d?: Mesh
  /** 3D only: the cross-section of the ground along the area edges, from the terrain down to a base below the lowest point */
  private strata3d?: Mesh
  private resizeObserver: ResizeObserver
  /** Elevation labels of the contours (contourLabels.ts) */
  private labels: ContourLabels
  /** Border of the playable area (playAreaLine.ts) */
  private playArea: PlayAreaLine
  private frame = 0
  /** Lowers the pixel ratio while the camera moves and the GPU cannot keep up */
  private motion = new MotionRatio()
  private motionFrame = 0
  private nearTrees?: NearTrees
  /** Camera of the last frame, to see whether it has moved */
  private lastView = new Matrix4()

  constructor(container: HTMLElement) {
    this.container = container
    this.renderer = new WebGLRenderer({ antialias: true, stencil: true })
    this.renderer.setPixelRatio(this.fullRatio)
    container.appendChild(this.renderer.domElement)
    const canvas = this.renderer.domElement

    this.rampTexture = createRampTexture(COLOR_PRESETS.grayscale)
    const w = this.water
    this.effects = new EffectPipeline(this.renderer)
    this.materials = createMaterials({ ramp: this.rampTexture, ground: this.groundTexture, emptyMask: w.emptyMask, emptySdf: w.emptySdf, profile: w.profileTexture, light: this.fullLight, landCover: this.noLandCover }, this.effects.supported)
    const t3 = this.materials.terrain3d.uniforms
    this.labels = new ContourLabels({ uExaggeration: t3.uExaggeration, uUnitsPerMeter: t3.uUnitsPerMeter, uDisplace: t3.uDisplace }, this.requestRender)
    this.playArea = new PlayAreaLine(this.materials.terrain2d, this.materials.terrain3d, this.effects.supported)
    this.rig = new CameraRig(canvas, container, {
      requestRender: this.requestRender,
      setDisplace: v => this.setDisplace(v),
      hasContent: () => !!this.heightTexture,
      reliefAt: (x, y) => this.reliefAt(x, y),
      pick: (p, button) => this.onPick?.(p, button),
      unpick: () => this.onUnpick?.(),
    })

    canvas.addEventListener('webglcontextlost', this.onContextLost)
    canvas.addEventListener('webglcontextrestored', this.onContextRestored)

    this.sky.frustumCulled = false
    this.sky.renderOrder = -1
    this.sky.visible = false
    this.scene3d.add(this.sky)

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(container)
    this.resize()
  }

  /** Height of the 3D relief in scene units at a plane position (km, y north), 0 outside the area. The final heights as last read back, on water the preview DEM: its surface */
  private reliefAt(x: number, y: number) {
    const g = this.grid
    if (!g || !this.demData) return 0
    const { width, height } = this.rig.plane
    const i = Math.round((x / width + 0.5) * (g.nx - 1))
    const j = Math.round((0.5 - y / height) * (g.ny - 1))
    if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) return 0
    const k = (j + g.padding) * g.width + i + g.padding
    const water = ((this.water.maskData?.[k] ?? 0) & (WATER_OCEAN | WATER_FRESH)) !== 0
    return ((water ? undefined : this.finalData) ?? this.demData)[k]! * this.materials.terrain3d.uniforms.uExaggeration.value * UNITS_PER_METER
  }

  /** The terrain materials (2D and 3D): what the height, color and water uniforms are set on */
  private get terrainMaterials() {
    return [this.materials.terrain2d, this.materials.terrain3d]
  }

  /** Show a preview DEM. The data is kept by reference (do not transfer it away afterwards). */
  public setDem(grid: SampleGrid, data: Float32Array) {
    const maxSize = this.renderer.capabilities.maxTextureSize
    const longest = Math.max(grid.width, grid.height)
    if (longest > maxSize) {
      throw new Error(`The preview (${longest} px) exceeds this device's maximum texture size (${maxSize} px). Lower the preview resolution.`)
    }

    if (this.erosionTexture && !(this.grid && sameSize(this.grid, grid))) {
      this.erosionTexture.dispose()
      this.erosionTexture = undefined
    }
    this.grid = grid
    this.heightTexture?.dispose()
    const texture = createDataTexture(data, grid, FloatType)
    this.heightTexture = texture

    const { min, max } = innerRange(grid, data)
    this.heightRange = { min, max }
    this.finalRange = undefined
    this.finalData = undefined
    this.demData = data
    this.updateLandMin()
    const m = this.materials
    const segments = meshSegments(grid)
    // The plane spans the inner samples: (n - 1) * spacing on each axis
    const plane: RasterSize = {
      width: (grid.nx - 1) * grid.spacing * UNITS_PER_METER,
      height: (grid.ny - 1) * grid.spacing * UNITS_PER_METER,
    }
    for (const wm of [m.water2d, m.water3d, m.sea2d, m.sea3d, m.shore2d, m.shore3d, m.line2d, m.line3d, m.wall, m.strata]) wm.uniforms.uSize!.value.set(plane.width, plane.height)
    for (const tm of this.terrainMaterials) {
      const u = tm.uniforms
      u.uHeight.value = texture
      u.uSide.value.set(grid.width, grid.height)
      u.uPadding.value = grid.padding
      u.uInner.value.set(grid.nx, grid.ny)
      u.uSpacing.value = grid.spacing
      u.uMeshCell.value.set((grid.nx - 1) / segments.x, (grid.ny - 1) / segments.y)
      u.uTreeLine.value = treeLineAt(grid.lat) + this.treeLineRise
      u.uSeaWarmth.value = seaWarmth(grid.lat)
      u.uMinHeight.value = min
      u.uMaxHeight.value = max
    }

    const last = this.rig.plane
    const sizeChanged = Math.abs(plane.width - last.width) > 1e-9 || Math.abs(plane.height - last.height) > 1e-9 || !this.mesh2d
    this.rig.plane = plane

    this.mesh2d?.geometry.dispose()
    this.mesh3d?.dispose()
    this.scene2d.clear()
    this.scene3d.clear()
    this.mesh2d = new Mesh(new PlaneGeometry(plane.width, plane.height, 1, 1), m.terrain2d)
    this.scene2d.add(this.mesh2d)
    this.wallGeometry?.dispose()
    this.wallGeometry = createWallGeometry(grid, segments)
    this.mesh3d = new TerrainMesh(plane, segments, m.terrain3d, m.terrainDepth, m.terrainDepthClear, this.wallGeometry)
    this.mesh3d.setHeights(meshHeights(grid, data, segments))
    this.scene3d.add(this.sky)
    this.scene3d.add(this.mesh3d.group)
    if (this.nearTrees) this.scene3d.add(this.nearTrees.group)
    this.seaGeometry?.dispose()
    this.seaGeometry = createSeaGeometry(grid)
    this.strata3d = new Mesh(this.wallGeometry, m.strata)
    this.strata3d.rotation.x = -Math.PI / 2
    this.strata3d.frustumCulled = false
    this.scene3d.add(this.strata3d)
    this.labels.addTo(this.scene2d, this.scene3d)
    this.playArea.setGrid(grid, plane)
    this.playArea.addTo(this.scene2d, this.scene3d)
    this.addWaterMeshes()

    this.effectsDirty = true
    this.lightValid = false
    this.onHeightsChange?.()
    if (sizeChanged) this.rig.resetCamera()
    this.requestRender()
  }

  /** Stage 2 parameters (ADR 0015); null turns the stage off */
  public setEffects(params: EffectParams | null) {
    this.effectParams = params
    this.effectsDirty = true
    this.onHeightsChange?.()
    this.requestRender()
  }

  /** Erosion delta (m per sample) on a grid of this size, or null; kept by reference */
  public setErosionDelta(size: RasterSize | null, data: Float32Array | null) {
    this.erosionTexture?.dispose()
    this.erosionTexture = data && size && this.grid && sameSize(size, this.grid) ? createDataTexture(data, size, FloatType) : undefined
    this.effectsDirty = true
    this.onHeightsChange?.()
    this.requestRender()
  }

  /** The heights after every stage as shown (the terrain shader's staged height), read back from the GPU */
  private readStagedHeights(size: RasterSize) {
    return this.effects.renderAndRead(this.stagedPass(), size)
  }

  /** Draws the heights after the water stages */
  private stagedPass() {
    this.stagedMaterial ??= new ShaderMaterial({
      vertexShader: passVertexShader,
      fragmentShader: stagedHeightsFragmentShader,
      uniforms: this.materials.terrain2d.uniforms,
      depthTest: false,
      depthWrite: false,
    })
    return this.stagedMaterial
  }

  /** Draw the heights after the water stages for the scene; without water stages they are the heights as they are */
  private updateStaged() {
    const g = this.grid
    if (!g) return
    this.stagedDirty = false
    this.markLightDirty()
    if (!this.effects.supported) return
    const u = this.materials.terrain2d.uniforms
    let out = u.uHeight.value
    if (u.uWaterStage.value) {
      if (!this.staged || !sameSize(this.staged, g)) {
        this.staged?.dispose()
        this.staged = createFloatTarget(g)
      }
      this.effects.renderInto(this.stagedPass(), this.staged)
      out = this.staged.texture
    }
    for (const m of this.terrainMaterials) m.uniforms.uStaged.value = out
  }

  /**
   * Lowest and highest final height (m) inside the area, padding excluded, and the shares of water and of flat to steep
   * land in the centered `part` of its side (the playable area): the heights as shown, after the effects,
   * the erosion and the water stages (depths, area correction, land offset). Reads the whole grid back from the GPU,
   * so call it debounced. null before a preview DEM is shown or where float read-back is not supported
   */
  public readFinalHeights(part = 1): FinalHeights | null {
    const g = this.grid
    if (!this.heightTexture || !g || !this.effects.supported) return null
    if (this.effectsDirty) this.updateEffects()
    const data = this.readStagedHeights(g)
    const range = innerRange(g, data)
    if (!Number.isFinite(range.min)) return null
    this.finalData = data
    this.water.updateSeaReach(g, data, this.demData ?? data)
    // The mesh and the contour labels follow the same read-back (until the next one they stay as they were)
    const mesh = this.mesh3d
    if (mesh) {
      const heights = meshHeights(g, data, mesh.segments)
      mesh.setHeights(heights)
      if (this.contourStep > 0) this.labels.setCandidates(g, this.rig.plane, labelCandidates(g, data), heights, mesh.segments)
    }
    // The colors span the same range as the header shows
    this.finalRange = range
    this.applyColorRange()
    this.requestRender()
    const types = this.water.typesWithReach
    return { range, shares: types?.length === data.length ? landShares(g, data, types, this.seaLevel, part, this.water.shownLines) : undefined }
  }

  /** Color range of the terrain (and the base of the 3D cross-section): the final range once read back */
  private applyColorRange() {
    const r = this.finalRange
    if (!r) return
    for (const m of this.terrainMaterials) {
      m.uniforms.uMinHeight.value = r.min
      m.uniforms.uMaxHeight.value = r.max
    }
  }

  /** Heights after stages 2–3 (the erosion input, read back from the GPU) and before them (the reference); null before a preview DEM is shown */
  public readErosionInput(): { input: Float32Array, reference: Float32Array } | null {
    const raw = this.heightTexture
    const g = this.grid
    if (!raw || !g) return null
    const tex = this.effects.run(raw, g, this.effectParams ?? NO_EFFECTS, this.water.effectWater(), null)
    // The run reused the display targets: draw the displayed result again on the next frame
    this.effectsDirty = true
    this.requestRender()
    const reference = (raw.image.data as Float32Array).slice()
    return { input: tex === raw ? reference.slice() : this.effects.readback(tex, g), reference }
  }

  /** Run stages 2–4 and point every material at their output */
  private updateEffects() {
    this.effectsDirty = false
    this.treesDirty = true
    this.stagedDirty = true
    const raw = this.heightTexture
    const g = this.grid
    if (!raw || !g) return
    let out: Texture = raw
    if (this.effectParams || this.erosionTexture) {
      try {
        out = this.effects.run(raw, g, this.effectParams ?? NO_EFFECTS, this.water.effectWater(), this.erosionTexture ?? null)
        this.onEffectError?.('')
      } catch (error) {
        this.onEffectError?.((error as Error).message)
      }
    }
    for (const m of this.terrainMaterials) m.uniforms.uHeight.value = out
  }

  /** Draw the tree density of the current heights and water */
  private updateTrees() {
    const g = this.grid
    if (!g) return
    this.treesDirty = false
    if (!this.treeDensity || !sameSize(this.treeDensity, g)) {
      this.treeDensity?.dispose()
      this.treeDensity = createTreeTarget(g)
      for (const m of this.terrainMaterials) m.uniforms.uTreeDensity.value = this.treeDensity.texture
    }
    this.treeMaterial ??= new ShaderMaterial({
      vertexShader: passVertexShader,
      fragmentShader: treeDensityFragmentShader,
      uniforms: this.materials.terrain2d.uniforms,
      depthTest: false,
      depthWrite: false,
    })
    this.effects.renderInto(this.treeMaterial, this.treeDensity)
  }

  private markLightDirty() {
    this.lightDirty = true
    this.lightChangedAt = performance.now()
  }

  /** Draw the light of the realistic colors once the heights have rested, or at once for a new grid */
  private maybeUpdateLight() {
    const wait = this.lightValid ? LIGHT_SETTLE_MS - (performance.now() - this.lightChangedAt) : 0
    if (wait <= 0) {
      this.updateLight()
      return
    }
    if (this.lightTimer) return
    this.lightTimer = window.setTimeout(() => {
      this.lightTimer = 0
      this.requestRender()
    }, wait)
  }

  /** Draw the sun and the sky of the current heights (after the water stages) */
  private updateLight() {
    const g = this.grid
    if (!g) return
    this.lightDirty = false
    this.lightValid = true
    const scale = Math.min(1, LIGHT_MAX_SIDE / Math.max(g.width, g.height))
    const size = { width: Math.max(1, Math.round(g.width * scale)), height: Math.max(1, Math.round(g.height * scale)) }
    if (!this.light || !sameSize(this.light, size)) {
      this.light?.dispose()
      this.light = createLightTarget(size)
    }
    this.lightMaterial ??= new ShaderMaterial({
      vertexShader: passVertexShader,
      fragmentShader: lightFragmentShader,
      uniforms: this.materials.terrain2d.uniforms,
      defines: { ...this.materials.terrain2d.defines },
      depthTest: false,
      depthWrite: false,
    })
    this.materials.terrain2d.uniforms.uLightSize.value.set(size.width, size.height)
    this.effects.renderInto(this.lightMaterial, this.light)
    for (const m of this.terrainMaterials) m.uniforms.uLight.value = this.light.texture
  }

  /**
   * Water type mask, signed distance field (same grid as the preview DEM; ADR 0005 §20 / §21)
   * and the water polygons for the semi-transparent water surface
   */
  public setWater(size: RasterSize, water: WaterFieldsInput) {
    this.water.setFields(size, water, this.demData, this.grid?.spacing ?? 1)
    this.updateLandMin()
    this.addWaterMeshes()
    this.effectsDirty = true // noise is land only
    this.applyWaterUniforms()
  }

  /** Another shape and surface of the fresh water, for the same water (PackedWaterLevel) */
  public setWaterLevel(size: RasterSize, data: Float32Array) {
    this.water.setLevel(size, data)
    this.applyWaterUniforms()
  }

  /** Height of the sea (m) the water stages start from (seaLevel.ts); 0 without water */
  public get seaLevel() {
    return this.water.seaLevel
  }

  public clearWater() {
    this.water.clearFields()
    this.updateLandMin()
    this.effectsDirty = true
    this.addWaterMeshes()
    this.applyWaterUniforms()
  }

  /**
   * Land cover on the sample grid (realistic colors: desert and scrub, fewer trees there) and the dryness of the area
   * (0..1, raises the tree line), with the wetland, mangroves and tree cover (`wet`); null removes it
   */
  public setLandCover(size: RasterSize, data: Uint8Array | null, aridity = 0, wet: Uint8Array | null = null) {
    this.landCoverTexture?.dispose()
    // Twice the grid height: a device that cannot hold it shows the colors of before
    const fits = 2 * size.height <= this.renderer.capabilities.maxTextureSize
    this.landCoverTexture = data && fits ? createLandCoverTexture(stackLandCover(data, wet, size), { width: size.width, height: 2 * size.height }) : undefined
    this.treeLineRise = data && fits ? treeLineRise(aridity) : 0
    for (const m of this.terrainMaterials) {
      m.uniforms.uLandCover.value = this.landCoverTexture ?? this.noLandCover
      m.uniforms.uAridity.value = data && fits ? aridityWeight(aridity) : 0
      if (this.grid) m.uniforms.uTreeLine.value = treeLineAt(this.grid.lat) + this.treeLineRise
    }
    this.treesDirty = true
    this.requestRender()
  }

  /** Seabed on the sample grid (ADR 0006); null removes it */
  public setBathymetry(size: RasterSize, data: Float32Array | null) {
    this.water.setBathymetry(size, data)
    this.applyWaterUniforms()
  }

  /** Area depth correction on the sample grid (ADR 0007); null removes it. Kept by reference; called on every drag frame */
  public setDepthCorrection(size: RasterSize, data: Float32Array | null) {
    this.water.setDepthCorrection(size, data)
    this.applyWaterUniforms()
  }

  /**
   * 2D view only: normalized map coordinates (x right, y down, 0..1; ADR 0007 §3) <-> CSS pixels in the container.
   * The 2D plane spans the inner samples, sample padding + k at plane offset (k / (n − 1) − 0.5) × size (each axis).
   */
  public normalizedToScreen(x: number, y: number): { x: number, y: number } | undefined {
    const g = this.grid
    if (!g) return undefined
    const p = this.normalizedToPlane(g, x, y)
    return this.rig.planeToScreen(p.x, p.y)
  }

  public screenToNormalized(px: number, py: number): { x: number, y: number } | undefined {
    const p = this.rig.screenToPlane(px, py)
    return p && this.planeToNormalized(p)
  }

  /** 2D and 3D: the point of the area shown at a screen position (CSS pixels in the container), in normalized coordinates; undefined beside the area */
  public pointAt(px: number, py: number): Point | undefined {
    const p = this.grid && this.rig.placeAt(px, py)
    const { width, height } = this.rig.plane
    if (!p || Math.abs(p.x) > width / 2 || Math.abs(p.y) > height / 2) return undefined
    return this.planeToNormalized(p)
  }

  /** 2D and 3D: where a point of the area (normalized) at a height (m) is on the screen; undefined behind the camera */
  public pointToScreen(x: number, y: number, height: number): Point | undefined {
    const g = this.grid
    if (!g) return undefined
    const p = this.normalizedToPlane(g, x, y)
    const u = this.materials.terrain3d.uniforms
    return this.rig.placeToScreen(p.x, p.y, height * u.uExaggeration.value * UNITS_PER_METER * u.uDisplace.value)
  }

  /**
   * The final height, and the water depth or the slope, at a point of the area (normalized). After a change of the
   * heights it is up to date from the next readFinalHeights on. undefined where there is no height
   */
  public readPoint(x: number, y: number): PointReading | undefined {
    const g = this.grid
    const data = this.finalData ?? this.demData
    if (!g || !data) return undefined
    const sx = Math.min(Math.max(normalizedToSample(g, x, 'x'), g.padding), g.padding + g.nx - 1)
    const sy = Math.min(Math.max(normalizedToSample(g, y, 'y'), g.padding), g.padding + g.ny - 1)
    const height = heightBetween(g, data, sx, sy)
    if (!Number.isFinite(height)) return undefined
    const level = this.waterLevelAt(sx, sy)
    if (level !== undefined) return { height, depth: Math.max(level - height, 0) }
    const ground = groundSampler(g, data, this.water.typesWithReach, this.seaLevel, this.water.shownLines)
    return { height, slope: ground.slopeAt(Math.round(sx), Math.round(sy)) }
  }

  /** Height of the water surface (m) at a position in samples; undefined on land */
  private waterLevelAt(sx: number, sy: number) {
    if (!this.water.typesWithReach || !this.effects.supported) return undefined
    if (this.effectsDirty) this.updateEffects()
    this.waterLevelMaterial ??= new ShaderMaterial({
      vertexShader: passVertexShader,
      fragmentShader: waterLevelFragmentShader,
      uniforms: { ...this.materials.terrain2d.uniforms, uPoint: { value: new Vector2() } },
      depthTest: false,
      depthWrite: false,
    })
    ;(this.waterLevelMaterial.uniforms.uPoint!.value as Vector2).set(sx, sy)
    const level = this.effects.renderAndRead(this.waterLevelMaterial, { width: 1, height: 1 })[0]!
    return level > NO_WATER / 2 ? level : undefined
  }

  /** The camera and what is seen (?preview_dev=true); undefined before a preview DEM is shown */
  public get viewState(): ViewState | undefined {
    const g = this.grid
    if (!g) return undefined
    const { clientWidth: width, clientHeight: height } = this.container
    const world = gridToWorld(g, 0)
    const placeOf = (p: Point | undefined): AreaPlace | null => {
      if (!p) return null
      const w = world.map(normalizedToSample(g, p.x, 'x'), normalizedToSample(g, p.y, 'y'))
      return {
        ...p,
        lng: w.x / WORLD_TILE_SIZE * 360 - 180,
        lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * w.y / WORLD_TILE_SIZE))) * 180 / Math.PI,
      }
    }
    const cameras = this.rig.state
    const seen = this.pointAt(width / 2, height / 2)
    const u = this.materials.terrain3d.uniforms as Record<string, { value: unknown }>
    const gl = this.renderer.getContext()
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    return {
      cameras,
      stage: { width, height, pixelRatio: this.fullRatio },
      metersPerPixel: this.rig.kmPerPixel * 1000,
      target: placeOf(this.planeToNormalized(cameras.mode === '2d' ? cameras.camera2d : cameras.camera3d))!,
      center: seen ? { ...placeOf(seen)!, reading: this.readPoint(seen.x, seen.y) } : null,
      corners: [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => placeOf(this.pointAt(x!, y!))),
      grid: { nx: g.nx, ny: g.ny, padding: g.padding, spacing: g.spacing },
      forestTuning: Object.fromEntries(Object.entries(FOREST_UNIFORMS).map(([key, name]) => [key, u[name]!.value as number])),
      gpu: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
      maxTextureSize: this.renderer.capabilities.maxTextureSize,
    }
  }

  /** Put the cameras back to a state of viewState, at once */
  public restoreCameras(state: CameraState) {
    this.rig.restore(state)
  }

  private normalizedToPlane(g: SampleGrid, x: number, y: number): Point {
    const { width, height } = this.rig.plane
    return {
      x: ((normalizedToSample(g, x, 'x') - g.padding) / (g.nx - 1) - 0.5) * width,
      y: -((normalizedToSample(g, y, 'y') - g.padding) / (g.ny - 1) - 0.5) * height,
    }
  }

  private planeToNormalized(p: Point): Point | undefined {
    const g = this.grid
    if (!g) return undefined
    const { width, height } = this.rig.plane
    return {
      x: sampleToNormalized(g, g.padding + (p.x / width + 0.5) * (g.nx - 1), 'x'),
      y: sampleToNormalized(g, g.padding + (-p.y / height + 0.5) * (g.ny - 1), 'y'),
    }
  }

  /**
   * Water color (#rrggbb) and opacity (0..1), the same for ocean and fresh water. auto: the shallows of the realistic
   * colors get a color of their own, by the latitude at the sea
   */
  public setWaterColor(color: string, opacity: number, auto: boolean) {
    const m = this.materials
    for (const wm of [m.water2d, m.water3d, m.sea2d, m.sea3d, m.shore2d, m.shore3d, m.line2d, m.line3d, m.wall]) {
      ;(wm.uniforms.uWaterColor.value as Vector3).set(...hexToUnit(color))
      wm.uniforms.uOpacity.value = opacity
      if ('uWaterAuto' in wm.uniforms) wm.uniforms.uWaterAuto.value = auto
    }
    this.requestRender()
  }

  /** Shade the water surface by the correction: darker blue for deeper (the correction editing screen) */
  public setCorrectionShade(on: boolean) {
    this.water.setCorrectionShade(on)
    this.applyWaterUniforms()
  }

  /** Contour lines of the correction (check display) */
  public setShowCorrection(show: boolean) {
    for (const m of this.terrainMaterials) m.uniforms.uShowCorrection.value = show
    this.requestRender()
  }

  /** Elevation contour lines of the final heights every step m; 0 hides them (display only) */
  public setContourStep(step: number) {
    this.contourStep = step
    for (const m of this.terrainMaterials) m.uniforms.uContourStep.value = step
    // Labels with any step; their candidates come with the next readFinalHeights(). Off drops them: the heights may
    // change while the contours are off (the correction editing screen), so old labels would be wrong when back on
    this.labels.setEnabled(step > 0)
    if (step === 0) this.labels.clear()
    this.requestRender()
  }

  /** Border of the playable area: its share of the area's side, centered; undefined hides it (display only) */
  public setPlayArea(part: number | undefined, color: string) {
    this.playArea.set(part, color)
    this.requestRender()
  }

  /** Tint the heights (m) below and above these, which the output cannot hold; undefined: none on that side (display only) */
  public setFitRange(lowest: number | undefined, highest: number | undefined) {
    for (const m of this.terrainMaterials) m.uniforms.uFitRange.value.set(lowest ?? -FITS_ALL_M, highest ?? FITS_ALL_M)
    this.requestRender()
  }

  /** Channels through water narrower than the grid (ADR 0005 §25) */
  public setThinWater(on: boolean) {
    this.water.setThinWater(on)
    this.applyWaterUniforms()
  }

  /** Channels along waterway lines (ADR 0005 §26); width in m */
  public setWaterLines(on: boolean, width: number) {
    this.water.setWaterLines(on, width)
    this.applyWaterUniforms()
  }

  public setUseBathymetry(use: boolean) {
    this.water.setUseBathymetry(use)
    this.applyWaterUniforms()
  }

  /** Water stages; null turns them off */
  public setWaterStage(params: WaterStageParams | null) {
    this.water.setStage(params)
    this.applyWaterUniforms()
  }

  public setWaterDisplay(showWater: boolean, showDistance: boolean) {
    this.water.setDisplay(showWater, showDistance)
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
    const maskData = this.water.maskData
    const mask = maskData && maskData.length === data.length ? maskData : undefined
    let min = Infinity
    for (let y = g.padding; y < g.padding + g.ny; y++) {
      const row = y * g.width
      for (let x = g.padding; x < g.padding + g.nx; x++) {
        if (mask && (mask[row + x]! & 3) !== 0) continue
        const v = data[row + x]!
        if (v < min) min = v
      }
    }
    this.landMin = Number.isFinite(min) ? min : 0
    for (const m of this.terrainMaterials) m.uniforms.uLandMin.value = this.landMin
  }

  private addWaterMeshes() {
    if (this.water2d) this.scene2d.remove(this.water2d)
    if (this.water3d) this.scene3d.remove(this.water3d)
    if (this.sea2d) this.scene2d.remove(this.sea2d)
    if (this.sea3d) this.scene3d.remove(this.sea3d)
    if (this.shore2d) this.scene2d.remove(this.shore2d)
    if (this.shore3d) this.scene3d.remove(this.shore3d)
    if (this.line2d) this.scene2d.remove(this.line2d)
    if (this.line3d) this.scene3d.remove(this.line3d)
    if (this.wall3d) this.scene3d.remove(this.wall3d)
    this.water2d = undefined
    this.water3d = undefined
    this.sea2d = undefined
    this.sea3d = undefined
    this.shore2d = undefined
    this.shore3d = undefined
    this.line2d = undefined
    this.line3d = undefined
    this.wall3d = undefined
    const geometry = this.water.geometry
    if (!geometry) return
    const m = this.materials
    const visible = this.water.showWater
    if (this.wallGeometry) {
      this.wall3d = new Mesh(this.wallGeometry, m.wall)
      this.wall3d.rotation.x = -Math.PI / 2
      this.wall3d.frustumCulled = false
      this.wall3d.renderOrder = 1
      this.wall3d.visible = visible
      this.scene3d.add(this.wall3d)
    }
    this.water2d = new Mesh(geometry, m.water2d)
    this.water3d = new Mesh(geometry, m.water3d)
    this.water3d.rotation.x = -Math.PI / 2
    for (const mesh of [this.water2d, this.water3d]) {
      mesh.frustumCulled = false
      mesh.renderOrder = 1
      mesh.visible = visible
    }
    this.scene2d.add(this.water2d)
    this.scene3d.add(this.water3d)
    if (this.water.hasOcean && this.seaGeometry) {
      this.sea2d = new Mesh(this.seaGeometry, m.sea2d)
      this.sea3d = new Mesh(this.seaGeometry, m.sea3d)
      this.sea3d.rotation.x = -Math.PI / 2
      for (const mesh of [this.sea2d, this.sea3d]) {
        mesh.frustumCulled = false
        mesh.renderOrder = 3 // after the fresh water, which may lie over ground below the sea level
        mesh.visible = visible
      }
      this.scene2d.add(this.sea2d)
      this.scene3d.add(this.sea3d)
    }
    if (this.water.shoreGeometry) {
      this.shore2d = new Mesh(this.water.shoreGeometry, m.shore2d)
      this.shore3d = new Mesh(this.water.shoreGeometry, m.shore3d)
      this.shore3d.rotation.x = -Math.PI / 2
      for (const mesh of [this.shore2d, this.shore3d]) {
        mesh.frustumCulled = false
        mesh.renderOrder = 2 // after the polygons, which it leaves out
        mesh.visible = visible
      }
      this.scene2d.add(this.shore2d)
      this.scene3d.add(this.shore3d)
    }
    this.updateLineMeshes()
  }

  /** Show the water in the channels of the water lines and the thin water while they are cut */
  private updateLineMeshes() {
    const geometry = this.water.geometry && this.grid ? this.water.channelGeometry() : undefined
    if (this.line2d?.geometry !== geometry) {
      if (this.line2d) this.scene2d.remove(this.line2d)
      if (this.line3d) this.scene3d.remove(this.line3d)
      this.line2d = this.line3d = undefined
      if (geometry) {
        this.line2d = new Mesh(geometry, this.materials.line2d)
        this.line3d = new Mesh(geometry, this.materials.line3d)
        this.line3d.rotation.x = -Math.PI / 2
        for (const mesh of [this.line2d, this.line3d]) {
          mesh.frustumCulled = false
          mesh.renderOrder = 1.5 // after the polygons they run through, before the strip and the sea, which fade out where they meet
        }
        this.scene2d.add(this.line2d)
        this.scene3d.add(this.line3d)
      }
    }
    for (const mesh of [this.line2d, this.line3d]) if (mesh) mesh.visible = this.water.showWater
  }

  private applyWaterUniforms() {
    this.stagedDirty = true
    this.onHeightsChange?.()
    const { uWaterLines, uLineWidth, uThinWater } = this.materials.terrain2d.uniforms
    const channels = () => `${uWaterLines.value ? uLineWidth.value : 0} ${uThinWater.value}`
    const before = channels()
    for (const m of this.terrainMaterials) this.water.applyTo(m.uniforms, this.heightRange, this.landMin)
    // No trees in the channels
    if (channels() !== before) this.treesDirty = true
    this.updateLineMeshes()
    // Keep the last read-back range while the stages change, so the colors do not jump to the estimate and back
    this.applyColorRange()
    const m = this.materials
    for (const wm of [m.water2d, m.water3d, m.sea2d, m.sea3d, m.shore2d, m.shore3d, m.line2d, m.line3d]) wm.uniforms.uCorrectionShade.value = this.water.correctionShadeOn
    const visible = this.water.showWater
    m.terrainDepth.visible = m.terrainDepthClear.visible = visible && !!this.water.geometry
    if (this.water2d) this.water2d.visible = visible
    if (this.water3d) this.water3d.visible = visible
    if (this.sea2d) this.sea2d.visible = visible
    if (this.sea3d) this.sea3d.visible = visible
    if (this.shore2d) this.shore2d.visible = visible
    if (this.shore3d) this.shore3d.visible = visible
    if (this.wall3d) this.wall3d.visible = visible
    this.requestRender()
  }

  /** Switch between 2D and 3D, eased; at once without a preview DEM (cameraRig.ts) */
  public setMode(mode: ViewMode) {
    this.rig.setMode(mode)
  }

  /** Back to the default camera; animate eases the camera of the current mode (cameraRig.ts) */
  public resetCamera(animate = false) {
    this.rig.resetCamera(animate)
  }

  /** Relief of the 3D terrain, water surface and edge sides: 1 normal, 0 flat */
  private setDisplace(value: number) {
    const m = this.materials
    for (const material of [m.terrain3d, m.water3d, m.sea3d, m.shore3d, m.line3d, m.wall, m.strata]) material.uniforms.uDisplace!.value = value
  }

  public setExaggeration(value: number) {
    for (const m of this.terrainMaterials) m.uniforms.uExaggeration.value = value
    this.markLightDirty()
    this.requestRender()
  }

  /** Realistic colors (a procedural ground from the heights) over the ramp, or back to the ramp */
  public setRealistic(on: boolean) {
    // The first time not before the ground is loaded (setGroundImages): else a frame or two of colors without the images
    // of the user, the forest in them nearly black
    this.realisticPending = on && !this.groundLoaded
    const shown = on && !this.realisticPending
    for (const m of this.terrainMaterials) m.uniforms.uRealistic.value = shown
    this.updateLabelColors()
    this.updateSkyVisible()
    this.requestRender()
  }

  /** The sky behind the 3D terrain and the haze on it (realistic colors only); off: black and no haze */
  public setSky(on: boolean) {
    for (const m of this.terrainMaterials) m.uniforms.uSky.value = on
    this.updateSkyVisible()
    this.requestRender()
  }

  /** The contour labels go with the lines: brown on the land colors, white on grayscale and the realistic colors */
  private updateLabelColors() {
    const u = this.materials.terrain2d.uniforms
    this.labels.setLandColors(u.uLandRamp.value && !u.uRealistic.value)
  }

  private updateSkyVisible() {
    const u = this.materials.terrain3d.uniforms
    this.sky.visible = u.uRealistic.value && u.uSky.value
  }

  /** Values of the forest tuned by eye (forestTuning.ts, the panel of ?forest_dev=true) */
  public setForestTuning(values: Partial<ForestTuning>) {
    for (const [key, value] of Object.entries(values) as [ForestTuningKey, number][]) {
      for (const m of this.terrainMaterials) m.uniforms[FOREST_UNIFORMS[key]].value = value
    }
    this.requestRender()
  }

  /**
   * Ground of the realistic colors (ADR 0025): the rock pattern of the app and the images of the user. Loaded once for the
   * same images object; until then, or if it fails, the ground stays as it is (the rock plain at first)
   */
  public async setGroundImages(patternUrl: string, images: GroundImages) {
    if (this.groundRequested === images) return
    this.groundRequested = images
    try {
      const { texture, means, canopyLayer } = await loadGroundTexture(patternUrl, images)
      // Replaced by other images meanwhile
      if (this.disposed || this.groundRequested !== images) return texture.dispose()
      this.groundTexture.dispose()
      this.groundTexture = texture
      for (const m of this.terrainMaterials) {
        m.uniforms.uGround.value = texture
        m.uniforms.uCanopyLayer.value = canopyLayer
        means.forEach((c, i) => m.uniforms.uGroundMean.value[i]!.set(c?.[0] ?? 0, c?.[1] ?? 0, c?.[2] ?? 0, c ? 1 : 0))
      }
      this.groundLoaded = true
      if (this.realisticPending) this.setRealistic(true)
      this.requestRender()
    } catch {
      // Tried again the next time the realistic colors are chosen; shown meanwhile without the images
      if (this.groundRequested === images) this.groundRequested = undefined
      this.groundLoaded = true
      if (this.realisticPending) this.setRealistic(true)
    }
  }

  /**
   * Color ramp. landRange: the stops span the lowest land height to the highest height, and anything lower (the
   * carved seabed and lake beds) is rock (the land colors); otherwise they span the lowest to the highest height
   * (grayscale)
   */
  public setColorStops(stops: ColorStops, landRange = false) {
    const old = this.rampTexture
    this.rampTexture = createRampTexture(stops)
    for (const m of this.terrainMaterials) {
      m.uniforms.uRamp.value = this.rampTexture
      m.uniforms.uLandRamp.value = landRange
    }
    old.dispose()
    this.updateLabelColors()
    this.requestRender()
  }

  public dispose() {
    this.disposed = true
    cancelAnimationFrame(this.frame)
    cancelAnimationFrame(this.motionFrame)
    clearTimeout(this.lightTimer)
    this.rig.dispose()
    this.resizeObserver.disconnect()
    this.mesh2d?.geometry.dispose()
    this.mesh3d?.dispose()
    disposeMaterials(this.materials)
    this.wallGeometry?.dispose()
    this.seaGeometry?.dispose()
    this.heightTexture?.dispose()
    this.water.dispose()
    this.erosionTexture?.dispose()
    this.effects.dispose()
    this.rampTexture.dispose()
    this.groundTexture.dispose()
    this.treeDensity?.dispose()
    this.treeMaterial?.dispose()
    this.nearTrees?.dispose()
    this.light?.dispose()
    this.lightMaterial?.dispose()
    this.fullLight.dispose()
    this.noLandCover.dispose()
    this.landCoverTexture?.dispose()
    this.sky.geometry.dispose()
    ;(this.sky.material as ShaderMaterial).dispose()
    this.staged?.dispose()
    this.stagedMaterial?.dispose()
    this.waterLevelMaterial?.dispose()
    this.labels.dispose()
    this.playArea.dispose()
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost)
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored)
    this.renderer.dispose()
    // dispose() leaves the context to the garbage collector; browsers keep a few contexts only (Chrome 16) and drop
    // the oldest beyond that, which is the map's
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }

  private resize() {
    const w = Math.max(this.container.clientWidth, 1)
    const h = Math.max(this.container.clientHeight, 1)
    this.renderer.setSize(w, h, false)
    this.labels.setViewport(w, h)
    this.playArea.setViewport(w, h)
    this.rig.resize()
  }

  private requestRender = () => {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      if (!this.heightTexture) return
      this.watchMotion()
      this.setPixelShare(this.motion.share(this.fullRatio))
      this.draw()
      this.drawCount++
      this.onRender?.()
    })
  }

  /** Pixel ratio at rest; the window may move to another screen */
  private get fullRatio() {
    return Math.min(window.devicePixelRatio, 2)
  }

  /** Pixel ratio to draw with, as a share of the full one. A change clears the canvas: only right before drawing */
  private setPixelShare(share: number) {
    const ratio = this.fullRatio * share
    if (this.renderer.getPixelRatio() !== ratio) this.renderer.setPixelRatio(ratio)
    for (const m of this.terrainMaterials) m.uniforms.uPixelShare.value = share
  }

  /** Follows the frames of the browser from the first move of the camera until it rests */
  private watchMotion() {
    const { camera } = this.rig
    camera.updateMatrixWorld()
    const view = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    if (view.equals(this.lastView)) return
    this.lastView.copy(view)
    if (!this.motion.moved(performance.now())) return
    const follow = () => {
      if (this.motion.frame(performance.now(), this.fullRatio)) {
        this.motionFrame = requestAnimationFrame(follow)
        return
      }
      this.motionFrame = 0
      // Sharp again
      if (this.renderer.getPixelRatio() !== this.fullRatio) this.requestRender()
    }
    this.motionFrame = requestAnimationFrame(follow)
  }

  /** Draw the scene into the canvas */
  private draw() {
    this.rig.keepAboveGround()
    if (this.effectsDirty) this.updateEffects()
    if (this.stagedDirty) this.updateStaged()
    const realistic = this.materials.terrain2d.uniforms.uRealistic.value
    if (this.treesDirty && realistic) this.updateTrees()
    if (this.lightDirty && realistic) this.maybeUpdateLight()
    this.labels.update(this.rig.mode, this.rig.camera, this.materials.terrain3d.uniforms.uDisplace.value, this.materials.terrain3d.uniforms.uExaggeration.value)
    if (this.rig.mode === '2d') this.draw2d(realistic)
    else {
      const camera = this.rig.camera3d
      camera.updateMatrixWorld()
      // The haze starts beyond the near ground: 1.5 times the height of the camera (world y is up)
      this.materials.terrain3d.uniforms.uHazeStart.value = 1.5 * Math.max(camera.position.y, 0) / UNITS_PER_METER
      if (this.sky.visible) {
        const su = (this.sky.material as ShaderMaterial).uniforms
        ;(su.uProjectionInverse!.value as Matrix4).copy(camera.projectionMatrixInverse)
        ;(su.uCameraWorld!.value as Matrix4).copy(camera.matrixWorld)
      }
      // The detail of the mesh for the full pixels: it stays the same during a move
      this.mesh3d?.update(camera, this.container.clientHeight * this.fullRatio, this.materials.terrain3d.uniforms.uExaggeration.value * UNITS_PER_METER)
      this.updateNearTrees(realistic)
      this.renderer.render(this.scene3d, camera)
    }
  }

  /** The trees, made when they are first needed */
  private ensureNearTrees() {
    if (this.nearTrees) return this.nearTrees
    this.nearTrees = new NearTrees(this.materials.terrain3d, this.requestRender)
    this.scene3d.add(this.nearTrees.group)
    return this.nearTrees
  }

  /**
   * 2D: the map, and over it the same cards as in 3D seen straight from above (user, 2026-12-26), from a camera so high
   * over the plane that it looks down on all of them alike. Until they are loaded the canopy is drawn on the ground
   */
  private draw2d(realistic: boolean) {
    const { terrain2d, terrain3d } = this.materials
    const on = realistic && !!this.treeDensity && !!this.grid
    const trees = on ? this.ensureNearTrees() : undefined
    const cards = !!trees?.cards.ready
    terrain2d.uniforms.uGroundCanopy.value = !cards
    terrain2d.uniforms.uTreeShadows.value = cards
    this.renderer.render(this.scene2d, this.rig.camera2d)
    if (!trees || !cards || !this.grid) return
    const c2 = this.rig.camera2d
    const top = this.topCamera
    const height = TOP_CAMERA_M * UNITS_PER_METER
    top.left = c2.left
    top.right = c2.right
    top.top = c2.top
    top.bottom = c2.bottom
    top.zoom = c2.zoom
    // The heights of the cards, exaggerated, lie well within
    top.near = height - 200
    top.far = height + 50
    top.updateProjectionMatrix()
    // Plane coordinates (km, y north) to the 3D world (x east, y up, -z north), turned as 2D is (its bearing, which
    // follows the heading of 3D when switching)
    c2.updateMatrixWorld()
    const up = this.screenUp.set(0, 1, 0).applyQuaternion(c2.quaternion)
    top.position.set(c2.position.x, height, -c2.position.y)
    top.up.set(up.x, 0, -up.y)
    top.lookAt(c2.position.x, 0, -c2.position.y)
    top.updateMatrixWorld()
    // Pixels of 1 m at 1 m away, so that a card at the height of the camera is as large on the screen as on the map
    const mPerPx = (c2.top - c2.bottom) / c2.zoom / UNITS_PER_METER / (this.renderer.domElement.clientHeight * this.fullRatio)
    const u = terrain3d.uniforms
    u.uCardPxPerM.value = TOP_CAMERA_M / mPerPx
    // No haze: the camera is far, the map is not
    const hazeStart = u.uHazeStart.value
    u.uHazeStart.value = 1e12
    trees.update(top, this.grid, (x, y) => this.reliefAt(x, y), [this.demData, this.finalData, this.water.maskData, u.uExaggeration.value], true)
    const autoClear = this.renderer.autoClear
    this.renderer.autoClear = false
    try {
      this.renderer.clearDepth()
      this.renderer.render(trees.group, top)
      // The labels and the playable area over the trees
      for (const mesh of [this.labels.mesh2d, this.playArea.mesh2d]) if (mesh.visible) this.renderer.render(mesh, c2)
    } finally {
      this.renderer.autoClear = autoClear
      u.uHazeStart.value = hazeStart
    }
  }

  /**
   * Trees around the camera, made when they are first needed. The cards also while turning into 2D or out of it, sinking
   * with the terrain (uDisplace), so that the forest stays; the models only in full 3D
   */
  private updateNearTrees(realistic: boolean) {
    const { terrain3d } = this.materials
    const on = realistic && !!this.treeDensity && (terrain3d.uniforms.uDisplace.value === 1 || !!this.nearTrees?.cards.ready)
    if (!this.grid || !(on || this.nearTrees)) return
    this.ensureNearTrees()
    if (!this.nearTrees) return
    // The size of the cards on the screen at the full pixel ratio, so that the cards left do not change while moving
    const camera = this.rig.camera3d
    terrain3d.uniforms.uCardPxPerM.value = this.renderer.domElement.clientHeight * this.fullRatio / (2 * Math.tan(camera.fov * Math.PI / 360))
    this.nearTrees.update(camera, this.grid, (x, y) => this.reliefAt(x, y), [this.demData, this.finalData, this.water.maskData, terrain3d.uniforms.uExaggeration.value], on)
    terrain3d.uniforms.uTreeShadows.value = on && this.nearTrees.cards.ready
  }

  /** What is seen now, on a canvas of its own to draw on; scale: its pixels per CSS pixel. undefined before a preview DEM is shown */
  public capture(): { ctx: CanvasRenderingContext2D, scale: number } | undefined {
    if (!this.heightTexture) return undefined
    // The drawing buffer is kept only until the browser shows it: draw and copy at once, in full even during a move
    this.setPixelShare(1)
    this.draw()
    const source = this.renderer.domElement
    const canvas = document.createElement('canvas')
    canvas.width = source.width
    canvas.height = source.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined
    ctx.drawImage(source, 0, 0)
    return { ctx, scale: this.renderer.getPixelRatio() }
  }

  private onContextRestored = () => {
    // Render targets lose their content
    this.effectsDirty = true
    this.lightValid = false
    this.requestRender()
  }

  private onContextLost = (e: Event) => {
    e.preventDefault() // allow restoring; Three.js re-uploads the textures from the CPU data
  }
}
