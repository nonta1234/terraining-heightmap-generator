<script setup lang="ts">
// Preview view controls (user decision 2026-12-07: type A). The same M3 vertical toolbar as the Map tab's controls, at
// the same place (bottom right), so the controls do not move between the tabs. Top to bottom: camera reset | 2D / 3D |
// height exaggeration (opens a vertical slider beside the toolbar) | colors (each click: grayscale, hypsometric,
// realistic) | water surface on / off | sky and haze on / off (3D, realistic colors only) |
// elevation contours (each click: none, 5, 10, 20, 50, 100 m) | border of the playable area on / off (CS1 / CS2 only).
// Where the stage is too low for it (phones) the toolbar lies along the bottom, as the Map tab's does (user decision
// 2026-12-20). Display only: nothing here changes the output
import { EXAGGERATION_STEPS } from '~/composables/usePreviewSession'

const session = usePreviewSession()

const is3d = computed(() => session.viewMode.value === '3d')
/** Names of the color modes in the button's title and label */
const COLOR_NAMES = { grayscale: 'grayscale', hypsometric: 'hypsometric', realistic: 'realistic' } as const
const NEXT_COLOR = { grayscale: 'hypsometric', hypsometric: 'realistic', realistic: 'grayscale' } as const
const colorName = computed(() => COLOR_NAMES[session.colorMode.value])
/** The sky and the haze are part of the realistic colors */
const skyAvailable = computed(() => session.colorMode.value === 'realistic')
/** Struck through: off by choice, not for want of the realistic colors */
const skyOff = computed(() => skyAvailable.value && !session.showSky.value)
const skyTitle = computed(() => {
  if (!skyAvailable.value) return 'The sky shows with the realistic colors'
  return session.showSky.value ? 'Hide the sky and the haze' : 'Show the sky and the haze'
})
const nextColorName = computed(() => COLOR_NAMES[NEXT_COLOR[session.colorMode.value]])

// Height exaggeration popover
const sliderOpen = ref(false)
const rootRef = ref<HTMLElement>()
const heightButton = ref<HTMLButtonElement>()
const sliderRef = ref<HTMLInputElement>()
const resetRef = ref<HTMLButtonElement>()
const colorButton = ref<HTMLButtonElement>()
const contourLabel = computed(() => session.contourStep.value ? `Contours every ${session.contourStep.value} m` : 'Contours off')
/** Off on the correction point editing screen (the choice comes back after it) */
const contoursShown = computed(() => !session.contourSuppressed.value && session.contourStep.value > 0)
const formatX = (v: number) => `×${Number.isInteger(v) ? v : v.toFixed(1)}`
// The slider moves over the indices of the steps, as they are not evenly spaced (×0.1, ×0.5, ×1, ...)
const sliderMax = EXAGGERATION_STEPS.length - 1
const sliderIndex = computed(() => EXAGGERATION_STEPS.indexOf(session.exaggeration.value))
const onSlider = (e: Event) => session.setExaggeration(EXAGGERATION_STEPS[Number((e.target as HTMLInputElement).value)]!)

// Opening focuses the slider (by click or keyboard), so the arrow keys move it at once (user decision 2026-12-09).
// The focus ring only when opened from the keyboard (a click without a pointer has detail 0)
const toggleSlider = (e: MouseEvent) => {
  sliderOpen.value = !sliderOpen.value
  if (sliderOpen.value) nextTick(() => sliderRef.value?.focus({ focusVisible: e.detail === 0 }))
}

const close = () => {
  sliderOpen.value = false
}
const onDocumentPointer = (e: PointerEvent) => {
  if (sliderOpen.value && !rootRef.value?.contains(e.target as Node)) close()
}
const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && sliderOpen.value) {
    close()
    heightButton.value?.focus()
  }
}
// The card comes before the toolbar in the DOM (it sits left of it), so Tab would leave it for the toolbar's top. Tab
// goes on as if the card were right after the height button: forward to the colors button, back to the height button
const onCardKeydown = (e: KeyboardEvent) => {
  if (e.key !== 'Tab') return
  const last = resetRef.value && !resetRef.value.disabled ? resetRef.value : sliderRef.value
  if (!e.shiftKey && e.target === last) {
    e.preventDefault()
    close()
    colorButton.value?.focus()
  } else if (e.shiftKey && e.target === sliderRef.value) {
    e.preventDefault()
    heightButton.value?.focus()
  }
}
/** Focus moved to another control (not into nowhere, as a click on a button does in Safari): close the card */
const onCardFocusout = (e: FocusEvent) => {
  const to = e.relatedTarget as Node | null
  if (to && !(e.currentTarget as HTMLElement).contains(to) && to !== heightButton.value) close()
}
onMounted(() => document.addEventListener('pointerdown', onDocumentPointer))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocumentPointer))
</script>

<template>
  <div ref="rootRef" class="view-controls" @keydown="onKeydown">
    <div
      v-if="sliderOpen"
      id="exaggeration-popover"
      class="slider-card"
      role="group"
      aria-label="Height exaggeration"
      @keydown="onCardKeydown"
      @focusout="onCardFocusout"
    >
      <output class="slider-value" for="exaggeration">{{ formatX(session.exaggeration.value) }}</output>
      <input
        id="exaggeration"
        ref="sliderRef"
        class="slider"
        type="range"
        min="0"
        :max="sliderMax"
        step="1"
        :value="sliderIndex"
        aria-label="Height exaggeration"
        :aria-valuetext="formatX(session.exaggeration.value)"
        :style="{ '--fill': `${sliderIndex / sliderMax * 100}%` }"
        @input="onSlider"
      >
      <button ref="resetRef" type="button" class="slider-reset" title="Back to ×1" :disabled="session.exaggeration.value === 1" @click="session.setExaggeration(1)">×1</button>
    </div>

    <div class="toolbar" role="toolbar" aria-label="View controls" aria-orientation="vertical">
      <button type="button" class="tool" title="Reset the camera" aria-label="Reset camera" @click="session.resetCamera()">
        <!-- Center focus -->
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /><circle cx="12" cy="12" r="2.5" fill="currentColor" /></svg>
      </button>
      <span class="divider" aria-hidden="true"></span>
      <button
        type="button"
        class="tool text"
        :title="is3d ? 'Show in 2D' : 'Show in 3D'"
        :aria-label="is3d ? '3D view, switch to 2D' : '2D view, switch to 3D'"
        @click="session.setViewMode(is3d ? '2d' : '3d')"
      >
        {{ is3d ? '3D' : '2D' }}
      </button>
      <button
        ref="heightButton"
        type="button"
        class="tool"
        :class="{ selected: sliderOpen }"
        title="Height exaggeration"
        aria-label="Height exaggeration"
        aria-controls="exaggeration-popover"
        :aria-expanded="sliderOpen"
        @click="toggleSlider"
      >
        <!-- Up-down arrow beside a mountain -->
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4v16M2.5 6.5 5 4l2.5 2.5M2.5 17.5 5 20l2.5-2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /><path d="M9 20l4.5-11 2.5 5 1.5-2L22 20z" fill="currentColor" /></svg>
        <span v-if="session.exaggeration.value !== 1" class="badge">{{ formatX(session.exaggeration.value) }}</span>
      </button>
      <span class="divider" aria-hidden="true"></span>
      <button
        ref="colorButton"
        type="button"
        class="tool"
        :title="`Colors: ${colorName} (switch to ${nextColorName})`"
        :aria-label="`Colors: ${colorName}, switch to ${nextColorName}`"
        @click="session.cycleColorMode()"
      >
        <!-- The current colors: a gray or a colored disc, or a small landscape in the same disc for realistic -->
        <span class="swatch" :class="session.colorMode.value" aria-hidden="true">
          <svg v-if="session.colorMode.value === 'realistic'" viewBox="0 0 18 18">
            <path d="M0 0h18v18H0z" fill="#2f78b7" />
            <path d="M1 15 9 3.5 17 15z" fill="#625e5a" />
            <path d="M9 3.5 5.9 8l1.7 1 1.4-1.2L10.4 9l1.7-1z" fill="#f0f2f5" />
            <path d="M0 12.5q4.5-2 9-.5t9-.5V18H0z" fill="#23531f" />
          </svg>
        </span>
      </button>
      <button
        type="button"
        class="tool"
        :title="session.showWater.value ? 'Hide the water surface' : 'Show the water surface'"
        aria-label="Water surface"
        :aria-pressed="session.showWater.value"
        @click="session.setShowWater(!session.showWater.value)"
      >
        <!-- Three waves, struck through when hidden: with a gap beside the stroke, and without the ends that would be left as specks -->
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <mask id="water-gap" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
            <path d="M0 0h24v24H0z" fill="#fff" />
            <path d="M4 4l16 16" stroke="#000" stroke-width="5" stroke-linecap="round" />
          </mask>
          <path v-if="session.showWater.value" d="M3 7q2.25-3 4.5 0t4.5 0 4.5 0 4.5 0M3 12.5q2.25-3 4.5 0t4.5 0 4.5 0 4.5 0M3 18q2.25-3 4.5 0t4.5 0 4.5 0 4.5 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
          <path v-else d="M7.5 7q2.25 3 4.5 0t4.5 0 4.5 0M3 12.5q2.25-3 4.5 0t4.5 0 4.5 0 4.5 0M3 18q2.25-3 4.5 0t4.5 0 4.5 0" mask="url(#water-gap)" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
          <path v-if="!session.showWater.value" d="M4 4l16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        </svg>
      </button>
      <button
        type="button"
        class="tool"
        :title="skyTitle"
        aria-label="Sky and haze"
        :aria-pressed="skyAvailable && session.showSky.value"
        :disabled="!skyAvailable"
        @click="session.setShowSky(!session.showSky.value)"
      >
        <!-- The sun with two lines of haze before it, struck through when off (not while disabled) as the waves -->
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <mask id="sky-gap" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
            <path d="M0 0h24v24H0z" fill="#fff" />
            <path d="M4 4l16 16" stroke="#000" stroke-width="5" stroke-linecap="round" />
          </mask>
          <mask id="sun-cut" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
            <path d="M0 0h24v24H0z" fill="#fff" />
            <path d="M3 15.5h9M6 19.5h10" stroke="#000" stroke-width="5.6" stroke-linecap="round" />
            <path v-if="skyOff" d="M0 0v24h24z" fill="#000" />
          </mask>
          <g :mask="skyOff ? 'url(#sky-gap)' : undefined" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <circle cx="13.5" cy="10.5" r="5.3" fill="currentColor" stroke="none" mask="url(#sun-cut)" />
            <path d="M6.3 10.5H4.6M13.5 3.3V1.6M18.6 5.4l1.2-1.2M20.7 10.5h1.7" />
            <path v-if="!skyOff" d="M8.4 5.4 7.2 4.2M18.6 15.6l1.2 1.2" />
            <path d="M3 15.5h9M6 19.5h10" />
          </g>
          <path v-if="skyOff" d="M4 4l16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        </svg>
      </button>
      <button
        type="button"
        class="tool"
        :title="session.contourSuppressed.value ? 'Contours are off while editing the depth points' : `${contourLabel} (click for the next interval)`"
        :aria-label="`Elevation contours: ${contoursShown ? `every ${session.contourStep.value} m` : 'off'}`"
        :aria-pressed="contoursShown"
        :disabled="session.contourSuppressed.value"
        @click="session.cycleContourStep()"
      >
        <!-- Nested contour rings -->
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5c4.8 0 8.5 3.4 8.5 8 0 4.9-3.9 9-8.8 9S3.5 16.6 3.5 12c0-4.8 3.7-8.5 8.5-8.5z" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M12 8c2.6 0 4.5 1.8 4.5 4.1 0 2.5-2 4.4-4.6 4.4S7.5 14.6 7.5 12.3C7.5 9.8 9.5 8 12 8z" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="12" cy="12.2" r="1.3" fill="currentColor" /></svg>
        <span v-if="contoursShown" class="badge">{{ session.contourStep.value }}m</span>
      </button>
      <button
        v-if="session.hasPlayArea.value"
        type="button"
        class="tool"
        :title="session.showPlayArea.value ? 'Hide the playable area' : 'Show the playable area'"
        aria-label="Playable area"
        :aria-pressed="session.showPlayArea.value"
        @click="session.setShowPlayArea(!session.showPlayArea.value)"
      >
        <!-- A dashed square inside the area, struck through when hidden as the waves -->
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <mask id="play-gap" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
            <path d="M0 0h24v24H0z" fill="#fff" />
            <path d="M4 4l16 16" stroke="#000" stroke-width="5" stroke-linecap="round" />
          </mask>
          <g :mask="session.showPlayArea.value ? undefined : 'url(#play-gap)'" fill="none" stroke="currentColor">
            <rect x="3" y="3" width="18" height="18" rx="2" stroke-width="1.6" />
            <path d="M7.5 10V7.5H10M14 7.5h2.5V10M16.5 14v2.5H14M10 16.5H7.5V14" stroke-width="2" />
          </g>
          <path v-if="!session.showPlayArea.value" d="M4 4l16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        </svg>
      </button>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.view-controls {
  display: flex;
  align-items: flex-end;
  gap: .5rem;
}

// Same pill as the Map tab's toolbar (MapBox.vue #map): surface-container, 40px buttons, 8px at both ends
.toolbar {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 8px 4px;
  border-radius: 9999px;
  background: var(--md-sys-color-surface-container);
  box-shadow: 0 2px 6px 2px rgb(0 0 0 / 15%);
}

.divider {
  align-self: stretch;
  height: 1px;
  margin: 2px 6px;
  background: var(--md-sys-color-outline-variant);
}

.tool {
  position: relative;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: 9999px;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  font: inherit;
  cursor: pointer;

  svg {
    width: 20px;
    height: 20px;
  }

  &.text {
    font-size: 13px;
    font-weight: 700;
    letter-spacing: .02em;
  }

  &:hover:not(:disabled) {
    background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }

  // M3 disabled icon button: on-surface at 38%
  &:disabled {
    color: color-mix(in srgb, var(--md-sys-color-on-surface) 38%, transparent);
    cursor: default;
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: -2px;
  }

  // The slider is open
  &.selected {
    background-color: var(--md-sys-color-secondary-container);
    color: var(--md-ref-palette-secondary95);
  }
}

// Exaggeration other than ×1, so it is seen with the slider closed
.badge {
  position: absolute;
  top: 1px;
  right: -2px;
  padding: 0 4px;
  border-radius: 9999px;
  background: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
  font-size: 10px;
  font-weight: 700;
  line-height: 14px;
  pointer-events: none;
}

.swatch {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1.5px var(--md-sys-color-on-surface-variant);
  // Split in two by a diagonal (user decision 2026-12-07): grayscale near white / dark gray
  background: linear-gradient(135deg, #e8e8e8 50%, #4a4a4a 50%);

  // Color: light green / earth
  &.hypsometric {
    background: linear-gradient(135deg, #a8d16a 50%, #9a6b45 50%);
  }

  // Realistic: a landscape instead of the two halves (user decision 2026-12-15), under the same ring
  &.realistic {
    position: relative;
    overflow: hidden;
    background: none;
    box-shadow: none;

    svg {
      display: block;
      width: 100%;
      height: 100%;
    }

    &::after {
      content: '';
      position: absolute;
      inset: 0;
      border-radius: inherit;
      box-shadow: inset 0 0 0 1.5px var(--md-sys-color-on-surface-variant);
    }
  }
}

// Vertical slider card beside the toolbar, bottom-aligned with it
.slider-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: .5rem;
  width: 56px;
  padding: .75rem 0;
  border-radius: 1rem;
  background: var(--md-sys-color-surface-container);
  box-shadow: 0 2px 6px 2px rgb(0 0 0 / 15%);
}

.slider-value {
  color: var(--md-sys-color-on-surface);
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

// M3 slider, vertical (bottom = ×0.1)
.slider {
  --track: 4px;

  writing-mode: vertical-lr;
  direction: rtl;
  width: 20px;
  height: 160px;
  margin: 0;
  background: transparent;
  appearance: none;
  cursor: pointer;

  // Active part from the bottom up to the value (--fill), the rest inactive
  &::-webkit-slider-runnable-track {
    width: var(--track);
    border-radius: 9999px;
    background: linear-gradient(to top, var(--md-sys-color-primary) var(--fill), var(--md-sys-color-secondary-container) var(--fill));
  }

  &::-moz-range-track {
    width: var(--track);
    border-radius: 9999px;
    background: var(--md-sys-color-secondary-container);
  }

  &::-moz-range-progress {
    width: var(--track);
    border-radius: 9999px;
    background: var(--md-sys-color-primary);
  }

  &::-webkit-slider-thumb {
    width: 20px;
    height: 20px;
    margin-left: calc((var(--track) - 20px) / 2);
    border-radius: 50%;
    background: var(--md-sys-color-primary);
    appearance: none;
  }

  &::-moz-range-thumb {
    width: 20px;
    height: 20px;
    border: none;
    border-radius: 50%;
    background: var(--md-sys-color-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: 4px;
    border-radius: 4px;
  }
}

.slider-reset {
  height: 28px;
  padding: 0 .625rem;
  border: none;
  border-radius: 9999px;
  background: transparent;
  color: var(--md-sys-color-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;

  &:hover:not(:disabled) {
    background-color: color-mix(in srgb, var(--md-sys-color-primary) 8%, transparent);
  }

  &:disabled {
    color: color-mix(in srgb, var(--md-sys-color-on-surface) 38%, transparent);
    cursor: default;
  }
}
// The stage (PreviewViewport.vue) is lower than the toolbar with its margins: a row along the bottom
@container (max-height: 387px) {
  .toolbar {
    flex-direction: row;
    max-width: calc(100cqw - 1.5rem);
    padding: 4px 8px;
  }

  // Closer together where even the row is too long
  .tool {
    flex: 0 1 40px;
    min-width: 0;
  }

  .divider {
    flex: none;
    width: 1px;
    height: auto;
    margin: 6px 2px;
  }

  // Over the height button, as high as the stage allows
  .slider-card {
    position: absolute;
    bottom: calc(100% + .5rem);
    left: 91px;
  }

  .slider {
    height: min(160px, 100cqh - 180px);
  }
}
</style>
