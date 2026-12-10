<script setup lang="ts">
// Download tab: how heights become the 16-bit values of the file (Ver2's height conversion, ADR 0015 §7), and the
// heights the preview shows that would not fit
import type { HeightCalcType } from '~/types/types'
import { heightFitWarnings } from '~/composables/useDownloadSession'

const session = usePreviewSession()
const mapbox = useMapbox()
const s = computed(() => mapbox.value.settings)

// The map settings keys. Two modes (user decision 2026-12-07): Trim (Ver2 manual: the height scale as set, what goes
// over 65535 is cut off; the default) and Normalize (Ver2 maximize: base level to the highest point fitted to the
// elevation scale, shrunk or stretched). Ver2's Limit is shown and run as Trim. No height ratio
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

// Heights that do not fit the 16-bit range (user decision 2026-12-07), from the preview's final heights (padding
// excluded, the header's Max / Min); HeightmapSection checks the DL's exact range after it
const warnings = computed(() => heightFitWarnings(s.value, session.heightRange.value))
</script>

<template>
  <div class="section">
    <div class="section-head">
      <h2 class="section-title"><SectionIcon name="height" />Height conversion<HelpTip label="Height conversion">How heights become the 16-bit values of the file. Elevation scale: the height of the full 0–65535 range in the game (fixed for CS1). Base level: the height written as 0, or Adjust to min to use the lowest point. Scale mode: Trim multiplies the heights by the height scale and cuts off what goes over the top; Normalize fits the heights from the base level to the highest point into the elevation scale, shrinking or stretching them (the height scale is not used).</HelpTip></h2>
    </div>
    <div class="rows">
      <div class="row">
        <label class="label" for="elev-scale">Elevation scale</label>
        <NumberInput v-model="mapbox.settings.elevationScale" input-id="elev-scale" class="control field" :min="0" :max="100000" :step="0.001" unit="m" :disabled="elevationFixed" @change="save" />
      </div>
      <div class="row">
        <label class="label" for="base-level">Base level</label>
        <NumberInput v-model="mapbox.settings.baseLevel" input-id="base-level" class="control field" :min="-9999" :max="9999" :step="0.1" unit="m" :disabled="mapbox.settings.adjToMin" @change="save" />
      </div>
      <div class="row">
        <label class="label" for="adj-min">Adjust to min</label>
        <ToggleSwitch v-model="mapbox.settings.adjToMin" name="adj-min" class="control switch" @update:model-value="save" />
      </div>
      <label class="row" for="height-type">
        <span class="label">Scale mode</span>
        <SelectMenu id="height-type" v-model="scaleMode" class="control" :options="modeOptions" @change="save" />
      </label>
      <div class="row">
        <label class="label" for="vert-scale">Height scale</label>
        <NumberInput v-model="mapbox.settings.vertScale" input-id="vert-scale" class="control field" :min="0" :max="100" :step="0.001" unit="×" :disabled="scaleDisabled" @change="save" />
      </div>
    </div>
    <div v-if="warnings.length" class="warnings notice-card" role="status">
      <p v-for="w in warnings" :key="w" class="warning">{{ w }}</p>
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
