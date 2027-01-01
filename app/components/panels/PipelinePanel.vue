<script setup lang="ts">
// Modify tab panel: one tab per pipeline stage, in the fixed order (ADR 0015), then the selected stage (layout A, user
// decision 2026-12-07). Each section head has its on / off switch and a reset (parameters back to the defaults, the
// switch stays); the parameters are number fields only (user decision 2026-12-07). Seabed & Depth and Water Area Slope
// have no on / off switch: they always run (user decision 2026-12-06); thin water channels and water lines can be off.
// The values live in usePipelineStages
import { EFFECT_AMOUNT_LIMIT, EFFECT_FADE_LIMIT, EFFECT_THRESHOLD_LIMIT } from '~/core/effects/params'
import { EFFECT_MAX_RADIUS_M } from '~/core/effects/blurSharpen'
import { SLOPE_LIMIT_MAX } from '~/core/effects/slopeLimit'
import { NOISE_LIMITS } from '~/core/effects/noise'
import { EROSION_LIMITS } from '~/core/effects/erosion'
import { PROFILE_LIMITS, profilePreset } from '~/core/water/profile'
import { MAX_LINE_WIDTH_M } from '~/core/water/thin'
import { CORNER_COUNT, DEPTH_CORRECTION_LIMIT } from '~/core/water/depthCorrection'
import type { ViewMode } from '~/types/preview'
import type { ProfilePoint, ProfilePreset, ProfileSide } from '~/types/water'
import { PROFILE_PRESET_NAMES } from '~/types/water'

const session = usePreviewSession()
const st = usePipelineStages()
const { effects, erosion, waterStage, water, correction } = st

const stages = computed(() => [
  { id: 'blurSharpen' as const, label: 'Blur / Sharpen', on: effects.blur.enabled || effects.sharpen.enabled },
  { id: 'noise' as const, label: 'Noise', on: effects.noise.enabled },
  { id: 'erosion' as const, label: 'Erosion', on: st.erosionActive.value, stale: st.erosionStale.value },
  // Always run: no on / off mark
  { id: 'seabedDepth' as const, label: 'Seabed & Depth' },
  { id: 'waterSlope' as const, label: 'Water Area Slope' },
])
// Shared with the preview viewport, which edits the depth points only on Seabed & Depth
const current = st.currentStage

// Phones: the stage tabs are one row that scrolls sideways (mobile layout, user decision 2026-12-08); the selected one
// is brought into view
const { compact, stacked } = useViewport()
const rowTabs = computed(() => compact.value || stacked.value)
watch([current, rowTabs], async () => {
  if (!rowTabs.value) return
  await nextTick()
  document.getElementById(`stage-tab-${current.value}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}, { immediate: true })

/** One number field: the value is target[key] */
interface Field {
  key: string
  label: string
  target: Record<string, number>
  min: number
  max: number
  unit?: string
  step?: number
}
const f = (target: object, key: string, label: string, min: number, max: number, unit?: string): Field =>
  ({ target: target as Record<string, number>, key, label, min, max, unit })

const blurFields = [
  f(effects.blur, 'amount', 'Amount', 0, EFFECT_AMOUNT_LIMIT.blur, '%'),
  f(effects.blur, 'radius', 'Radius', 1, EFFECT_MAX_RADIUS_M, 'm'),
  f(effects.blur, 'threshold', 'Height limit', -EFFECT_THRESHOLD_LIMIT, EFFECT_THRESHOLD_LIMIT, 'm'),
  f(effects.blur, 'fade', 'Height fade', 0, EFFECT_FADE_LIMIT, 'm'),
  f(effects.blur, 'slopeLimit', 'Slope limit', 0, SLOPE_LIMIT_MAX, '%'),
]
const sharpenFields = [
  f(effects.sharpen, 'amount', 'Amount', 0, EFFECT_AMOUNT_LIMIT.sharpen, '%'),
  f(effects.sharpen, 'radius', 'Radius', 1, EFFECT_MAX_RADIUS_M, 'm'),
  f(effects.sharpen, 'threshold', 'Height limit', -EFFECT_THRESHOLD_LIMIT, EFFECT_THRESHOLD_LIMIT, 'm'),
  f(effects.sharpen, 'fade', 'Height fade', 0, EFFECT_FADE_LIMIT, 'm'),
  f(effects.sharpen, 'slopeLimit', 'Slope limit', 0, SLOPE_LIMIT_MAX, '%'),
]
const n = effects.noise
const noiseFields = [
  f(n, 'amplitude', 'Amplitude', 0, NOISE_LIMITS.amplitude, 'm'),
  f(n, 'scale', 'Scale', NOISE_LIMITS.scaleMin, NOISE_LIMITS.scaleMax, 'm'),
  f(n, 'octaves', 'Octaves', 1, NOISE_LIMITS.octaves),
  f(n, 'seed', 'Seed', 0, NOISE_LIMITS.seed),
  f(n, 'threshold', 'Height limit', -NOISE_LIMITS.threshold, NOISE_LIMITS.threshold, 'm'),
  f(n, 'fade', 'Height fade', 0, NOISE_LIMITS.fade, 'm'),
  f(n, 'slope', 'Slope limit', 0, NOISE_LIMITS.slope, '°'),
  f(n, 'slopeFade', 'Slope fade', 0, NOISE_LIMITS.slopeFade, '°'),
  f(n, 'shoreFade', 'Shore fade', 0, NOISE_LIMITS.shoreFade, 'm'),
]
const hydraulicFields = [
  f(erosion, 'rain', 'Rain', 1, EROSION_LIMITS.rain, '%'),
  f(erosion, 'maxTravel', 'Max travel', 1, EROSION_LIMITS.maxTravel, 'm'),
  f(erosion, 'brushRadius', 'Brush', 0, EROSION_LIMITS.brushRadius, 'm'),
  f(erosion, 'strength', 'Strength', 1, EROSION_LIMITS.strength, '%'),
  f(erosion, 'carry', 'Carry', 1, EROSION_LIMITS.carry, '%'),
  f(erosion, 'seed', 'Seed', 0, EROSION_LIMITS.seed),
]
const thermalFields = [
  f(erosion, 'talusAngle', 'Talus angle', EROSION_LIMITS.talusAngleMin, EROSION_LIMITS.talusAngleMax, '°'),
]

/** With the seabed of the Preview in the viewport the ocean depth is the least depth of it (ADR 0006 §7) */
const oceanDepthIsMinimum = computed(() => (session.shownSnapshot.value?.bathymetry ?? 'none') !== 'none' && session.seabedStatus.value === 'ready')
/** Seabed detail works on the bathymetry only (Map tab) */
const noBathymetry = computed(() => (session.shownSnapshot.value?.bathymetry ?? 'none') === 'none')
const detailOptions = [
  { value: 'none', label: 'None' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
]

// Shore profile of one water kind at a time
const editing = ref<'ocean' | 'fresh'>('ocean')
const profileFields = computed(() => [
  f(waterStage[editing.value], 'waterWidth', 'Water', 0, PROFILE_LIMITS[editing.value].water, 'm'),
  f(waterStage[editing.value], 'landWidth', 'Land', 0, PROFILE_LIMITS[editing.value].land, 'm'),
])

// Shore profile presets: the select shows the preset the points match, or Custom after editing
const presetOptions = PROFILE_PRESET_NAMES
  .map(name => ({ value: name, label: name[0]!.toUpperCase() + name.slice(1) }))
const samePoints = (a: ProfilePoint[], b: ProfilePoint[]) =>
  a.length === b.length && a.every((p, i) => Math.abs(p.x - b[i]!.x) < 1e-9 && Math.abs(p.y - b[i]!.y) < 1e-9)
const presetModel = (side: ProfileSide) => computed({
  get: () => PROFILE_PRESET_NAMES.find(name => samePoints(waterStage[editing.value][side], profilePreset(side, name))) ?? '',
  set: (name: string) => {
    if (name) waterStage[editing.value][side] = profilePreset(side, name as ProfilePreset).map(p => ({ ...p }))
  },
})
const waterPreset = presetModel('water')
const landPreset = presetModel('land')

// Depth points are edited in 2D only: Seabed & Depth switches to 2D, and leaving it brings the previous mode back
let modeBefore: ViewMode | undefined
watch(current, (id, prev) => {
  if (id === 'seabedDepth') {
    modeBefore = session.viewMode.value
    session.setViewMode('2d')
  } else if (prev === 'seabedDepth' && modeBefore) {
    session.setViewMode(modeBefore)
    modeBefore = undefined
  }
})

// Back on the Modify tab with Seabed & Depth still open: 2D again
onMounted(() => {
  if (current.value === 'seabedDepth') {
    modeBefore = session.viewMode.value
    session.setViewMode('2d')
  }
})

onBeforeUnmount(() => {
  // Leaving the Modify tab on Seabed & Depth keeps 2D only while that tab is open
  if (current.value === 'seabedDepth' && modeBefore) session.setViewMode(modeBefore)
})

const onKeydown = (e: KeyboardEvent, index: number) => {
  const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
  if (!step) return
  e.preventDefault()
  const list = stages.value
  const next = list[(index + step + list.length) % list.length]!
  current.value = next.id
  document.getElementById(`stage-tab-${next.id}`)?.focus()
}

/** The points can be edited: a Preview with its water layers (the 2D switch is automatic on this stage) */
const canEditPoints = computed(() => session.waterStatus.value === 'ready')
const hasSelection = computed(() => st.selectedPoints.value.length > 0)
/** Selected points that can be deleted (not the corners) */
const deletablePoints = computed(() => st.selectedPoints.value.filter(i => i >= CORNER_COUNT))

const RESET_ICON = 'M19 12a7 7 0 1 1-2.05-4.95M19 5v4h-4'
</script>

<template>
  <div class="pipeline-panel">
    <div class="stage-tabs" :class="{ row: rowTabs }" role="tablist" aria-label="Pipeline stages" :aria-orientation="rowTabs ? 'horizontal' : 'vertical'">
      <button
        v-for="(stage, i) in stages"
        :id="`stage-tab-${stage.id}`"
        :key="stage.id"
        type="button"
        role="tab"
        class="stage-tab"
        :class="{ active: current === stage.id }"
        :aria-selected="current === stage.id"
        :aria-controls="`stage-${stage.id}`"
        :tabindex="current === stage.id ? 0 : -1"
        @click="current = stage.id"
        @keydown="onKeydown($event, i)"
      >
        <!-- On / off mark of the stages that have a switch; the always-run stages keep the space empty -->
        <span class="mark" :class="{ on: stage.on, off: stage.on === false }" aria-hidden="true"></span>
        <span class="stage-label">{{ stage.label }}</span>
        <span v-if="stage.on !== undefined" class="visually-hidden">{{ stage.on ? '(on)' : '(off)' }}</span>
        <span v-if="stage.stale" class="stale-dot" title="The erosion result is out of date"></span>
      </button>
    </div>

    <section
      :id="`stage-${current}`"
      class="stage-body"
      role="tabpanel"
      :aria-labelledby="`stage-tab-${current}`"
    >
      <!-- Stage 2: Blur / Sharpen -->
      <template v-if="current === 'blurSharpen'">
        <div class="section">
          <div class="section-head">
            <label class="section-title" for="blur"><SectionIcon name="lensBlur" />Blur</label>
            <HelpTip label="Blur">Smooths low and gentle land. Amount: how strong. Radius: how far the smoothing reaches. Height limit: works below this height, fading out over the height fade just under it. Slope limit: works on slopes up to this (100% = all slopes); below 100%, steeper land and the water keep their shape. For clean ground to build on, try a slope limit of 10% with a radius of 200 m.</HelpTip>
            <ToggleSwitch v-model="effects.blur.enabled" name="blur" label="Blur" />
            <button type="button" class="icon-button" title="Reset the blur parameters" aria-label="Reset blur" @click="st.resetBlur()">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </div>
          <div class="rows">
            <div v-for="x in blurFields" :key="x.key" class="row">
              <label class="label" :for="`blur-${x.key}`">{{ x.label }}</label>
              <NumberInput v-model="x.target[x.key]" :input-id="`blur-${x.key}`" class="control field" :min="x.min" :max="x.max" :unit="x.unit" />
            </div>
          </div>
        </div>
        <div class="section">
          <div class="section-head">
            <label class="section-title" for="sharpen"><SectionIcon name="deblur" />Sharpen</label>
            <HelpTip label="Sharpen">Brings out detail on high and steep land, for crisper ridges. Amount: how strong, up to 200%. Radius: the size of the detail. Height limit: works above this height, fading in over the height fade just above it. Slope limit: works on slopes from this up (0% = all slopes), so a higher value leaves flat land alone.</HelpTip>
            <ToggleSwitch v-model="effects.sharpen.enabled" name="sharpen" label="Sharpen" />
            <button type="button" class="icon-button" title="Reset the sharpen parameters" aria-label="Reset sharpen" @click="st.resetSharpen()">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </div>
          <div class="rows">
            <div v-for="x in sharpenFields" :key="x.key" class="row">
              <label class="label" :for="`sharpen-${x.key}`">{{ x.label }}</label>
              <NumberInput v-model="x.target[x.key]" :input-id="`sharpen-${x.key}`" class="control field" :min="x.min" :max="x.max" :unit="x.unit" />
            </div>
          </div>
        </div>
      </template>

      <!-- Stage 3: Noise -->
      <div v-else-if="current === 'noise'" class="section">
        <div class="section-head">
          <label class="section-title" for="noise"><SectionIcon name="grain" />Noise</label>
            <HelpTip label="Noise">Adds fractal noise. Amplitude: the largest height added. Scale: the size of the largest bumps; each octave adds finer ones. Height limit: works above this height, fading in over the height fade. Slope limit: works on slopes steeper than this, fading in over the slope fade (0° = all slopes). Shore fade: keeps the noise away from the water. Another seed gives another pattern.</HelpTip>
          <ToggleSwitch v-model="effects.noise.enabled" name="noise" label="Noise" />
          <button type="button" class="icon-button" title="Reset the noise parameters" aria-label="Reset noise" @click="st.resetNoise()">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
        </div>
        <div class="rows">
          <div v-for="x in noiseFields" :key="x.key" class="row">
            <label class="label" :for="`noise-${x.key}`">{{ x.label }}</label>
            <NumberInput v-model="x.target[x.key]" :input-id="`noise-${x.key}`" class="control field" :min="x.min" :max="x.max" :unit="x.unit" />
          </div>
        </div>
      </div>

      <!-- Stage 4: Erosion. The switches start the computation; Update recomputes a stale result (ADR 0015 §3) -->
      <template v-else-if="current === 'erosion'">
        <div class="section">
          <div class="section-head">
            <label class="section-title" for="hydraulic"><SectionIcon name="waterDrop" />Hydraulic</label>
            <HelpTip label="Hydraulic erosion">Simulated raindrops carve valleys and carry sediment downhill. Rain: drops per area. Max travel: how far a drop runs. Brush: the width it erodes. Strength and carry: how fast it erodes and how much it can carry. Computed in the background; after changing an earlier stage, press Update.</HelpTip>
            <ToggleSwitch v-model="erosion.hydraulic" name="hydraulic" label="Hydraulic erosion" />
            <button type="button" class="icon-button" title="Reset the hydraulic erosion parameters" aria-label="Reset hydraulic erosion" @click="st.resetHydraulic()">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </div>
          <div class="rows">
            <div v-for="x in hydraulicFields" :key="x.key" class="row">
              <label class="label" :for="`erosion-${x.key}`">{{ x.label }}</label>
              <NumberInput v-model="x.target[x.key]" :input-id="`erosion-${x.key}`" class="control field" :min="x.min" :max="x.max" :unit="x.unit" />
            </div>
          </div>
        </div>
        <div class="section">
          <div class="section-head">
            <label class="section-title" for="thermal"><SectionIcon name="landslide" />Thermal</label>
            <HelpTip label="Thermal erosion">Slopes steeper than the talus angle crumble until they settle. Only steepness that is not in the source DEM collapses, so real cliffs stay.</HelpTip>
            <ToggleSwitch v-model="erosion.thermal" name="thermal" label="Thermal erosion" />
            <button type="button" class="icon-button" title="Reset the thermal erosion parameters" aria-label="Reset thermal erosion" @click="st.resetThermal()">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </div>
          <div class="rows">
            <div v-for="x in thermalFields" :key="x.key" class="row">
              <label class="label" :for="`erosion-${x.key}`">{{ x.label }}</label>
              <NumberInput v-model="x.target[x.key]" :input-id="`erosion-${x.key}`" class="control field" :min="x.min" :max="x.max" :unit="x.unit" />
            </div>
          </div>
        </div>
        <div class="update-row">
          <button
            type="button"
            class="tonal-button"
            :disabled="!st.erosionActive.value || (!st.erosionStale.value && !st.erosionRunning.value)"
            @click="st.updateErosion()"
          >
            {{ st.erosionRunning.value ? 'Cancel' : 'Update' }}
          </button>
          <span class="status" role="status">
            {{ st.erosionRunning.value ? `Computing ${st.erosionProgress.value}`
              : st.erosionStale.value ? 'Out of date: press Update' : st.erosionProgress.value }}
          </span>
        </div>
        <p v-if="st.erosionError.value" class="error" role="alert">{{ st.erosionError.value }}</p>
      </template>

      <!-- Stage 6: Seabed & Depth (always runs) -->
      <template v-else-if="current === 'seabedDepth'">
        <div class="section">
          <div class="section-head">
            <h3 class="section-title"><SectionIcon name="verticalAlignBottom" />Depth & height</h3>
            <HelpTip label="Depth & height">How deep the water is below its surface, for the ocean and for lakes and rivers. With a Bathymetry source (Map tab), the ocean takes the measured seafloor, and Ocean is its minimum depth: the coarse data often comes up to 0 m near the shore. Set 0 to keep the data as it is. Raise land lifts all the land, from nothing at the shoreline to the full height at the land width (Water Area Slope).</HelpTip>
            <button type="button" class="icon-button" title="Reset the depths and Raise land" aria-label="Reset depths and Raise land" @click="st.resetDepth()">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </div>
          <div class="rows">
            <div class="row">
              <label class="label" for="depth-ocean">{{ oceanDepthIsMinimum ? 'Ocean (minimum)' : 'Ocean' }}</label>
              <NumberInput v-model="waterStage.depthOcean" input-id="depth-ocean" class="control field" :min="0" :max="9999" unit="m" />
            </div>
            <div class="row">
              <label class="label" for="depth-fresh">Fresh water</label>
              <NumberInput v-model="waterStage.depthFresh" input-id="depth-fresh" class="control field" :min="0" :max="9999" unit="m" />
            </div>
            <div class="row">
              <label class="label" for="land-offset">Raise land</label>
              <NumberInput v-model="waterStage.landOffset" input-id="land-offset" class="control field" :min="0" :max="PROFILE_LIMITS.landOffset" :step="0.1" unit="m" />
            </div>
          </div>
          <p v-if="oceanDepthIsMinimum" class="hint notice-card">The ocean depth comes from the bathymetry. Seafloor shallower than the Ocean value is lowered to it.</p>
        </div>
        <div class="section">
          <div class="section-head">
            <h3 class="section-title"><SectionIcon name="landscape" />Seabed detail</h3>
            <HelpTip label="Seabed detail">The measured seafloor is coarse (hundreds of meters per pixel) and looks blurred when enlarged. Gullies: carves gullies down its slopes; flat basins and the shallows near the shore stay smooth. Noise: adds bumps everywhere, also on the flat parts (10, 20 or 30 m), weaker in the first 100 m of depth. A correction for the coarse data, not measured detail. Needs Bathymetry (Map tab).</HelpTip>
          </div>
          <div class="rows">
            <label class="row" for="seabed-detail">
              <span class="label">Gullies</span>
              <SelectMenu id="seabed-detail" v-model="water.seabedDetail" class="control" :options="detailOptions" />
            </label>
            <label class="row" for="seabed-noise">
              <span class="label">Noise</span>
              <SelectMenu id="seabed-noise" v-model="water.seabedNoise" class="control" :options="detailOptions" />
            </label>
          </div>
          <p v-if="noBathymetry" class="hint notice-card">Choose a Bathymetry source on the Map tab to use it.</p>
        </div>
        <div class="section">
          <div class="section-head">
            <label class="section-title" for="correction"><SectionIcon name="tune" />Area depth correction</label>
            <HelpTip label="Area depth correction">Makes parts of the water deeper with points on the 2D preview: each point adds 0–100 m, spread smoothly between the points. The 4 corners always stay. Contours show the correction every 10 m. Off with Bathymetry (Map tab).</HelpTip>
            <ToggleSwitch v-model="correction.enabled" name="correction" label="Area depth correction" :disabled="st.correctionBlocked.value" />
            <button type="button" class="icon-button" title="Reset the correction points" aria-label="Reset correction points" @click="st.resetCorrection()">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </div>
          <div class="rows">
            <div class="row">
              <label class="label" for="point-depth">{{ st.selectedPoints.value.length > 1 ? `Points (${st.selectedPoints.value.length})` : 'Point' }}</label>
              <div class="control with-action">
                <NumberInput
                  v-model="st.selectedDepth.value"
                  input-id="point-depth"
                  class="field"
                  :min="0"
                  :max="DEPTH_CORRECTION_LIMIT"
                  unit="m"
                  :disabled="!hasSelection || !st.correctionActive.value"
                />
                <button
                  type="button"
                  class="icon-button"
                  title="Delete the selected points"
                  aria-label="Delete points"
                  :disabled="!deletablePoints.length || !st.correctionActive.value"
                  @click="st.removePoints(deletablePoints)"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 11v6M14 11v6M6 7l1 12h10l1-12M9 7V4h6v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
                </button>
              </div>
            </div>
            <div class="row">
              <label class="label" for="contours">Contours</label>
              <ToggleSwitch v-model="correction.contours" name="contours" label="Contours (10 m)" class="control switch" />
            </div>
          </div>
          <p class="hint notice-card">
            {{ !canEditPoints ? 'Press Preview on the Map tab to edit the points.'
              : st.correctionBlocked.value ? 'The correction is off with Bathymetry. Set Bathymetry to None (Map tab) and preview again to use it.'
              : !correction.enabled ? 'Turn the correction on to edit the points.'
                : 'On the preview: double-click to add a point, drag to move, right-click or Delete to delete. Shift+click or Shift+drag selects several points; the depth then sets them all. Esc or a click elsewhere clears the selection. Corners stay at the corners. Contours every 10 m.' }}
          </p>
        </div>
      </template>

      <!-- Stage 7: Water Area Slope (always runs) -->
      <template v-else>
        <div class="section">
          <div class="section-head">
            <h3 class="section-title"><SectionIcon name="waves" />Shore profile</h3>
            <HelpTip label="Shore profile">The shape of the slope at the shoreline, for the ocean and fresh water separately: down into the water over the water width, and up onto the land over the land width. Along rivers and lakes, the land may be adjusted over 2 pixels or more so that the shoreline looks natural (0 turns this off). Drag the curve's points or pick a preset.</HelpTip>
            <button type="button" class="icon-button" title="Reset the shore profiles" aria-label="Reset shore profiles" @click="st.resetProfile()">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </div>
          <div class="segmented" role="group" aria-label="Water kind">
            <button type="button" :aria-pressed="editing === 'ocean'" :class="{ selected: editing === 'ocean' }" @click="editing = 'ocean'">Ocean</button>
            <button type="button" :aria-pressed="editing === 'fresh'" :class="{ selected: editing === 'fresh' }" @click="editing = 'fresh'">Fresh water</button>
          </div>
          <!-- Widths of the slope bands under a small heading (user decision 2026-12-07) -->
          <h4 id="slope-width" class="sub-title">Slope width</h4>
          <div class="rows" role="group" aria-labelledby="slope-width">
            <div v-for="x in profileFields" :key="`${editing}-${x.key}`" class="row">
              <label class="label" :for="`profile-${x.key}`">{{ x.label }}</label>
              <NumberInput v-model="x.target[x.key]" :input-id="`profile-${x.key}`" class="control field" :min="x.min" :max="x.max" :unit="x.unit" />
            </div>
          </div>
          <ProfileEditor v-model:water="waterStage[editing].water" v-model:land="waterStage[editing].land" class="profile" />
          <div class="rows">
            <label class="row" for="water-preset">
              <span class="label">Water preset</span>
              <SelectMenu id="water-preset" v-model="waterPreset" class="control" :options="presetOptions" placeholder="Custom" />
            </label>
            <label class="row" for="land-preset">
              <span class="label">Land preset</span>
              <SelectMenu id="land-preset" v-model="landPreset" class="control" :options="presetOptions" placeholder="Custom" />
            </label>
          </div>
        </div>
        <div class="section">
          <div class="section-head">
            <label class="section-title" for="thin-water"><SectionIcon name="stream" />Thin water channels</label>
            <HelpTip label="Thin water channels">Rivers narrower than about two samples break up or vanish at this resolution. This carves a channel along them, as deep as the fresh water profile would make it, and shallower where the river is narrower than a sample.</HelpTip>
            <ToggleSwitch v-model="water.thinWater" name="thin-water" label="Thin water channels" />
          </div>
        </div>
        <div class="section">
          <div class="section-head">
            <label class="section-title" for="water-lines"><SectionIcon name="polyline" />Water lines</label>
            <HelpTip label="Water lines">Carves channels along the waterway lines (streams and rivers drawn as lines, without an area) with the line width. Their slope into the water is a quarter of the fresh water width, but at least 10 m unless that is narrower, so that a wide slope for lakes does not leave them without depth.</HelpTip>
            <ToggleSwitch v-model="water.waterLines" name="water-lines" label="Water lines" />
            <button type="button" class="icon-button" title="Reset the line width" aria-label="Reset water lines" @click="st.resetWaterLines()">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </div>
          <div class="rows">
            <div class="row">
              <label class="label" for="line-width">Line width</label>
              <NumberInput v-model="water.lineWidth" input-id="line-width" class="control field" :min="1" :max="MAX_LINE_WIDTH_M" unit="m" />
            </div>
          </div>
        </div>
      </template>
    </section>
  </div>
</template>

<style lang="scss" scoped>
@use "@/assets/scss/panel" as panel;

@include panel.controls;
@include panel.sections;

// One label width for every section, so the fields line up from section to section
.rows {
  grid-template-columns: 6.5rem minmax(0, 1fr);
}

.pipeline-panel {
  display: flex;
  flex-direction: column;
  // Between the stage card and the stage settings
  gap: 1.5rem;
}

.stage-tabs {
  display: flex;
  flex-direction: column;
  gap: .125rem;
  // A card two tones lighter than the panel (user decision 2026-12-07)
  padding: .5rem;
  border-radius: 1rem;
  background-color: var(--md-sys-color-surface-container-highest);
}

.stage-tab {
  display: flex;
  align-items: center;
  gap: .625rem;
  border: none;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  font: inherit;
  text-align: left;
  padding: .375rem .75rem;
  border-radius: 9999px;
  cursor: pointer;

  &:hover {
    background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
  }

  // Same selected colors as the tab bar
  &.active {
    color: var(--md-ref-palette-secondary95);
    background-color: var(--md-sys-color-secondary-container);
  }
}

.stage-label {
  flex: 1 1 auto;
}

// Phones: one row scrolling sideways, no scrollbar (the cut-off tab shows there is more)
.stage-tabs.row {
  flex-direction: row;
  overflow-x: auto;
  scrollbar-width: none;
  padding: .375rem;
  border-radius: 9999px;

  .stage-tab {
    flex: none;
    white-space: nowrap;
    gap: .5rem;
  }
}

// On: filled primary; off: outline; always-run stages: empty space of the same width
.mark {
  flex: none;
  width: .5rem;
  height: .5rem;
  border-radius: 50%;

  &.on {
    background-color: var(--md-sys-color-primary);
  }

  &.off {
    box-shadow: inset 0 0 0 1.5px var(--md-sys-color-outline);
  }
}

// The erosion result is out of date (ADR 0015 §3)
.stale-dot {
  flex: none;
  width: .5rem;
  height: .5rem;
  border-radius: 50%;
  background-color: var(--md-custom-color-edit);
}

.stage-body {
  display: flex;
  flex-direction: column;
  gap: 2rem;
}

.error {
  color: var(--md-sys-color-error);
}

.update-row {
  display: flex;
  align-items: center;
  gap: .75rem;
}

.status {
  color: var(--md-sys-color-on-surface-variant);
  font-variant-numeric: tabular-nums;
}

// The developer profile editor at the panel width, with more room before the preset rows
.profile {
  margin-bottom: .5rem;

  :deep(.graph) {
    width: 100%;
    height: auto;
  }
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
