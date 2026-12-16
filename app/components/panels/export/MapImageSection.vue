<script setup lang="ts">
// Download tab: the map image of the last Preview's area: drawn here from OpenFreeMap, or from the static map APIs
// (ADR 0016 / 0023)
import { MANY_REQUESTS, MAX_IMAGE, MAX_IMAGES, ZOOM_RANGE } from '~/core/mapImage/plan'
import { MAP_IMAGE_STYLES, SOURCE_LABEL } from '~/core/mapImage/styles'
import { countDone, DOWNLOAD_ICONS, durationParts, formatFileSize, PROGRESS_STATE_LABEL } from '~/utils/downloadFormat'
import type { SizingMode } from '~/types/mapImage'

/** Why a download cannot start while a Preview runs (ExportPanel) */
defineProps<{ previewBlock: string }>()

const mi = useMapImageSession()

// A source without its key stays in the list, disabled (as the Area panel's sources)
const sourceOptions = computed(() => mi.allSources.map(id => ({ value: id, label: SOURCE_LABEL[id], disabled: !mi.hasKey.value[id] })))
const styleOptions = computed(() => MAP_IMAGE_STYLES[mi.source.value].map(x => ({ value: x.id, label: x.label })))
const sizingModes: { value: SizingMode, label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'custom', label: 'Custom' },
]
const doneCount = computed(() => countDone(mi.progress.value?.tiles ?? []))
const total = computed(() => mi.progress.value?.tiles.filter(c => c !== 'skipped').length ?? 0)

const onStart = async () => {
  const f = mi.unsaved.value
  if (await confirmReplaceFiles(f ? [f.name] : [])) void mi.start()
}
const saveError = ref('')
const onSave = async () => {
  const f = mi.result.value
  if (!f) return
  saveError.value = ''
  try {
    await mi.save(f)
  } catch (e) {
    saveError.value = `Save failed: ${(e as Error).message}`
  }
}
const onDiscard = async () => {
  const f = mi.result.value
  // The result may have been replaced while the dialog was open
  if (f && (f.saved || await confirmDiscardFile(f.name)) && mi.result.value === f) mi.discard()
}
</script>

<template>
  <div class="section">
    <div class="section-head">
      <h2 class="section-title"><SectionIcon name="map" />Map image<HelpTip label="Map image">A map image of the last Preview's area. OpenFreeMap needs no key: the map is drawn in this browser from its tiles, turned with the labels kept level; it counts toward the hourly limit of downloads without a key. Mapbox and MapTiler need their keys and use their static map APIs. Mapbox turns the map and keeps the labels level; MapTiler's map is turned here, labels included. MapTiler uses static maps with a paid plan (each image counts as 15 requests) and map tiles with the free plan (one request per tile); the key is checked once when you choose MapTiler. Auto picks the zoom and the size that fit one tile; set Zoom or Image size to Custom for more detail (more tiles, more requests). MapTiler counts each tile as 15 requests. For CS2, Full area takes the world map instead of the playable area.</HelpTip></h2>
    </div>
    <template v-if="mi.snap.value">
      <div class="rows">
        <label class="row" for="mi-source">
          <span class="label">Source</span>
          <SelectMenu id="mi-source" v-model="mi.source.value" class="control" :options="sourceOptions" />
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
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="DOWNLOAD_ICONS.recheck" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </div>
        </div>
        <label class="row" for="mi-style">
          <span class="label">Style</span>
          <SelectMenu id="mi-style" v-model="mi.style.value" class="control" :options="styleOptions" />
        </label>
        <div class="row">
          <span class="label">Zoom</span>
          <div class="control segmented" role="group" aria-label="Zoom mode">
            <button v-for="o in sizingModes" :key="o.value" type="button" :aria-pressed="mi.zoomMode.value === o.value" :class="{ selected: mi.zoomMode.value === o.value }" :disabled="mi.running.value" @click="mi.zoomMode.value = o.value">{{ o.label }}</button>
          </div>
        </div>
        <div class="row">
          <label class="label" for="mi-zoom">Zoom level</label>
          <NumberInput v-model="mi.zoom.value" input-id="mi-zoom" class="control field" :min="ZOOM_RANGE.min" :max="ZOOM_RANGE.max" :step="0.01" :disabled="mi.zoomMode.value === 'auto' || mi.running.value" />
        </div>
        <div class="row">
          <span class="label">Image size</span>
          <div class="control segmented" role="group" aria-label="Image size mode">
            <button v-for="o in sizingModes" :key="o.value" type="button" :aria-pressed="mi.sizeMode.value === o.value" :class="{ selected: mi.sizeMode.value === o.value }" :disabled="mi.running.value" @click="mi.sizeMode.value = o.value">{{ o.label }}</button>
          </div>
        </div>
        <div class="row">
          <label class="label" for="mi-size">{{ mi.snap.value.outputResolution === mi.snap.value.outputResolutionH ? 'Size' : 'Longer side' }}</label>
          <NumberInput v-model="mi.size.value" input-id="mi-size" class="control field" :min="1" :max="MAX_IMAGE" :step="1" unit="px" :disabled="mi.sizeMode.value === 'auto' || mi.running.value" />
        </div>
        <div v-if="mi.cs2.value" class="row">
          <label class="label" for="mi-full">Full area</label>
          <ToggleSwitch v-model="mi.fullArea.value" name="mi-full" class="control switch" />
        </div>
        <div v-if="mi.plan.value" class="row">
          <span class="label">Requests</span>
          <span class="control readout num">{{ mi.requests.value.toLocaleString('en-US') }}<span v-if="mi.perImage.value > 1" class="unit">({{ mi.plan.value.images }} {{ mi.plan.value.images === 1 ? 'image' : 'images' }} × {{ mi.perImage.value }})</span><span v-else-if="mi.method.value === 'xyz'" class="unit">({{ mi.plan.value.images === 1 ? 'tile' : 'tiles' }})</span><span v-else-if="mi.source.value === 'openfreemap'" class="unit">(about)</span></span>
        </div>
      </div>
      <p v-if="mi.mtAccess.value === 'error' && mi.source.value === 'maptiler'" class="error">Couldn't check the MapTiler key. Check the connection and retry.</p>
      <p v-if="mi.method.value === 'xyz'" class="hint notice-card">This key's plan has no static maps, so the image is made from map tiles (one request each), with MapTiler's logo.</p>
      <p v-if="mi.localRotation.value" class="hint notice-card">MapTiler has no rotation: the map is turned here, so its labels turn with it. Use Mapbox for level labels.</p>
      <p v-if="mi.tooMany.value" class="warning notice-card">Too many tiles ({{ mi.plan.value!.images.toLocaleString('en-US') }}; at most {{ MAX_IMAGES.toLocaleString('en-US') }}). Lower the zoom.</p>
      <p v-else-if="mi.requests.value > MANY_REQUESTS" class="warning notice-card">This image takes many requests; they count toward the plan of your key. Lower the zoom or the image size to use fewer.</p>
      <p v-if="mi.ofmBusy.value && !mi.running.value" class="hint notice-card" role="status">The heightmap download is taking water tiles from OpenFreeMap. Wait for it to finish, or choose another source.</p>
      <p v-if="previewBlock && !mi.running.value" id="mi-block" class="hint notice-card" role="status">{{ previewBlock }}</p>
      <button
        type="button"
        class="main-button"
        :aria-describedby="previewBlock && !mi.running.value ? 'mi-block' : undefined"
        :disabled="!mi.running.value && !mi.canStart.value"
        @click="mi.running.value ? mi.cancel() : onStart()"
      >
        {{ mi.running.value ? 'Cancel' : 'Download' }}
      </button>

      <div v-if="mi.running.value && mi.progress.value" class="progress" role="status">
        <p class="progress-text">
          {{ mi.progress.value.phase === 'fetching' ? 'Fetching tiles' : 'Encoding' }}
          <span class="count num">{{ doneCount }} / {{ total }}</span>
        </p>
        <div class="chunks" :style="{ gridTemplateColumns: `repeat(${mi.progress.value.cols}, 1fr)` }" aria-hidden="true">
          <span v-for="(c, i) in mi.progress.value.tiles" :key="i" class="chunk" :class="c" :title="PROGRESS_STATE_LABEL[c]"></span>
        </div>
      </div>
      <p v-else-if="mi.running.value" class="hint" role="status">Starting…</p>

      <div v-if="mi.result.value && !mi.running.value" class="result">
        <ul class="files">
          <li class="file">
            <span class="file-name">{{ mi.result.value.name }}<span class="file-size">{{ formatFileSize(mi.result.value.blob.size) }}</span></span>
            <button type="button" class="tonal-button" @click="onSave">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="DOWNLOAD_ICONS.save" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
              Save
            </button>
            <button type="button" class="icon-button" :title="`Discard ${mi.result.value.name}`" :aria-label="`Discard ${mi.result.value.name}`" @click="onDiscard">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="DOWNLOAD_ICONS.discard" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </li>
        </ul>
        <div class="rows">
          <div class="row">
            <span class="label">Image</span>
            <span class="control readout num">{{ mi.result.value.width }} × {{ mi.result.value.height }}<span class="unit">px</span></span>
          </div>
          <div class="row">
            <span class="label">Time</span>
            <span class="control readout num"><template v-for="(t, i) in durationParts(mi.result.value.ms)" :key="t.unit"><template v-if="i"> </template>{{ t.value }}<span class="unit">{{ t.unit }}</span></template><template v-if="mi.result.value.retries">, {{ mi.result.value.retries }} retried</template></span>
          </div>
        </div>
        <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
      </div>
      <p v-if="mi.error.value" class="error" role="alert">{{ mi.error.value }}</p>
    </template>
    <p v-else class="hint notice-card">Press Preview on the Map tab first.</p>
  </div>
</template>

<style lang="scss" scoped>
@use "@/assets/scss/panel" as panel;
@use "@/assets/scss/downloads" as downloads;

@include panel.controls;
@include panel.sections;
@include downloads.sections;

// MapTiler method on one line, the check button at the end
.method {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
}
</style>
