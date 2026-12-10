/**
 * Water state of the preview (ADR 0005 / 0006 / 0007): the water fields of the last Preview as textures (type mask,
 * signed distance, distances to the ocean / fresh water, estuary, thin water, water lines), the seabed, the area depth
 * correction, the water stage settings with their profile table, the water surface geometry and the display switches.
 * It writes the water uniforms of the terrain materials; the scene meshes stay with the view
 */
import { FloatType, UnsignedByteType, type BufferGeometry, type DataTexture } from 'three'
import type { WaterMesh } from '~/core/water/polygons'
import { PROFILE_LUT_SIZE, profileTable } from '~/core/water/profile'
import type { WaterStageFields, WaterStageParams, WaterStageSettings } from '~/core/water/stage'
import { createDataTexture, createProfileTexture } from './textures'
import { createWaterGeometry } from './geometry'
import type { TerrainUniforms } from './materials'

/** The water fields of a Preview (WaterResult without its grid and stats) */
export interface WaterFieldsInput {
  mask: Uint8Array
  sdf: Float32Array
  toOcean: Float32Array
  toFresh: Float32Array
  estuary: Float32Array
  thinDist: Float32Array
  thinHalf: Float32Array
  lineDist: Float32Array
  mesh: WaterMesh
}

const data = (t?: DataTexture) => t?.image.data as Float32Array | undefined

export class WaterLayer {
  /** Stand-ins while there is no water: no water anywhere, every distance far */
  readonly emptyMask = createDataTexture(new Uint8Array(1), 1, UnsignedByteType)
  readonly emptySdf = createDataTexture(new Float32Array([1e9]), 1, FloatType)
  readonly profileData = new Float32Array(PROFILE_LUT_SIZE * 4)
  readonly profileTexture = createProfileTexture(this.profileData)
  /** The type mask on the CPU (for the lowest land height) */
  maskData?: Uint8Array
  /** Water surface triangles, undefined without water */
  geometry?: BufferGeometry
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
  private bathymetry?: DataTexture
  private bathymetryMin = 0
  private correction?: DataTexture
  private correctionMax = 0

  setFields(side: number, water: WaterFieldsInput) {
    const { mask, sdf, toOcean, toFresh, estuary, thinDist, thinHalf, lineDist, mesh } = water
    this.maskData = mask
    this.disposeFields()
    this.mask = createDataTexture(mask, side, UnsignedByteType)
    this.sdf = createDataTexture(sdf, side, FloatType)
    this.toOcean = createDataTexture(toOcean, side, FloatType)
    this.toFresh = createDataTexture(toFresh, side, FloatType)
    this.estuary = createDataTexture(estuary, side, FloatType)
    this.thinDist = createDataTexture(thinDist, side, FloatType)
    this.thinHalf = createDataTexture(thinHalf, side, FloatType)
    this.lineDist = createDataTexture(lineDist, side, FloatType)
    this.geometry?.dispose()
    this.geometry = createWaterGeometry(mesh)
  }

  clearFields() {
    this.maskData = undefined
    this.disposeFields()
    this.geometry?.dispose()
    this.geometry = undefined
  }

  private disposeFields() {
    for (const t of [this.mask, this.sdf, this.toOcean, this.toFresh, this.estuary, this.thinDist, this.thinHalf, this.lineDist]) t?.dispose()
    this.mask = this.sdf = this.toOcean = this.toFresh = this.estuary = this.thinDist = this.thinHalf = this.lineDist = undefined
  }

  /** Seabed on the sample grid (ADR 0006); null removes it */
  setBathymetry(side: number, values: Float32Array | null) {
    this.bathymetry?.dispose()
    this.bathymetry = values ? createDataTexture(values, side, FloatType) : undefined
    let min = 0
    if (values) for (let i = 0; i < values.length; i++) if (values[i]! < min) min = values[i]!
    this.bathymetryMin = min
  }

  /**
   * Area depth correction on the sample grid (ADR 0007); null removes it. Kept by reference. Called on every frame
   * while a depth point is dragged: a texture of the same size takes the new data (uploaded into its storage) instead
   * of a new texture being allocated on the GPU
   */
  setDepthCorrection(side: number, values: Float32Array | null) {
    const t = this.correction
    if (values && t && t.image.width === side) {
      t.image.data = values
      t.needsUpdate = true
    } else {
      t?.dispose()
      this.correction = values ? createDataTexture(values, side, FloatType) : undefined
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
    u.uShowWater.value = has && this.showWater
    u.uShowDistance.value = has && this.showDistance
    u.uToOcean.value = this.toOcean ?? this.emptySdf
    u.uToFresh.value = this.toFresh ?? this.emptySdf
    u.uEstuary.value = this.estuary ?? this.emptySdf
    u.uThinDist.value = this.thinDist ?? this.emptySdf
    u.uThinHalf.value = this.thinHalf ?? this.emptySdf
    u.uThinWater.value = this.thinWater && !!this.thinDist
    u.uLineDist.value = this.lineDist ?? this.emptySdf
    u.uWaterLines.value = this.waterLines.on && !!this.lineDist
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
    const carve = has && st ? Math.max(bathy ? -this.bathymetryMin : st.depthOcean, st.depthFresh) + this.correctionMax : 0
    u.uMinHeight.value = heightRange.min - carve
    u.uMaxHeight.value = heightRange.max + (has && st ? Math.max(st.landOffset, 0) : 0)
    // A negative land offset lowers the land next to the water
    u.uLandMin.value = landMin + (has && st ? Math.min(st.landOffset, 0) : 0)
  }

  /** The water stages on the CPU (water/stage.ts) with this state, for the parity check; null without water or stages */
  cpuStage(spacing: number): { fields: WaterStageFields, settings: WaterStageSettings } | null {
    const st = this.stage
    const mask = this.mask?.image.data as Uint8Array | undefined
    const sdf = data(this.sdf)
    if (!st || !mask || !sdf) return null
    return {
      fields: {
        mask,
        sdf,
        toOcean: data(this.toOcean)!,
        toFresh: data(this.toFresh)!,
        estuary: data(this.estuary)!,
        thinDist: data(this.thinDist)!,
        thinHalf: data(this.thinHalf)!,
        lineDist: data(this.lineDist)!,
        correction: data(this.correction) ?? null,
        bathymetry: data(this.bathymetry) ?? null,
      },
      settings: {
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
      },
    }
  }

  /** Mask and signed distance on the CPU (the noise's shore fade in the parity check) */
  cpuShore(): { mask: Uint8Array, sdf: Float32Array } | null {
    const mask = this.mask?.image.data as Uint8Array | undefined
    const sdf = data(this.sdf)
    return mask && sdf ? { mask, sdf } : null
  }

  dispose() {
    this.disposeFields()
    this.geometry?.dispose()
    this.bathymetry?.dispose()
    this.correction?.dispose()
    this.profileTexture.dispose()
    this.emptyMask.dispose()
    this.emptySdf.dispose()
  }
}
