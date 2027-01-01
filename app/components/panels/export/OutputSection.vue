<script setup lang="ts">
import { resolutionText } from '~/utils/areaShape'
import { fetchZoomText, INTERPOLATION_TEXT, upsamplingText, WATER_DETAIL_TEXT } from '~/utils/zoomText'
// Download tab: what the downloads are made from, the last Preview (ADR 0013)
const session = usePreviewSession()
const snap = computed(() => session.snapshot.value)
// Pixel spacing as on the Map tab: vertex sampling spans resolution - 1 intervals, cell-center (CS2) resolution
const metersPerPixel = computed(() => {
  const p = snap.value
  if (!p) return 0
  const intervals = p.sampling === 'vertex' ? p.outputResolution - 1 : p.outputResolution
  return intervals > 0 ? p.sizeKm * 1000 / intervals : 0
})
// CS2 also downloads the playable area (the centered play square of the grid) at the same resolution
const playableMetersPerPixel = computed(() => {
  const p = snap.value
  if (!p || p.gridType !== 'cs2') return undefined
  const play = mapSpec[p.gridType].grid.play
  return play ? metersPerPixel.value * play : undefined
})
const presetName = computed(() => snap.value ? mapSpec[snap.value.gridType].name : '')
const fetchZoomLabel = computed(() => fetchZoomText(snap.value?.upsampling.fetchZoomOffset ?? 0))
const upsamplingLabel = computed(() => upsamplingText(snap.value?.upsampling.steps ?? 0))
const interpolationLabel = computed(() => INTERPOLATION_TEXT[snap.value?.interpolation ?? 'mitchell'])
const waterDetailLabel = computed(() => WATER_DETAIL_TEXT[snap.value?.waterDetail ?? 'mid'])
</script>

<template>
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
        <span class="control readout num">{{ resolutionText(snap.outputResolution, snap.outputResolutionH) }}<span class="unit">px</span></span>
      </div>
      <div class="row">
        <span class="label">Distance per pixel</span>
        <span class="control readout num">{{ metersPerPixel.toFixed(2) }}<template v-if="playableMetersPerPixel !== undefined"> ({{ playableMetersPerPixel.toFixed(2) }})</template><span class="unit">m/px</span></span>
      </div>
      <div class="row">
        <span class="label">Fetch zoom</span>
        <span class="control readout">{{ fetchZoomLabel }}</span>
      </div>
      <div class="row">
        <span class="label">Upsampling</span>
        <span class="control readout">{{ upsamplingLabel }}</span>
      </div>
      <div class="row">
        <span class="label">Interpolation</span>
        <span class="control readout">{{ interpolationLabel }}</span>
      </div>
      <div class="row">
        <span class="label">Water detail</span>
        <span class="control readout">{{ waterDetailLabel }}</span>
      </div>
    </div>
    <p v-else class="hint notice-card">Press Preview on the Map tab first.</p>
    <p v-if="session.previewOutdated.value" class="hint notice-card">{{ session.changesText.value }}: the download uses the last preview until you press Preview on the Map tab.</p>
  </div>
</template>

<style lang="scss" scoped>
@use "@/assets/scss/panel" as panel;
@use "@/assets/scss/downloads" as downloads;

@include panel.controls;
@include panel.sections;
@include downloads.sections;
</style>
