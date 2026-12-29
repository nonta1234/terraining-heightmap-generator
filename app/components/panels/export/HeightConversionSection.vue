<script setup lang="ts">
// Download tab: how heights become the 16-bit values of the file (Ver2's height conversion, ADR 0015 §7), and the
// heights the preview shows that would not fit
import { heightFitWarnings } from '~/composables/useDownloadSession'
import { encodeScale } from '~/core/dl/encode'
import type { ScaleMode } from '~/types/area'
import { HEIGHT_SCALE_MAX, mapSpec } from '~/utils/const'

const session = usePreviewSession()
const area = useArea()
const hc = useHeightConversion()

// Two modes (user decision 2026-12-07): Trim (the height scale as set, what goes over 65535 is cut off; the default)
// and Normalize (base level to the highest point fitted to the elevation scale, shrunk or stretched). No height ratio
const modeOptions: { value: ScaleMode, label: string }[] = [
  { value: 'trim', label: 'Trim' },
  { value: 'normalize', label: 'Normalize' },
]
/** CS1 and Citystate Metropolis: the game fixes the elevation scale */
const elevationFixed = computed(() => !!mapSpec[area.preset].fixedEs)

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

// TF3 asks for the heights of black and white at the import. Counted from the sea level, which stays at 0 whatever the
// height scale. None while the scale or the base level waits for a Preview (Normalize, Adjust to min)
const tf3Heights = computed(() => {
  const range = session.heightRange.value
  if (area.preset !== 'tf3' || ((hc.adjustToMin || hc.scaleMode === 'normalize') && !range)) return undefined
  const { base, scale } = encodeScale(hc, range?.min ?? 0, range?.max ?? 0)
  if (!Number.isFinite(scale) || scale <= 0) return undefined
  const min = base * scale
  return { min, max: min + hc.elevationScale }
})

// UE: the Scale of the landscape at the import (cm per pixel; at a Z of 100 the 16-bit range is 512 m), as in Ver2.
// X and Y go by what is downloaded, the last Preview; by the area before the first one
const ueScale = computed(() => {
  const p = session.snapshot.value
  const { preset, sizeKm, resolution } = p
    ? { preset: p.gridType, sizeKm: p.sizeKm, resolution: p.outputResolution }
    : area
  if (preset !== 'ue') return undefined
  return { xy: sizeKm * 100000 / (resolution - 1), z: hc.elevationScale * 100 / 512 }
})

// Heights that do not fit the 16-bit range (user decision 2026-12-07), from the preview's final heights (padding
// excluded, the header's Max / Min); HeightmapSection checks the DL's exact range after it
const warnings = computed(() => heightFitWarnings(hc, session.heightRange.value))
</script>

<template>
  <div class="section">
    <div class="section-head">
      <h2 class="section-title"><SectionIcon name="height" />Height conversion<HelpTip label="Height conversion">How heights become the 16-bit values of the file. Elevation scale: the height of the full 0–65535 range in the game (fixed for CS1 and CSM). Base level: the height written as 0, or Adjust to min to use the lowest point. Scale mode: Trim multiplies the heights by the height scale and cuts off what goes over the top; Normalize fits the heights from the base level to the highest point into the elevation scale, shrinking or stretching them; the height scale then shows the resulting factor, estimated from the preview. For TF3, type the Min and Max height shown here as Minimum and Maximum Height when you import the heightmap in the game, with the Water level at 0. For UE, type Scale X, Y and Scale Z as the Scale of the landscape when you import the heightmap.</HelpTip></h2>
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
      <template v-if="area.preset === 'tf3'">
        <div class="row">
          <span class="label">Min height</span>
          <span class="control readout num">{{ tf3Heights ? tf3Heights.min.toFixed(1) : '–' }}<span class="unit">m</span></span>
        </div>
        <div class="row">
          <span class="label">Max height</span>
          <span class="control readout num">{{ tf3Heights ? tf3Heights.max.toFixed(1) : '–' }}<span class="unit">m</span></span>
        </div>
      </template>
      <template v-if="ueScale">
        <div class="row">
          <span class="label">Scale X, Y</span>
          <span class="control readout num">{{ ueScale.xy.toFixed(4) }}</span>
        </div>
        <div class="row">
          <span class="label">Scale Z</span>
          <span class="control readout num">{{ ueScale.z.toFixed(4) }}</span>
        </div>
      </template>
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
