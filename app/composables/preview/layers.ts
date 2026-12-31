// Data layers of the Preview handed to the viewer: the preview DEM, the water, the seabed and its detail, and the water
// and seabed of the running Preview that came before its terrain. The pipeline stages reach the viewer through
// bindStages here. The order of a run (when to save, reset and put back) stays with the session.

import { buildSeabedDetail } from '~/core/clients/fetchClient'
import { applySeabedDetail, seabedDetailNeed, seabedDetailOnGrid } from '~/core/water/seabedDetail'
import { innerRange } from '~/core/grid/range'
import { fetchedLandShares } from '~/core/preview/landShares'
import type { TerrainView } from '~/core/preview/TerrainView'
import { isCancelled } from '~/core/fetch/scheduler'
import { bathymetrySourceOf } from '~/core/sources/definitions'
import { bindStages, seabedDetailWeights, stagesOnDem, stagesOnWater } from '../usePipelineStages'
import { correctionBlocked, shownWaterOptions } from '../pipeline/state'
import { seabedError, shownSnapshot } from './state'
import { getView } from './view'
import { showWater } from './display'
import { describe } from './describe'
import { levelGridOf } from '~/core/water/level'
import { sameSize } from '~/utils/areaShape'
import type { BathymetryResult, LandCoverResult, PreviewDemResult, WaterResult } from '~/types/fetch'
import type { SavedLayers } from '~/types/preview'
import type { PackedWaterLevel, SeabedDetailFields, SeabedDetailNeed, WaterLevelInput, WaterLevelOptions } from '~/types/water'

// Large arrays stay out of Vue's reactivity
let dem: PreviewDemResult | undefined
let water: WaterResult | undefined
let seabed: BathymetryResult | undefined
let landCover: LandCoverResult | undefined
/**
 * Seabed detail fields on the seabed's grid (unit weights). Each is built when first needed in this Preview (Gullies
 * or Noise other than None) and kept; `pending` marks the ones asked for
 */
const noDetail = (): SeabedDetailFields => ({ gullies: null, noise: null })
let seabedDetail = noDetail()
let seabedDetailPending: SeabedDetailNeed = { gullies: false, noise: false }
/** The seabed with the detail, rewritten when the strength changes */
let seabedShown: Float32Array | undefined
/** Water and seabed of the running Preview that came before its terrain was shown: kept for it, not shown on the
 * terrain of the last one */
let nextWater: WaterResult | undefined
let nextSeabed: BathymetryResult | undefined
let nextLandCover: LandCoverResult | undefined
/** Bumped whenever the layers are replaced (a new terrain coming, or the last one put back): a seabed detail asked for
 * older layers is dropped. Not the run id: a run that never showed its terrain leaves the layers as they were */
let layersGen = 0

/** Water layers of the preview DEM's grid, or undefined */
const waterOfDem = () => (dem && water && sameSize(water.grid, dem.grid) ? water : undefined)

// The Modify tab's stage settings reach the viewer through these
bindStages({
  view: getView,
  grid: () => dem?.grid,
  waterMask: () => waterOfDem()?.mask ?? null,
})

// The area depth correction is off while the Preview in the viewer uses Bathymetry (user decision 2026-12-12).
// Detached: lives with the module
effectScope(true).run(() => watch(() => (shownSnapshot.value?.bathymetry ?? 'none') !== 'none', (on) => {
  correctionBlocked.value = on
}, { immediate: true }))

/** Clear the water and the seabed layers of the viewer (a new grid is coming) */
const clearLayers = () => {
  const view = getView()
  view?.clearWater()
  shownWaterOptions.value = undefined
  view?.setBathymetry({ width: 1, height: 1 }, null)
  view?.setUseBathymetry(false)
  view?.setLandCover({ width: 1, height: 1 }, null)
}

/** Height of the sea (m) in the Preview shown, for its DL */
export const shownSeaLevel = () => getView()?.seaLevel ?? 0

/** Surface of the fresh water in the Preview shown, for its DL; null when its water did not come */
export const shownLevel = () => {
  const w = waterOfDem()
  return w?.level ? levelGridOf(w.level, w.grid) : null
}

/** What the surface of the water shown is worked out from; undefined without water. `of`: that water, for replaceLevel */
export const levelInput = (options: WaterLevelOptions): (WaterLevelInput & { grid: WaterResult['grid'], of: WaterResult }) | undefined => {
  const w = waterOfDem()
  return w && dem && { mask: w.mask, heights: dem.data, fields: w, thin: w, lines: w.lines, options, seaLevel: shownSeaLevel(), grid: w.grid, of: w }
}

/** Another surface for the water it was worked out from (preview/level.ts); dropped when that is not shown any more */
export const replaceLevel = (of: WaterResult, level: PackedWaterLevel) => {
  if (of !== waterOfDem()) return
  water = { ...of, level }
  getView()?.setWaterLevel(of.grid, level.data)
  shownWaterOptions.value = level.options
}

/** Lowest and highest height (m) of the fetched terrain, before the stages; undefined without one */
export const fetchedRange = () => {
  const r = dem && innerRange(dem.grid, dem.data)
  return r && Number.isFinite(r.min) ? r : undefined
}

/** Water and flat to steep land of the fetched terrain, before the stages; undefined until its water is there */
export const fetchedShares = (part?: number) => {
  const w = waterOfDem()
  return dem && w && fetchedLandShares(dem.grid, dem.data, w.mask, part)
}

/** Water layers need the preview DEM of the same grid */
export const applyWater = () => {
  const view = getView()
  const w = waterOfDem()
  if (!view || !w) return
  view.setWater(w.grid, w)
  shownWaterOptions.value = w.level?.options
  view.setWaterDisplay(showWater.value, false)
  stagesOnWater()
}

export const applySeabed = () => {
  const view = getView()
  if (!view || !dem || !seabed || !sameSize(seabed.grid, dem.grid)) return
  const weights = seabedDetailWeights.value
  const need = seabedDetailNeed(weights)
  const missing = {
    gullies: need.gullies && !seabedDetail.gullies && !seabedDetailPending.gullies,
    noise: need.noise && !seabedDetail.noise && !seabedDetailPending.noise,
  }
  if (missing.gullies || missing.noise) requestSeabedDetail(missing)
  const ready = (need.gullies && seabedDetail.gullies) || (need.noise && seabedDetail.noise)
  const data = ready
    ? (seabedShown = applySeabedDetail(seabed.data, seabedDetail, weights, seabedShown?.length === seabed.data.length ? seabedShown : undefined))
    : seabed.data
  view.setBathymetry(seabed.grid, data)
  view.setUseBathymetry(true)
}

/** Land cover of the preview DEM's grid (realistic colors) */
export const applyLandCover = () => {
  const view = getView()
  if (!view || !dem || !landCover || !sameSize(landCover.grid, dem.grid)) return
  view.setLandCover(landCover.grid, landCover.data, landCover.aridity, landCover.wet)
}

/** Seabed detail (ADR 0006 §2): built in the worker over the map range, then upsampled to the seabed's grid */
const requestSeabedDetail = (need: SeabedDetailNeed) => {
  const p = shownSnapshot.value
  const source = p && bathymetrySourceOf(p.bathymetry)
  if (!seabed || !source) return
  const gen = layersGen
  const grid = seabed.grid
  const keys = useApiKeys()
  const settle = () => {
    if (need.gullies) seabedDetailPending.gullies = false
    if (need.noise) seabedDetailPending.noise = false
  }
  if (need.gullies) seabedDetailPending.gullies = true
  if (need.noise) seabedDetailPending.noise = true
  buildSeabedDetail({ area: { lng: p.lng, lat: p.lat, sizeKm: p.sizeKm, heightKm: p.heightKm, angle: p.angle }, source, keys: { maptiler: keys.maptiler, mapbox: keys.mapbox }, need })
    .then((r) => {
      if (gen !== layersGen) return
      settle()
      const f = seabedDetailOnGrid(r.fields, r.nodes, grid)
      seabedDetail = { gullies: f.gullies ?? seabedDetail.gullies, noise: f.noise ?? seabedDetail.noise }
      applySeabed()
    })
    .catch((e: unknown) => {
      if (gen !== layersGen) return
      settle()
      // Cancelled with the layers still shown (a new Preview or a cancelled download stops every request in flight):
      // ask again if they still need it, or the detail would stay missing until the setting changes
      if (isCancelled(e)) applySeabed()
      else seabedError.value = describe(e, 'MapTiler', 'Seabed detail')
    })
}
watch(seabedDetailWeights, () => applySeabed())

/** The terrain into the viewer, with the water and the seabed of its grid */
export const setLayersDem = (v: TerrainView, r: PreviewDemResult) => {
  dem = r
  v.setDem(r.grid, r.data)
  stagesOnDem()
  applyWater()
  applySeabed()
  applyLandCover()
}

/** Water of the running Preview: shown when its terrain is, kept for it until then */
export const receiveWater = (w: WaterResult, shown: boolean) => {
  if (!shown) {
    nextWater = w
    return
  }
  water = w
  applyWater()
}

/** Seabed of the running Preview: as receiveWater */
export const receiveSeabed = (b: BathymetryResult, shown: boolean) => {
  if (!shown) {
    nextSeabed = b
    return
  }
  seabed = b
  applySeabed()
}

/** Land cover of the running Preview: as receiveWater */
export const receiveLandCover = (c: LandCoverResult, shown: boolean) => {
  if (!shown) {
    nextLandCover = c
    return
  }
  landCover = c
  applyLandCover()
}

/** Forget the water, the seabed and the land cover kept for a terrain not shown yet */
export const dropNextLayers = () => {
  nextWater = nextSeabed = nextLandCover = undefined
}

export const saveLayers = (): SavedLayers => ({ dem, water, seabed, seabedDetail, landCover })

/**
 * The running Preview's first terrain is coming: no terrain until setLayersDem sets it, so the new water / seabed never
 * meet the last terrain meanwhile; the water and the seabed that came early join it
 */
export const startRunLayers = () => {
  dem = undefined
  water = nextWater
  seabed = nextSeabed
  landCover = nextLandCover
  nextWater = nextSeabed = nextLandCover = undefined
  layersGen++
  seabedDetail = noDetail()
  seabedDetailPending = { gullies: false, noise: false }
  seabedShown = undefined
  clearLayers()
}

/** Put saved layers back into the viewer. false when they had no terrain (a first Preview: nothing to go back to) */
export const restoreLayers = (saved: SavedLayers) => {
  dem = saved.dem
  water = saved.water
  seabed = saved.seabed
  seabedDetail = saved.seabedDetail
  landCover = saved.landCover
  layersGen++
  seabedDetailPending = { gullies: false, noise: false }
  seabedShown = undefined
  clearLayers()
  if (!dem) return false
  getView()?.setDem(dem.grid, dem.data)
  stagesOnDem()
  applyWater()
  applySeabed()
  applyLandCover()
  return true
}
