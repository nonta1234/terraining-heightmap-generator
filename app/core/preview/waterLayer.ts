/**
 * Water state of the preview (ADR 0005 / 0006 / 0007): the water fields of the last Preview as textures (type mask,
 * signed distance, distances to the ocean / fresh water, estuary, thin water, water lines), the seabed, the area depth
 * correction, the water stage settings with their profile table, the water surface geometry and the display switches.
 * It writes the water uniforms of the terrain materials; the scene meshes stay with the view
 */
import { FloatType, UnsignedByteType, type BufferGeometry, type DataTexture } from 'three'
import { LINE_CORE_PX, LINE_FALLOFF_PX, MAX_LINE_WIDTH_M, THIN_SLOPE_PX } from '~/core/water/thin'
import { findSeaLevel } from '~/core/water/seaLevel'
import { PROFILE_LUT_SIZE, profileTable } from '~/core/water/profile'
import { createDataTexture, createPairTexture, createProfileTexture } from './textures'
import { createLineGeometry, createShoreGeometry, createWaterGeometry } from './geometry'
import { markSeaReach } from './seaReach'
import { thinWaterEdge } from './thinEdge'
import { prepareWaterSurface } from './waterSurface'
import type { TerrainUniforms } from './materials'
import { sameSize } from '~/utils/areaShape'
import type { RasterSize } from '~/types/grid'
import type { WaterFieldsInput } from '~/types/preview'
import type { WaterStageParams } from '~/types/water'

const ONE_PX: RasterSize = { width: 1, height: 1 }

export class WaterLayer {
  /** Stand-ins while there is no water: no water anywhere, every distance far */
  readonly emptyMask = createDataTexture(new Uint8Array(1), ONE_PX, UnsignedByteType)
  readonly emptySdf = createDataTexture(new Float32Array([1e9]), ONE_PX, FloatType)
  readonly emptyZero = createDataTexture(new Float32Array([0]), ONE_PX, FloatType)
  readonly profileData = new Float32Array(PROFILE_LUT_SIZE * 4)
  readonly profileTexture = createProfileTexture(this.profileData)
  /** The type mask on the CPU (for the lowest land height) */
  maskData?: Uint8Array
  /** There is sea on the grid */
  hasOcean = false
  /** Height of the sea (m; seaLevel.ts), from the preview DEM */
  seaLevel = 0
  /** Water surface triangles, undefined without water */
  geometry?: BufferGeometry
  /** Strip that carries the surface on into the banks */
  shoreGeometry?: BufferGeometry
  /** The water in the channels of the water lines and the thin water, made when they are first shown; for: which of them */
  private channels?: { for: string, geometry?: BufferGeometry }
  /** Distances to the water lines (m) and, once the thin water is on, its edge (thinEdge.ts), both in lineDist */
  private lineData?: Float32Array
  private thinEdge?: Float32Array
  private spacing = 1
  stage: WaterStageParams | null = null
  showWater = true
  private showDistance = false
  private thinWater = false
  private waterLines = { on: false, width: 10 }
  private useBathymetry = true
  private correctionShade = false
  private mask?: DataTexture
  private sdf?: DataTexture
  private toOcean?: DataTexture
  private toFresh?: DataTexture
  private estuary?: DataTexture
  private thinDist?: DataTexture
  private thinHalf?: DataTexture
  private lineDist?: DataTexture
  private levelDrop?: DataTexture
  private bathymetry?: DataTexture
  private bathymetryMin = 0
  private correction?: DataTexture
  private correctionMax = 0

  /** heights: the preview DEM on the same grid, which the surface of the fresh water follows; spacing of the samples (m) */
  setFields(size: RasterSize, water: WaterFieldsInput, heights: Float32Array | undefined, spacing: number) {
    const { mask, sdf, toOcean, toFresh, estuary, thinDist, thinHalf, lineDist, channelEstuary, mesh } = water
    this.maskData = mask
    this.hasOcean = mask.some(m => (m & 1) !== 0)
    this.seaLevel = heights?.length === mask.length ? findSeaLevel(mask, heights) : 0
    this.disposeFields()
    // A copy: the texture also takes the flag of updateSeaReach
    this.mask = createDataTexture(mask.slice(), size, UnsignedByteType)
    if (heights) this.updateSeaReach(size, heights, heights)
    this.sdf = createDataTexture(sdf, size, FloatType)
    this.toOcean = createDataTexture(toOcean, size, FloatType)
    this.toFresh = createDataTexture(toFresh, size, FloatType)
    // d_m on water samples and d_c on land samples in one texture (each field holds NO_SHORE_M on the other kind;
    // the fragment shaders are at the limit of 16 textures)
    this.estuary = createDataTexture(estuary.map((v, i) => Math.min(v, channelEstuary[i]!)), size, FloatType)
    this.thinDist = createDataTexture(thinDist, size, FloatType)
    this.thinHalf = createDataTexture(thinHalf, size, FloatType)
    this.lineData = lineDist
    this.spacing = spacing
    this.lineDist = createDataTexture(lineDist, size, FloatType)
    this.addThinEdge()
    // Made by the fetch worker with the same preview DEM; here only when the fields come without it
    const surface = water.surface ?? prepareWaterSurface(size, { mask, sdf, mesh }, heights, spacing)
    this.levelDrop = surface.levelDrop && createDataTexture(surface.levelDrop, size, FloatType)
    this.geometry?.dispose()
    this.geometry = createWaterGeometry(surface.mesh)
    this.shoreGeometry?.dispose()
    this.shoreGeometry = surface.shore && createShoreGeometry(surface.shore)
  }

  /** The channels of the water lines are cut */
  get waterLinesOn() {
    return this.waterLines.on && !!this.stage && !!this.lineDist
  }

  /** The channels of the thin water are cut */
  get thinWaterOn() {
    return this.thinWater && !!this.stage && !!this.thinDist
  }

  /** The edge of the thin water into the texture of the water lines (the shaders are at the limit of 16), only when it is first needed: it doubles the texture */
  private addThinEdge() {
    const { thinDist, thinHalf, lineDist, lineData } = this
    if (!this.thinWater || this.thinEdge || !thinDist || !thinHalf || !lineDist || !lineData) return
    const size = { width: thinDist.image.width, height: thinDist.image.height }
    this.thinEdge = thinWaterEdge(size, thinDist.image.data as Float32Array, thinHalf.image.data as Float32Array, this.spacing)
    lineDist.dispose()
    this.lineDist = createPairTexture(lineData, this.thinEdge, size)
  }

  /** Surface in the channels that are cut now, as wide as the widest line; undefined without any. The same object until they change */
  channelGeometry() {
    const { lineData, thinEdge, spacing } = this
    const lines = this.waterLinesOn
    const thin = this.thinWaterOn
    const key = `${lines} ${thin}`
    if (!lineData || !this.lineDist || (!lines && !thin)) return undefined
    if (this.channels?.for !== key) {
      this.channels?.geometry?.dispose()
      const reach = Math.max(LINE_CORE_PX * spacing, MAX_LINE_WIDTH_M / 2) + LINE_FALLOFF_PX * spacing
      const near = (i: number) => (lines && lineData[i]! <= reach) || (thin && !!thinEdge && thinEdge[i]! <= THIN_SLOPE_PX * spacing)
      this.channels = { for: key, geometry: createLineGeometry(this.lineDist.image, near) }
    }
    return this.channels.geometry
  }

  /**
   * Mark the land the sea gets to at these heights. The preview DEM at first, then the final heights at every read-back
   * (TerrainView.readFinalHeights): an offset of the land next to the water may lift ground out of the sea or shut it off.
   * source: the preview DEM, whose low land stays dry
   */
  updateSeaReach(size: RasterSize, heights: Float32Array, source: Float32Array) {
    const t = this.mask
    if (!this.hasOcean || !t || !this.maskData || !sameSize(t.image, size) || heights.length !== this.maskData.length || source.length !== heights.length) return
    markSeaReach(size, this.maskData, heights, source, this.seaLevel, t.image.data as Uint8Array)
    t.needsUpdate = true
  }

  /** The type mask with the flag of updateSeaReach; undefined without water fields */
  get typesWithReach() {
    return this.mask?.image.data as Uint8Array | undefined
  }

  /** The water lines while their channels are cut (landShares.ts) */
  get shownLines() {
    return this.waterLinesOn ? { dist: this.lineData!, width: this.waterLines.width } : undefined
  }

  clearFields() {
    this.maskData = undefined
    this.hasOcean = false
    this.seaLevel = 0
    this.disposeFields()
    this.geometry?.dispose()
    this.geometry = undefined
    this.shoreGeometry?.dispose()
    this.shoreGeometry = undefined
  }

  private disposeFields() {
    for (const t of [this.mask, this.sdf, this.toOcean, this.toFresh, this.estuary, this.thinDist, this.thinHalf, this.lineDist, this.levelDrop]) t?.dispose()
    this.channels?.geometry?.dispose()
    this.channels = undefined
    this.lineData = this.thinEdge = undefined
    this.mask = this.sdf = this.toOcean = this.toFresh = this.estuary = this.thinDist = this.thinHalf = this.lineDist = this.levelDrop = undefined
  }

  /** Seabed on the sample grid (ADR 0006); null removes it */
  setBathymetry(size: RasterSize, values: Float32Array | null) {
    this.bathymetry?.dispose()
    this.bathymetry = values ? createDataTexture(values, size, FloatType) : undefined
    let min = 0
    if (values) for (let i = 0; i < values.length; i++) if (values[i]! < min) min = values[i]!
    this.bathymetryMin = min
  }

  /**
   * Area depth correction on the sample grid (ADR 0007); null removes it. Kept by reference. Called on every frame
   * while a depth point is dragged: a texture of the same size takes the new data (uploaded into its storage) instead
   * of a new texture being allocated on the GPU
   */
  setDepthCorrection(size: RasterSize, values: Float32Array | null) {
    const t = this.correction
    if (values && t && sameSize(t.image, size)) {
      t.image.data = values
      t.needsUpdate = true
    } else {
      t?.dispose()
      this.correction = values ? createDataTexture(values, size, FloatType) : undefined
    }
    let max = 0
    if (values) for (let i = 0; i < values.length; i++) if (values[i]! > max) max = values[i]!
    this.correctionMax = max
  }

  /** Water stages; null turns them off */
  setStage(params: WaterStageParams | null) {
    this.stage = params
    if (params) {
      this.profileData.set(profileTable(params.ocean, params.fresh))
      this.profileTexture.needsUpdate = true
    }
  }

  setThinWater(on: boolean) {
    this.thinWater = on
    this.addThinEdge()
  }

  setWaterLines(on: boolean, width: number) {
    this.waterLines = { on, width }
  }

  setUseBathymetry(use: boolean) {
    this.useBathymetry = use
  }

  setCorrectionShade(on: boolean) {
    this.correctionShade = on
  }

  setDisplay(showWater: boolean, showDistance: boolean) {
    this.showWater = showWater
    this.showDistance = showDistance
  }

  /** Water data for the effect stages (land only, shore fade of the noise); null until the water arrives */
  effectWater() {
    return this.mask && this.sdf ? { mask: this.mask, sdf: this.sdf } : null
  }

  /** The water surface shades by the correction (the correction editing screen) */
  get correctionShadeOn() {
    return this.correctionShade && !!this.correction
  }

  /**
   * The water uniforms of a terrain material, and an estimated color range: the height range of the terrain extended
   * down to the carved bottom and up by a positive land offset; a negative land offset lowers the land colors' start.
   * TerrainView replaces the range with the read-back final range once it is known
   */
  applyTo(u: TerrainUniforms, heightRange: { min: number, max: number }, landMin: number) {
    const has = !!this.mask
    u.uWaterMask.value = this.mask ?? this.emptyMask
    u.uSdf.value = this.sdf ?? this.emptySdf
    u.uHasWater.value = has && !!this.sdf && !!this.toOcean
    u.uHasOcean.value = has && this.hasOcean
    u.uSeaLevel.value = this.seaLevel
    u.uShowWater.value = has && this.showWater
    u.uShowDistance.value = has && this.showDistance
    u.uToOcean.value = this.toOcean ?? this.emptySdf
    u.uToFresh.value = this.toFresh ?? this.emptySdf
    u.uEstuary.value = this.estuary ?? this.emptySdf
    u.uLevelDrop.value = this.levelDrop ?? this.emptyZero
    u.uThinDist.value = this.thinDist ?? this.emptySdf
    u.uThinHalf.value = this.thinHalf ?? this.emptySdf
    u.uThinWater.value = this.thinWaterOn
    u.uLineDist.value = this.lineDist ?? this.emptySdf
    u.uWaterLines.value = this.waterLinesOn
    u.uLineWidth.value = this.waterLines.width
    const st = this.stage
    u.uWaterStage.value = has && !!st
    const bathy = !!this.bathymetry && this.useBathymetry
    u.uBathymetry.value = this.bathymetry ?? this.emptySdf
    u.uUseBathymetry.value = bathy
    u.uCorrection.value = this.correction ?? this.emptySdf
    u.uUseCorrection.value = !!this.correction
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
    const carve = has && st ? Math.max(bathy ? this.seaLevel - this.bathymetryMin : 0, st.depthOcean, st.depthFresh) + this.correctionMax : 0
    u.uMinHeight.value = heightRange.min - carve
    u.uMaxHeight.value = heightRange.max + (has && st ? Math.max(st.landOffset, 0) : 0)
    // A negative land offset lowers the land next to the water
    u.uLandMin.value = landMin + (has && st ? Math.min(st.landOffset, 0) : 0)
  }

  dispose() {
    this.disposeFields()
    this.geometry?.dispose()
    this.shoreGeometry?.dispose()
    this.bathymetry?.dispose()
    this.correction?.dispose()
    this.profileTexture.dispose()
    this.emptyMask.dispose()
    this.emptySdf.dispose()
    this.emptyZero.dispose()
  }
}
