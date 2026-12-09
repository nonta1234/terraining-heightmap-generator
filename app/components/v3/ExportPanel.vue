<script setup lang="ts">
// Download tab panel, heightmap (ADR 0013, structure.md §2.5): what the DL makes (from the last Preview), the height
// conversion (Ver2's, ADR 0015 §7), the format, Download / Cancel, the progress per chunk and the files to save.
// Then the map image and the OSM data (ADR 0016)
import type { HeightCalcType } from '~/types/types'
import { encodeFit } from '~/core/dl/encode'
import { encodeSettingsOf } from '~/composables/useDownloadSession'
import { MANY_REQUESTS, MAX_IMAGE, MAX_IMAGES, ZOOM_RANGE, type SizingMode } from '~/core/mapImage/plan'
import { MAP_IMAGE_STYLES, SOURCE_LABEL } from '~/core/mapImage/styles'

const session = usePreviewSession()
const dl = useDownloadSession()
const mi = useMapImageSession()
const osm = useOsmSession()
const mapbox = useMapbox()
const s = computed(() => mapbox.value.settings)

const snap = computed(() => session.snapshot.value)
// Pixel spacing as on the Map tab: vertex sampling spans resolution - 1 intervals, cell-center (CS2) resolution
const metersPerPixel = computed(() => {
  const p = snap.value
  if (!p) return 0
  const intervals = p.sampling === 'vertex' ? p.outputResolution - 1 : p.outputResolution
  return intervals > 0 ? p.sizeKm * 1000 / intervals : 0
})
const st = usePipelineStages()
/** Why a download cannot start from the last Preview (none before the first one: the sections say so already) */
const previewBlock = computed(() => {
  if (!snap.value || session.previewDone.value) return ''
  return session.busy.value ? 'Wait for the preview to finish.' : 'The last Preview did not finish. Press Preview on the Map tab.'
})
const presetName = computed(() => snap.value ? mapSpec[snap.value.gridType].name : '')
const oversamplingLabel = computed(() => {
  const steps = snap.value?.oversampling.steps ?? 0
  return steps > 0 ? `x${2 ** steps}` : 'Off'
})

// Height conversion: the Ver2 settings keys. Two modes (user decision 2026-12-07): Trim (Ver2 manual: the height scale
// as set, what goes over 65535 is cut off; the default) and Normalize (Ver2 maximize: base level to the highest point
// fitted to the elevation scale, shrunk or stretched). Ver2's Limit is shown and run as Trim. No height ratio
type ScaleMode = Extract<HeightCalcType, 'manual' | 'maximize'>
const modeOptions: { value: ScaleMode, label: string }[] = [
  { value: 'manual', label: 'Trim' },
  { value: 'maximize', label: 'Normalize' },
]
const scaleMode = computed<ScaleMode>({
  get: () => s.value.type === 'maximize' ? 'maximize' : 'manual',
  set: (v) => {
    s.value.type = v
  },
})
/** CS1: the game fixes the elevation scale */
const elevationFixed = computed(() => s.value.gridInfo === 'cs1')
const scaleDisabled = computed(() => s.value.type === 'maximize')
const save = () => saveSettings(s.value)

// Heights that do not fit the 16-bit range (user decision 2026-12-07): before the DL from the preview's final heights
// (padding excluded, the header's Max / Min), after it from the DL's exact range
const m = (v: number) => `${v.toFixed(1)} m`
const fitWarnings = (range: { min: number, max: number } | undefined) => {
  if (!range) return []
  const fit = encodeFit(encodeSettingsOf(s.value), range.min, range.max)
  const out: string[] = []
  if (fit.over) out.push(`Heights above ${m(fit.over.top)} are cut off (highest point ${m(range.max)}). Lower the height scale, raise the elevation scale or use Normalize.`)
  if (fit.under) out.push(`Heights below the base level (${m(fit.under.base)}) are written as 0 (lowest point ${m(range.min)}). Lower the base level or turn on Adjust to min.`)
  return out
}
const previewWarnings = computed(() => fitWarnings(session.heightRange.value ?? undefined))
const resultWarnings = computed(() => {
  const r = dl.result.value
  return r ? fitWarnings({ min: r.min, max: r.max }) : []
})

// Progress: chunk states as squares
const CHUNK_LABEL: Record<string, string> = {
  waiting: 'Waiting',
  fetching: 'Fetching',
  processing: 'Processing',
  retrying: 'Retrying',
  done: 'Done',
  retried: 'Done after a retry',
}
const PHASE_LABEL: Record<string, string> = { chunks: 'Processing chunks', assembling: 'Assembling', encoding: 'Encoding', done: 'Finishing' }
const doneCount = computed(() => dl.progress.value?.chunks.filter(c => c === 'done' || c === 'retried').length ?? 0)

const formatRange = (v: number) => v.toFixed(1)
/** Time as number / unit pairs, so the units get the dimmed unit style */
const timeParts = (ms: number): { value: string, unit: string }[] => ms < 60_000
  ? [{ value: (ms / 1000).toFixed(1), unit: 's' }]
  : [{ value: String(Math.floor(ms / 60_000)), unit: 'min' }, { value: String(Math.round(ms % 60_000 / 1000)), unit: 's' }]
const formatSize = (bytes: number) => bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`
const saveError = ref('')
const onSave = async (f: Parameters<typeof dl.save>[0]) => {
  saveError.value = ''
  try {
    await dl.save(f)
  } catch (e) {
    saveError.value = `Save failed: ${(e as Error).message}`
  }
}

/** No undo: the DL would have to run again (as the project's import and reset, it asks first) */
const confirmDiscard = (name: string) => confirmDialog({
  title: 'Discard the file?',
  message: `${name} is not saved yet; getting it back needs another download.`,
  confirmLabel: 'Discard',
})
/** A new run replaces the files of the last one: ask when some are not saved yet */
const confirmReplace = (names: string[]) => names.length === 0 || confirmDialog({
  title: names.length > 1 ? 'Replace the unsaved files?' : 'Replace the unsaved file?',
  message: `${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} not saved yet. A new download discards ${names.length > 1 ? 'them' : 'it'}.`,
  confirmLabel: 'Download',
})
const onStart = async () => {
  if (await confirmReplace(dl.unsaved.value.map(f => f.name))) void dl.start()
}
const onMiStart = async () => {
  const f = mi.unsaved.value
  if (await confirmReplace(f ? [f.name] : [])) void mi.start()
}
const onOsmStart = async () => {
  const f = osm.unsaved.value
  if (await confirmReplace(f ? [f.name] : [])) void osm.start()
}

/** A saved file goes without asking */
const onDiscard = async (f: Parameters<typeof dl.discard>[0]) => {
  if (!f.saved && !await confirmDiscard(f.name)) return
  await dl.discard(f)
}

// Map image (ADR 0016)
const sourceOptions = computed(() => mi.sources.value.map(id => ({ value: id, label: SOURCE_LABEL[id] })))
const styleOptions = computed(() => MAP_IMAGE_STYLES[mi.source.value].map(x => ({ value: x.id, label: x.label })))
const sizingModes: { value: SizingMode, label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'custom', label: 'Custom' },
]
const miDoneCount = computed(() => mi.progress.value?.tiles.filter(c => c === 'done' || c === 'retried').length ?? 0)
const miTotal = computed(() => mi.progress.value?.tiles.filter(c => c !== 'skipped').length ?? 0)
const onMiSave = async () => {
  const f = mi.result.value
  if (!f) return
  saveError.value = ''
  try {
    await mi.save(f)
  } catch (e) {
    saveError.value = `Save failed: ${(e as Error).message}`
  }
}
const onMiDiscard = async () => {
  const f = mi.result.value
  // The result may have been replaced while the dialog was open
  if (f && (f.saved || await confirmDiscard(f.name)) && mi.result.value === f) mi.discard()
}

// OSM data (ADR 0016)
const OSM_PHASE: Record<string, string> = { querying: 'Querying Overpass', waiting: 'Overpass is busy, waiting', writing: 'Fitting to the heightmap' }
const onOsmSave = async () => {
  const f = osm.result.value
  if (!f) return
  saveError.value = ''
  try {
    await osm.save(f)
  } catch (e) {
    saveError.value = `Save failed: ${(e as Error).message}`
  }
}
const onOsmDiscard = async () => {
  const f = osm.result.value
  if (f && (f.saved || await confirmDiscard(f.name)) && osm.result.value === f) osm.discard()
}

const RECHECK_ICON = 'M19 12a7 7 0 1 1-2.05-4.95M19 5v4h-4'
const TRASH = 'M5 7h14M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3'
const SAVE_ICON = 'M12 4v11M7 10l5 5 5-5M5 20h14'
</script>

<template>
  <div class="export-panel">
    <!-- What the DL makes: the last Preview -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="cropSquare" />Output<HelpTip label="Output">What the downloads are made from: the area of the last Preview, at the output resolution. Change the area on the Map tab and press Preview to download another one.</HelpTip></h2>
      </div>
      <div v-if="snap" class="rows">
        <div class="row">
          <span class="label">Preset</span>
          <span class="control readout">{{ presetName }}</span>
        </div>
        <div class="row">
          <span class="label">Resolution</span>
          <span class="control readout num">{{ snap.outputResolution }}<span class="unit">px</span></span>
        </div>
        <div class="row">
          <span class="label">Distance per pixel</span>
          <span class="control readout num">{{ metersPerPixel.toFixed(2) }}<span class="unit">m/px</span></span>
        </div>
        <div class="row">
          <span class="label">Oversampling</span>
          <span class="control readout">{{ oversamplingLabel }}</span>
        </div>
      </div>
      <p v-else class="hint notice-card">Press Preview on the Map tab first.</p>
      <p v-if="session.previewOutdated.value" class="hint notice-card">{{ session.changesText.value }}: the download uses the last preview until you press Preview on the Map tab.</p>
    </div>

    <!-- Height conversion (ADR 0015 §7) -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="height" />Height conversion<HelpTip label="Height conversion">How heights become the 16-bit values of the file. Elevation scale: the height of the full 0–65535 range in the game (fixed for CS1). Base level: the height written as 0, or Adjust to min to use the lowest point. Scale mode: Trim multiplies the heights by the height scale and cuts off what goes over the top; Normalize fits the heights from the base level to the highest point into the elevation scale, shrinking or stretching them (the height scale is not used).</HelpTip></h2>
      </div>
      <div class="rows">
        <div class="row">
          <label class="label" for="v3-elev-scale">Elevation scale</label>
          <NumberInput v-model="mapbox.settings.elevationScale" input-id="v3-elev-scale" class="control field" :min="0" :max="100000" :step="0.001" unit="m" :disabled="elevationFixed" @change="save" />
        </div>
        <div class="row">
          <label class="label" for="v3-base-level">Base level</label>
          <NumberInput v-model="mapbox.settings.baseLevel" input-id="v3-base-level" class="control field" :min="-9999" :max="9999" :step="0.1" unit="m" :disabled="mapbox.settings.adjToMin" @change="save" />
        </div>
        <div class="row">
          <label class="label" for="v3-adj-min">Adjust to min</label>
          <ToggleSwitch v-model="mapbox.settings.adjToMin" name="v3-adj-min" class="control switch" @update:model-value="save" />
        </div>
        <label class="row" for="v3-height-type">
          <span class="label">Scale mode</span>
          <SelectMenu id="v3-height-type" v-model="scaleMode" class="control" :options="modeOptions" @change="save" />
        </label>
        <div class="row">
          <label class="label" for="v3-vert-scale">Height scale</label>
          <NumberInput v-model="mapbox.settings.vertScale" input-id="v3-vert-scale" class="control field" :min="0" :max="100" :step="0.001" unit="×" :disabled="scaleDisabled" @change="save" />
        </div>
      </div>
      <div v-if="previewWarnings.length" class="warnings notice-card" role="status">
        <p v-for="w in previewWarnings" :key="w" class="warning">{{ w }}</p>
        <p class="hint">Estimated from the preview; the download may differ slightly.</p>
      </div>
    </div>

    <!-- Heightmap: format, Download, progress and result -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="landscape" />Heightmap<HelpTip label="Heightmap">The heightmap of the last Preview, with every Modify stage that is on. CS2 makes two files: the playable map and the world map around it. The download is made in chunks, fetched and processed in the background; the preview stays usable meanwhile, but changes made now do not affect the running download. Keep the tab open until it ends. Each file is then saved with Save, under a name from the center and the rotation (you can change it). The files stay until the next download.</HelpTip></h2>
      </div>
      <div class="rows">
        <div class="row">
          <span id="v3-format-label" class="label">Format</span>
          <div class="control segmented" role="group" aria-labelledby="v3-format-label">
            <button type="button" :aria-pressed="dl.format.value === 'raw'" :class="{ selected: dl.format.value === 'raw' }" :disabled="dl.running.value" @click="dl.format.value = 'raw'">RAW</button>
            <button type="button" :aria-pressed="dl.format.value === 'png'" :class="{ selected: dl.format.value === 'png' }" :disabled="dl.running.value" @click="dl.format.value = 'png'">PNG</button>
          </div>
        </div>
      </div>
      <!-- The erosion is on but its preview is out of date: the download still applies it, so the file differs from what
           is shown until Update is pressed -->
      <p v-if="snap && st.erosionStale.value" class="hint notice-card" role="status">The preview does not show the erosion yet (Update on the Modify tab); the download applies it.</p>
      <!-- Disabled while a Preview runs or after one that was cancelled / failed: say why -->
      <p v-if="previewBlock && !dl.running.value" id="v3-download-block" class="hint notice-card" role="status">{{ previewBlock }}</p>
      <button
        type="button"
        class="main-button"
        :aria-describedby="previewBlock && !dl.running.value ? 'v3-download-block' : undefined"
        :disabled="!dl.running.value && !dl.canStart.value"
        @click="dl.running.value ? dl.cancel() : onStart()"
      >
        {{ dl.running.value ? 'Cancel' : 'Download' }}
      </button>

      <!-- Progress -->
      <div v-if="dl.running.value && dl.progress.value" class="progress" role="status">
        <p class="progress-text">
          {{ PHASE_LABEL[dl.progress.value.phase] }}<template v-if="dl.progress.value.output">: {{ dl.progress.value.output }}</template>
          <span class="count num">{{ doneCount }} / {{ dl.progress.value.chunks.length }}</span>
        </p>
        <div class="chunks" :style="{ gridTemplateColumns: `repeat(${dl.progress.value.cols}, 1fr)` }" aria-hidden="true">
          <span v-for="(c, i) in dl.progress.value.chunks" :key="i" class="chunk" :class="c" :title="CHUNK_LABEL[c]"></span>
        </div>
        <p v-if="dl.progress.value.step" class="hint">{{ dl.progress.value.step }}</p>
      </div>
      <p v-else-if="dl.running.value" class="hint" role="status">Starting…</p>

      <!-- Result -->
      <div v-if="dl.result.value && !dl.running.value" class="result">
        <ul class="files">
          <li v-for="f in dl.result.value.files" :key="f.name" class="file">
            <span class="file-name">{{ f.name }}<span class="file-size">{{ formatSize(f.file.size) }}</span></span>
            <button type="button" class="tonal-button" @click="onSave(f)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="SAVE_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
              Save
            </button>
            <button type="button" class="icon-button" :title="`Discard ${f.name}`" :aria-label="`Discard ${f.name}`" @click="onDiscard(f)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="TRASH" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </li>
        </ul>
        <div class="rows">
          <div class="row">
            <span class="label">Heights</span>
            <span class="control readout num">{{ formatRange(dl.result.value.min) }} – {{ formatRange(dl.result.value.max) }}<span class="unit">m</span></span>
          </div>
          <div class="row">
            <span class="label">Time</span>
            <span class="control readout num"><template v-for="(t, i) in timeParts(dl.result.value.ms.total)" :key="t.unit"><template v-if="i"> </template>{{ t.value }}<span class="unit">{{ t.unit }}</span></template><template v-if="dl.result.value.retries">, {{ dl.result.value.retries }} retried</template></span>
          </div>
        </div>
        <div v-if="resultWarnings.length" class="warnings notice-card" role="status">
          <p v-for="w in resultWarnings" :key="w" class="warning">{{ w }}</p>
        </div>
        <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
      </div>
      <p v-if="dl.error.value" class="error" role="alert">{{ dl.error.value }}</p>
    </div>

    <!-- Map image (ADR 0016) -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="map" />Map image<HelpTip label="Map image">A map image of the last Preview's area, made from tiles of the static map APIs. Both work with any rotation: Mapbox turns the map and keeps the labels level; MapTiler's map is turned here, labels included. MapTiler uses static maps with a paid plan (each image counts as 15 requests) and map tiles with the free plan (one request per tile); the key is checked once when you choose MapTiler. Auto picks the zoom and the size that fit one tile; set Zoom or Image size to Custom for more detail (more tiles, more requests). MapTiler counts each tile as 15 requests. For CS2, Full area takes the world map instead of the playable area.</HelpTip></h2>
      </div>
      <template v-if="mi.snap.value">
        <p v-if="mi.blocked.value" class="hint notice-card">{{ mi.blocked.value }}</p>
        <template v-else>
          <div class="rows">
            <label class="row" for="v3-mi-source">
              <span class="label">Source</span>
              <SelectMenu v-if="sourceOptions.length > 1" id="v3-mi-source" v-model="mi.source.value" class="control" :options="sourceOptions" />
              <span v-else class="control readout">{{ SOURCE_LABEL[mi.source.value] }}</span>
            </label>
            <div v-if="mi.source.value === 'maptiler'" class="row">
              <span class="label">Method</span>
              <div class="control with-action">
                <span class="readout method">
                  <template v-if="mi.mtAccess.value === 'static'">Static maps<span class="unit">paid plan</span></template>
                  <template v-else-if="mi.mtAccess.value === 'tiles'">Map tiles<span class="unit">free plan</span></template>
                  <template v-else-if="mi.mtAccess.value === 'error'">Not checked</template>
                  <template v-else>Checking…</template>
                </span>
                <button type="button" class="icon-button" title="Check the key again (after a change of plan)" aria-label="Check the MapTiler key again" :disabled="mi.running.value || mi.mtAccess.value === 'checking'" @click="mi.recheckAccess()">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RECHECK_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
                </button>
              </div>
            </div>
            <label class="row" for="v3-mi-style">
              <span class="label">Style</span>
              <SelectMenu id="v3-mi-style" v-model="mi.style.value" class="control" :options="styleOptions" />
            </label>
            <div class="row">
              <span class="label">Zoom</span>
              <div class="control segmented" role="group" aria-label="Zoom mode">
                <button v-for="o in sizingModes" :key="o.value" type="button" :aria-pressed="mi.zoomMode.value === o.value" :class="{ selected: mi.zoomMode.value === o.value }" :disabled="mi.running.value" @click="mi.zoomMode.value = o.value">{{ o.label }}</button>
              </div>
            </div>
            <div class="row">
              <label class="label" for="v3-mi-zoom">Zoom level</label>
              <NumberInput v-model="mi.zoom.value" input-id="v3-mi-zoom" class="control field" :min="ZOOM_RANGE.min" :max="ZOOM_RANGE.max" :step="0.01" :disabled="mi.zoomMode.value === 'auto' || mi.running.value" />
            </div>
            <div class="row">
              <span class="label">Image size</span>
              <div class="control segmented" role="group" aria-label="Image size mode">
                <button v-for="o in sizingModes" :key="o.value" type="button" :aria-pressed="mi.sizeMode.value === o.value" :class="{ selected: mi.sizeMode.value === o.value }" :disabled="mi.running.value" @click="mi.sizeMode.value = o.value">{{ o.label }}</button>
              </div>
            </div>
            <div class="row">
              <label class="label" for="v3-mi-size">Size</label>
              <NumberInput v-model="mi.size.value" input-id="v3-mi-size" class="control field" :min="1" :max="MAX_IMAGE" :step="1" unit="px" :disabled="mi.sizeMode.value === 'auto' || mi.running.value" />
            </div>
            <div v-if="mi.cs2.value" class="row">
              <label class="label" for="v3-mi-full">Full area</label>
              <ToggleSwitch v-model="mi.fullArea.value" name="v3-mi-full" class="control switch" />
            </div>
            <div v-if="mi.plan.value" class="row">
              <span class="label">Requests</span>
              <span class="control readout num">{{ mi.requests.value.toLocaleString('en-US') }}<span v-if="mi.perImage.value > 1" class="unit">({{ mi.plan.value.images }} {{ mi.plan.value.images === 1 ? 'image' : 'images' }} × {{ mi.perImage.value }})</span><span v-else-if="mi.method.value === 'xyz'" class="unit">({{ mi.plan.value.images === 1 ? 'tile' : 'tiles' }})</span></span>
            </div>
          </div>
          <p v-if="mi.mtAccess.value === 'error' && mi.source.value === 'maptiler'" class="error">Couldn't check the MapTiler key. Check the connection and retry.</p>
          <p v-if="mi.method.value === 'xyz'" class="hint notice-card">This key's plan has no static maps, so the image is made from map tiles (one request each), with MapTiler's logo.</p>
          <p v-if="mi.localRotation.value" class="hint notice-card">MapTiler has no rotation: the map is turned here, so its labels turn with it. Use Mapbox for level labels.</p>
          <p v-if="mi.tooMany.value" class="warning notice-card">Too many tiles ({{ mi.plan.value!.images.toLocaleString('en-US') }}; at most {{ MAX_IMAGES.toLocaleString('en-US') }}). Lower the zoom.</p>
          <p v-else-if="mi.requests.value > MANY_REQUESTS" class="warning notice-card">This image takes many requests; they count toward the plan of your key. Lower the zoom or the image size to use fewer.</p>
          <p v-if="previewBlock && !mi.running.value" id="v3-mi-block" class="hint notice-card" role="status">{{ previewBlock }}</p>
          <button
            type="button"
            class="main-button"
            :aria-describedby="previewBlock && !mi.running.value ? 'v3-mi-block' : undefined"
            :disabled="!mi.running.value && !mi.canStart.value"
            @click="mi.running.value ? mi.cancel() : onMiStart()"
          >
            {{ mi.running.value ? 'Cancel' : 'Download' }}
          </button>

          <div v-if="mi.running.value && mi.progress.value" class="progress" role="status">
            <p class="progress-text">
              {{ mi.progress.value.phase === 'fetching' ? 'Fetching tiles' : 'Encoding' }}
              <span class="count num">{{ miDoneCount }} / {{ miTotal }}</span>
            </p>
            <div class="chunks" :style="{ gridTemplateColumns: `repeat(${mi.progress.value.cols}, 1fr)` }" aria-hidden="true">
              <span v-for="(c, i) in mi.progress.value.tiles" :key="i" class="chunk" :class="c" :title="CHUNK_LABEL[c]"></span>
            </div>
          </div>
          <p v-else-if="mi.running.value" class="hint" role="status">Starting…</p>

          <div v-if="mi.result.value && !mi.running.value" class="result">
            <ul class="files">
              <li class="file">
                <span class="file-name">{{ mi.result.value.name }}<span class="file-size">{{ formatSize(mi.result.value.blob.size) }}</span></span>
                <button type="button" class="tonal-button" @click="onMiSave">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="SAVE_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
                  Save
                </button>
                <button type="button" class="icon-button" :title="`Discard ${mi.result.value.name}`" :aria-label="`Discard ${mi.result.value.name}`" @click="onMiDiscard">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="TRASH" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
                </button>
              </li>
            </ul>
            <div class="rows">
              <div class="row">
                <span class="label">Image</span>
                <span class="control readout num">{{ mi.result.value.size }} × {{ mi.result.value.size }}<span class="unit">px</span></span>
              </div>
              <div class="row">
                <span class="label">Time</span>
                <span class="control readout num"><template v-for="(t, i) in timeParts(mi.result.value.ms)" :key="t.unit"><template v-if="i"> </template>{{ t.value }}<span class="unit">{{ t.unit }}</span></template><template v-if="mi.result.value.retries">, {{ mi.result.value.retries }} retried</template></span>
              </div>
            </div>
          </div>
          <p v-if="mi.error.value" class="error" role="alert">{{ mi.error.value }}</p>
        </template>
      </template>
      <p v-else class="hint notice-card">Press Preview on the Map tab first.</p>
    </div>

    <!-- OSM data (ADR 0016) -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="addRoad" />OSM data<HelpTip label="OSM data">Roads and railways of the last Preview's area from OpenStreetMap (Overpass API), for the road and rail plugins. The coordinates are moved so that the roads land on the heightmap's pixels when the file is read within its bounds; the parts outside the area are cut off. CS2: the playable area. Exclude paths leaves out footways, paths, cycleways, steps and the like.</HelpTip></h2>
      </div>
      <template v-if="osm.snap.value">
        <div class="rows">
          <div class="row">
            <span class="label">Area</span>
            <span class="control readout">{{ osm.cs2.value ? 'Playable area' : 'Whole area' }}</span>
          </div>
          <div class="row">
            <label class="label" for="v3-osm-paths">Exclude paths</label>
            <ToggleSwitch v-model="osm.excludePaths.value" name="v3-osm-paths" class="control switch" />
          </div>
        </div>
        <p v-if="previewBlock && !osm.running.value" id="v3-osm-block" class="hint notice-card" role="status">{{ previewBlock }}</p>
        <button
          type="button"
          class="main-button"
          :aria-describedby="previewBlock && !osm.running.value ? 'v3-osm-block' : undefined"
          :disabled="!osm.running.value && !osm.canStart.value"
          @click="osm.running.value ? osm.cancel() : onOsmStart()"
        >
          {{ osm.running.value ? 'Cancel' : 'Download' }}
        </button>

        <div v-if="osm.running.value" class="progress" role="status">
          <p class="progress-text">
            <template v-if="osm.progress.value">
              {{ OSM_PHASE[osm.progress.value.phase] }}<template v-if="osm.progress.value.phase === 'waiting' && osm.progress.value.wait"> {{ osm.progress.value.wait }}<span class="unit">s</span></template>
              <span v-if="osm.progress.value.total > 1" class="count num">{{ osm.progress.value.done }} / {{ osm.progress.value.total }}</span>
            </template>
            <template v-else>Starting…</template>
          </p>
        </div>

        <div v-if="osm.result.value && !osm.running.value" class="result">
          <ul class="files">
            <li class="file">
              <span class="file-name">{{ osm.result.value.name }}<span class="file-size">{{ formatSize(osm.result.value.blob.size) }}</span></span>
              <button type="button" class="tonal-button" @click="onOsmSave">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="SAVE_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
                Save
              </button>
              <button type="button" class="icon-button" :title="`Discard ${osm.result.value.name}`" :aria-label="`Discard ${osm.result.value.name}`" @click="onOsmDiscard">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="TRASH" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
              </button>
            </li>
          </ul>
          <div class="rows">
            <div class="row">
              <span class="label">Ways</span>
              <span class="control readout num">{{ osm.result.value.ways.toLocaleString('en-US') }}</span>
            </div>
            <div class="row">
              <span class="label">Nodes</span>
              <span class="control readout num">{{ osm.result.value.nodes.toLocaleString('en-US') }}</span>
            </div>
            <div class="row">
              <span class="label">Time</span>
              <span class="control readout num"><template v-for="(t, i) in timeParts(osm.result.value.ms)" :key="t.unit"><template v-if="i"> </template>{{ t.value }}<span class="unit">{{ t.unit }}</span></template></span>
            </div>
          </div>
          <p v-if="osm.result.value.ways === 0" class="hint notice-card">No roads or railways in this area.</p>
        </div>
        <p v-if="osm.error.value" class="error" role="alert">{{ osm.error.value }}</p>
        <p class="hint">Data © OpenStreetMap contributors, ODbL.</p>
      </template>
      <p v-else class="hint notice-card">Press Preview on the Map tab first.</p>
    </div>
  </div>
</template>

<style lang="scss" scoped>
@use "@/assets/scss/v3-panel" as panel;

@include panel.controls;
@include panel.sections;

.export-panel {
  display: flex;
  flex-direction: column;
  gap: 2rem;
}

// Same label width as the other panels
.rows {
  grid-template-columns: 6.5rem minmax(0, 1fr);
}

// MapTiler method on one line, the check button at the end
.method {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
}

// The main action, as Preview on the Map tab
.main-button {
  margin-top: .5rem;
  padding: .625rem 1.5rem;
  border: none;
  border-radius: 9999px;
  background-color: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
  font: inherit;
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;

  &:disabled {
    color: color-mix(in srgb, var(--md-sys-color-on-surface) 38%, transparent);
    background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 12%, transparent);
    cursor: default;
  }
}

.segmented button:disabled {
  color: color-mix(in srgb, var(--md-sys-color-on-surface) 38%, transparent);
  cursor: default;
}

// The progress and the result sit 1.5rem under the Download button (1rem over the section gap), as Reset under
// Export / Import in Settings (user decision 2026-12-07)
.progress,
.result {
  margin-top: 1rem;
}

.progress {
  display: flex;
  flex-direction: column;
  gap: .5rem;
}

.progress-text {
  display: flex;
  justify-content: space-between;
  margin: 0;
  color: var(--md-sys-color-on-surface);
}

.count {
  color: var(--md-sys-color-on-surface-variant);
}

// One square per chunk, in the order of the area
.chunks {
  display: grid;
  gap: 3px;
}

.chunk {
  aspect-ratio: 1;
  border-radius: 3px;
  background: var(--md-sys-color-surface-container-highest);

  &.fetching {
    background: color-mix(in srgb, var(--md-sys-color-primary) 45%, transparent);
  }

  &.processing {
    background: var(--md-sys-color-primary);
  }

  &.retrying {
    background: var(--md-custom-color-edit);
  }

  &.done {
    background: var(--md-sys-color-secondary);
  }

  &.retried {
    background: color-mix(in srgb, var(--md-custom-color-edit) 60%, var(--md-sys-color-secondary));
  }

  // Map image: a corner outside the rotated area, not fetched
  &.skipped {
    background: transparent;
  }
}

.result {
  display: flex;
  flex-direction: column;
  gap: .75rem;
}

.files {
  display: flex;
  flex-direction: column;
  gap: .5rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.file {
  display: flex;
  align-items: center;
  gap: .5rem;
}

.file-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--md-sys-color-on-surface);
}

.file-size {
  margin-left: .5em;
  color: var(--md-sys-color-on-surface-variant);
}

.tonal-button {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: .5rem;
  padding: 0 1rem;

  svg {
    width: 1.125rem;
    height: 1.125rem;
  }
}

// Heights cut off by the 16-bit range: the edit color, as the Map tab's warnings
.warnings {
  display: flex;
  flex-direction: column;
  gap: .25rem;
}

.warning {
  margin: 0;
  color: var(--md-custom-color-edit);
}

.error {
  margin: 0;
  color: var(--md-sys-color-error);
}
</style>
