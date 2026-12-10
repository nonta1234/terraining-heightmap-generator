<script setup lang="ts">
// Download tab: roads and railways of the last Preview's area from OpenStreetMap (Overpass API, ADR 0016)
import { DOWNLOAD_ICONS, durationParts, formatFileSize } from '~/utils/downloadFormat'

/** Why a download cannot start while a Preview runs (ExportPanel) */
defineProps<{ previewBlock: string }>()

const osm = useOsmSession()

const PHASE_LABEL: Record<string, string> = { querying: 'Querying Overpass', waiting: 'Overpass is busy, waiting', writing: 'Fitting to the heightmap' }

const onStart = async () => {
  const f = osm.unsaved.value
  if (await confirmReplaceFiles(f ? [f.name] : [])) void osm.start()
}
const saveError = ref('')
const onSave = async () => {
  const f = osm.result.value
  if (!f) return
  saveError.value = ''
  try {
    await osm.save(f)
  } catch (e) {
    saveError.value = `Save failed: ${(e as Error).message}`
  }
}
const onDiscard = async () => {
  const f = osm.result.value
  // The result may have been replaced while the dialog was open
  if (f && (f.saved || await confirmDiscardFile(f.name)) && osm.result.value === f) osm.discard()
}
</script>

<template>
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
          <label class="label" for="osm-paths">Exclude paths</label>
          <ToggleSwitch v-model="osm.excludePaths.value" name="osm-paths" class="control switch" />
        </div>
      </div>
      <p v-if="previewBlock && !osm.running.value" id="osm-block" class="hint notice-card" role="status">{{ previewBlock }}</p>
      <button
        type="button"
        class="main-button"
        :aria-describedby="previewBlock && !osm.running.value ? 'osm-block' : undefined"
        :disabled="!osm.running.value && !osm.canStart.value"
        @click="osm.running.value ? osm.cancel() : onStart()"
      >
        {{ osm.running.value ? 'Cancel' : 'Download' }}
      </button>

      <div v-if="osm.running.value" class="progress" role="status">
        <p class="progress-text">
          <template v-if="osm.progress.value">
            {{ PHASE_LABEL[osm.progress.value.phase] }}<template v-if="osm.progress.value.phase === 'waiting' && osm.progress.value.wait"> {{ osm.progress.value.wait }}<span class="unit">s</span></template>
            <span v-if="osm.progress.value.total > 1" class="count num">{{ osm.progress.value.done }} / {{ osm.progress.value.total }}</span>
          </template>
          <template v-else>Starting…</template>
        </p>
      </div>

      <div v-if="osm.result.value && !osm.running.value" class="result">
        <ul class="files">
          <li class="file">
            <span class="file-name">{{ osm.result.value.name }}<span class="file-size">{{ formatFileSize(osm.result.value.blob.size) }}</span></span>
            <button type="button" class="tonal-button" @click="onSave">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="DOWNLOAD_ICONS.save" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
              Save
            </button>
            <button type="button" class="icon-button" :title="`Discard ${osm.result.value.name}`" :aria-label="`Discard ${osm.result.value.name}`" @click="onDiscard">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="DOWNLOAD_ICONS.discard" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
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
            <span class="control readout num"><template v-for="(t, i) in durationParts(osm.result.value.ms)" :key="t.unit"><template v-if="i"> </template>{{ t.value }}<span class="unit">{{ t.unit }}</span></template></span>
          </div>
        </div>
        <p v-if="osm.result.value.ways === 0" class="hint notice-card">No roads or railways in this area.</p>
        <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
      </div>
      <p v-if="osm.error.value" class="error" role="alert">{{ osm.error.value }}</p>
      <p class="hint">Data © OpenStreetMap contributors, ODbL.</p>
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
</style>
