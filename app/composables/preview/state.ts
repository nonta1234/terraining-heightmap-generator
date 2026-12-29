// State of the Preview shared by the preview modules: the snapshots, the statuses and errors of the status bar, and
// the run ids. Module level, so it survives tab switches. Imports no other preview module.

import type { PreviewDemProgress, TileCount } from '~/types/fetch'
import type { LoadStatus, PreviewSnapshot } from '~/types/preview'
import type { WaterwayClass } from '~/types/water'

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
/** Tiles of the running Preview's water and seabed (none until their first report) */
export const layerTiles = ref<{ water?: TileCount, seabed?: TileCount }>({})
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
