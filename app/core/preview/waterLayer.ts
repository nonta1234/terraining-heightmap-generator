/**
 * Water state of the preview (ADR 0005 / 0006 / 0007): the water fields of the last Preview as textures (type mask,
 * signed distance, distance to the ocean, the shape and the surface of the fresh water, its look), the seabed, the area depth
 * correction, the water stage settings with their profile table, the water surface geometry and the display switches.
 * It writes the water uniforms of the terrain materials; the scene meshes stay with the view
 */
import { FloatType, UnsignedByteType, type BufferGeometry, type DataTexture } from 'three'
import { findSeaLevel } from '~/core/water/seaLevel'
import { halfDepthAt, PROFILE_LUT_SIZE, profileTable } from '~/core/water/profile'
import { createDataTexture, createFilteredTexture, createProfileTexture, createQuadTexture } from './textures'
import { createFreshGeometry } from './geometry'
import { markSeaReach } from './seaReach'
import type { SceneMaterials, TerrainUniforms } from './materials'
import { sameSize } from '~/utils/areaShape'
import type { RasterSize } from '~/types/grid'
import type { WaterFieldsInput } from '~/types/preview'
import type { PackedWaterLevel, WaterStageParams } from '~/types/water'

const ONE_PX: RasterSize = { width: 1, height: 1 }

export class WaterLayer {
  /** Stand-ins while there is no water: no water anywhere, every distance far */
  readonly emptyMask = createDataTexture(new Uint8Array(1), ONE_PX, UnsignedByteType)
  readonly emptySdf = createDataTexture(new Float32Array([1e9]), ONE_PX, FloatType)
  /** Sea everywhere, away from any river mouth */
  readonly emptyLook = createFilteredTexture(new Uint8Array([0, 255, 255, 255]), ONE_PX)
  readonly profileData = new Float32Array(PROFILE_LUT_SIZE * 4)
  readonly profileTexture = createProfileTexture(this.profileData)
  /** The type mask on the CPU (for the lowest land height) */
  maskData?: Uint8Array
  /** There is sea on the grid */
  hasOcean = false
  /** Height of the sea (m; seaLevel.ts), from the preview DEM */
  seaLevel = 0
  /** The surface of the fresh water, undefined without any */
  geometry?: BufferGeometry
  stage: WaterStageParams | null = null
  showWater = true
  private showDistance = false
  private useBathymetry = true
  private correctionShade = false
  private mask?: DataTexture
  private sdf?: DataTexture
  private toOcean?: DataTexture
  private level?: DataTexture
  private look?: DataTexture
  /** Grid samples the look covers: its cells may reach beyond the grid */
  private lookSize: RasterSize = ONE_PX
  private bathymetry?: DataTexture
  private bathymetryMin = 0
  private correction?: DataTexture
  private correctionMax = 0

  /** heights: the preview DEM on the same grid */
  setFields(size: RasterSize, water: WaterFieldsInput, heights: Float32Array | undefined) {
    const { mask, sdf, toOcean } = water
    this.disposeFields()
    this.maskData = mask
    this.hasOcean = mask.some(m => (m & 1) !== 0)
    this.seaLevel = heights?.length === mask.length ? findSeaLevel(mask, heights) : 0
    // A copy: the texture also takes the flag of updateSeaReach
    this.mask = createDataTexture(mask.slice(), size, UnsignedByteType)
    if (heights) this.updateSeaReach(size, heights, heights)
    this.sdf = createDataTexture(sdf, size, FloatType)
    this.toOcean = createDataTexture(toOcean, size, FloatType)
    if (water.level) this.setLevel(size, water.level)
  }

  /** The shape and the surface of the fresh water; kept by reference */
  setLevel(size: RasterSize, { data, mesh, look }: PackedWaterLevel) {
    this.disposeLevel()
    this.level = createQuadTexture(data, size)
    this.look = createFilteredTexture(look.data, look)
    this.lookSize = { width: look.width * look.step, height: look.height * look.step }
    this.geometry = createFreshGeometry(mesh)
  }

  private disposeLevel() {
    this.level?.dispose()
    this.look?.dispose()
    this.geometry?.dispose()
    this.level = this.look = this.geometry = undefined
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

  /** The shape of the fresh water while it is carved (landShares.ts) */
  get shownFresh() {
    return this.stage && this.level ? this.level.image.data as Float32Array : undefined
  }

  /** There are water fields: the sides and the surface of the water can be drawn */
  get hasWater() {
    return !!this.mask
  }

  clearFields() {
    this.maskData = undefined
    this.hasOcean = false
    this.seaLevel = 0
    this.disposeFields()
  }

  private disposeFields() {
    for (const t of [this.mask, this.sdf, this.toOcean]) t?.dispose()
    this.mask = this.sdf = this.toOcean = undefined
    this.disposeLevel()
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
    u.uLevel.value = this.level ?? this.emptySdf
    u.uHasFresh.value = !!this.level
    const st = this.stage
    // Without the surface of the fresh water there is nothing to make the ground from
    u.uWaterStage.value = has && !!st && !!this.level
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
      u.uHalfDepthAt.value = halfDepthAt(this.profileData)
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

  /** The look of the water into the materials that draw it */
  applyLook(u: SceneMaterials['fresh2d']['uniforms']) {
    u.uLook.value = this.look ?? this.emptyLook
    u.uLookSize.value.set(this.lookSize.width, this.lookSize.height)
  }

  dispose() {
    this.disposeFields()
    this.bathymetry?.dispose()
    this.correction?.dispose()
    this.profileTexture.dispose()
    this.emptyMask.dispose()
    this.emptySdf.dispose()
    this.emptyLook.dispose()
  }
}
