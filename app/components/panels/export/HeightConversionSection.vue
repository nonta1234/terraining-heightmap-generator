<script setup lang="ts">
// Download tab: how heights become the 16-bit values of the file (Ver2's height conversion, ADR 0015 §7), and the
// heights the preview shows that would not fit
import { heightFitWarnings } from '~/composables/useDownloadSession'
import { encodeScale } from '~/core/dl/encode'
import type { ScaleMode } from '~/types/area'
import { HEIGHT_SCALE_MAX } from '~/utils/const'

const session = usePreviewSession()
const area = useArea()
const hc = useHeightConversion()

// Two modes (user decision 2026-12-07): Trim (the height scale as set, what goes over 65535 is cut off; the default)
// and Normalize (base level to the highest point fitted to the elevation scale, shrunk or stretched). No height ratio
const modeOptions: { value: ScaleMode, label: string }[] = [
  { value: 'trim', label: 'Trim' },
  { value: 'normalize', label: 'Normalize' },
]
/** CS1: the game fixes the elevation scale */
const elevationFixed = computed(() => area.preset === 'cs1')

// Normalize works the height scale out from the preview's final heights: shown read-only (user decision 2026-12-28), while
// the set one is kept for Trim. None before a Preview, or with the base level at or above the highest point
const normalizedScale = computed(() => {
  const range = session.heightRange.value
  if (hc.scaleMode !== 'normalize' || !range) return undefined
  const { scale } = encodeScale(hc, range.min, range.max)
  return Number.isFinite(scale) && scale > 0 ? scale : undefined
})
const shownScale = computed({
  get: () => (hc.scaleMode === 'normalize' ? normalizedScale.value : hc.heightScale),
  set: (v) => {
    if (hc.scaleMode !== 'normalize' && v !== undefined) hc.heightScale = v
  },
})

// Heights that do not fit the 16-bit range (user decision 2026-12-07), from the preview's final heights (padding
// excluded, the header's Max / Min); HeightmapSection checks the DL's exact range after it
const warnings = computed(() => heightFitWarnings(hc, session.heightRange.value))
</script>

<template>
  <div class="section">
    <div class="section-head">
      <h2 class="section-title"><SectionIcon name="height" />Height conversion<HelpTip label="Height conversion">How heights become the 16-bit values of the file. Elevation scale: the height of the full 0–65535 range in the game (fixed for CS1). Base level: the height written as 0, or Adjust to min to use the lowest point. Scale mode: Trim multiplies the heights by the height scale and cuts off what goes over the top; Normalize fits the heights from the base level to the highest point into the elevation scale, shrinking or stretching them; the height scale then shows the resulting factor, estimated from the preview.</HelpTip></h2>
    </div>
    <div class="rows">
      <div class="row">
        <label class="label" for="elev-scale">Elevation scale</label>
        <NumberInput v-model="hc.elevationScale" input-id="elev-scale" class="control field" :min="0" :max="100000" :step="0.001" unit="m" :disabled="elevationFixed" />
      </div>
      <div class="row">
        <label class="label" for="base-level">Base level</label>
        <NumberInput v-model="hc.baseLevel" input-id="base-level" class="control field" :min="-9999" :max="9999" :step="0.1" unit="m" :disabled="hc.adjustToMin" />
      </div>
      <div class="row">
        <label class="label" for="adj-min">Adjust to min</label>
        <ToggleSwitch v-model="hc.adjustToMin" name="adj-min" class="control switch" />
      </div>
      <label class="row" for="height-type">
        <span class="label">Scale mode</span>
        <SelectMenu id="height-type" v-model="hc.scaleMode" class="control" :options="modeOptions" />
      </label>
      <div class="row">
        <label class="label" for="vert-scale">Height scale</label>
        <NumberInput v-model="shownScale" input-id="vert-scale" class="control field" :min="0" :max="Math.max(HEIGHT_SCALE_MAX, normalizedScale ?? 0)" :step="0.001" unit="×" :disabled="hc.scaleMode === 'normalize'" :text-hidden="shownScale === undefined" />
      </div>
    </div>
    <div v-if="warnings.length" class="warnings notice-card" role="status">
      <p v-for="w in warnings" :key="w" class="warning">{{ w }}</p>
      <p class="hint">In the preview, red marks what is cut off and purple what is written as 0.</p>
      <p class="hint">Estimated from the preview; the download may differ slightly.</p>
    </div>
  </div>
</template>

<style lang="scss" scoped>
@use "@/assets/scss/panel" as panel;
@use "@/assets/scss/downloads" as downloads;

@include panel.controls;
@include panel.sections;
@include downloads.sections;
</style>
