// State of the Preview shared by the preview modules: the snapshots, the statuses and errors of the status bar, and
// the run ids. Module level, so it survives tab switches. Imports no other preview module.

import type { PreviewDemProgress } from '~/core/clients/fetchClient'
import type { GbsParams } from '~/core/grid/gbs'
import type { WaterwayClass } from '~/core/water/rasterize'
import type { AvailableSourceId } from '~/core/sources/definitions'
import type { ZoomCaps } from '~/core/fetch/region'
import type { Bathymetry, WaterSource } from '~/types/types'

/** Everything a Preview fixes: the area and the settings used for fetching */
export interface PreviewSnapshot {
  lng: number
  lat: number
  sizeKm: number
  angle: number
  outputResolution: number
  /** Map type of the area (preset) */
  gridType: MapType
  sampling: 'vertex' | 'cell-center'
  previewResolution: number
  sourceId: AvailableSourceId
  /** Water polygons and lines */
  waterSource: WaterSource
  /** Seabed source; none skips the request */
  bathymetry: Bathymetry
  oversampling: GbsParams
  lineClasses: WaterwayClass[]
  /** Zoom ceilings the Preview found for the area (regional zooms, ADR 0018 §4); set once it came to the end */
  zoomCaps?: ZoomCaps
  /** Zooms of its terrain (status bar); set once it came to the end */
  zoom?: PreviewZoom
}

/** Zooms of a Preview's terrain: what the grid calls for (fractional), the fetched one and the resampled one */
export interface PreviewZoom {
  effective: number
  fetched: number
  target: number
  /** With GBS Oversampling: the zoom the DL subdivides up to */
  download?: number
}

export type LoadStatus = 'idle' | 'fetching' | 'interim' | 'ready' | 'error'

// Fixed for now; these move to the Settings tab
export const LINE_CLASSES: WaterwayClass[] = ['river', 'canal', 'stream']

// A Preview replaces the last one only once it comes to the end (user decision 2026-12-10): cancelled or failed, the
// last one stays, on the stage too. Three snapshots:
// - snapshot: the last Preview that came to the end; downloads and "changed since the last preview" go by it
// - shownSnapshot: the one whose data is in the viewer (the running one once its first terrain is shown)
// - runSnapshot: the one being fetched
export const snapshot = shallowRef<PreviewSnapshot>()
export const shownSnapshot = shallowRef<PreviewSnapshot>()
export const runSnapshot = shallowRef<PreviewSnapshot>()
export const demStatus = ref<LoadStatus>('idle')
export const waterStatus = ref<LoadStatus>('idle')
export const seabedStatus = ref<LoadStatus>('idle')
export const progress = ref<PreviewDemProgress>()
export const errorMessage = ref('')
/** Why the water / seabed layer failed (shown in the status bar) */
export const waterError = ref('')
export const seabedError = ref('')

export const runIds = {
  /** Bumped by every run: results of an older run are dropped */
  run: 0,
  /** The run whose data is in the viewer (0: none) */
  shown: 0,
}

/** Nuxt composables taken in setup (usePreviewSession), not in click handlers */
export const sessionSettings: { app?: ReturnType<typeof useAppSettings> } = {}
