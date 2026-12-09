<script setup lang="ts">
// Ver3 UI shell. Colors are Material 3 roles (--md-sys-color-*, m3-theme.css): surfaces are told apart by tone,
// not by borders or shadows. The side panel width follows the 2026-12-01 wireframe.
const { phase, stage, setPhase } = useV3Phase()
const { compact, stacked } = useV3Layout()
const mapbox = useMapbox()
const session = usePreviewSession()
// Closing or reloading the page asks first while a download runs or a downloaded file is not saved yet
useLeaveGuard()

// Phones (compact): the coordinates and the search open in a strip under the header, from two header buttons (mobile
// layout, user decision 2026-12-08). One strip at a time
const coordsOpen = ref(false)
const searchOpen = ref(false)
// The strip is under the header, after the tabs in the focus order. Opened from the keyboard (a click without a pointer
// has detail 0), the focus moves into it; a tap leaves it on the button, so the phone's keyboard does not pop up just
// to read the coordinates
const toggleCoords = async (e: MouseEvent) => {
  coordsOpen.value = !coordsOpen.value
  if (!coordsOpen.value) return
  searchOpen.value = false
  if (e.detail !== 0) return
  await nextTick()
  document.querySelector<HTMLInputElement>('.v3-drawer input')?.focus()
}
const toggleSearch = async () => {
  searchOpen.value = !searchOpen.value
  if (!searchOpen.value) return
  coordsOpen.value = false
  await nextTick()
  document.querySelector<HTMLInputElement>('.v3-drawer .place-search input')?.focus()
}
// No search on the preview stage (as on wide windows)
watch(stage, (s) => {
  if (s !== 'map') searchOpen.value = false
})
watch(compact, (c) => {
  if (!c) coordsOpen.value = searchOpen.value = false
})

/** The coordinates button: the center and rotation the fields show (map) or the last Preview fetched */
const coordsSummary = computed(() => {
  if (stage.value === 'map') {
    const s = mapbox.value.settings
    return `${s.lng.toFixed(4)}, ${s.lat.toFixed(4)} · ${s.angle.toFixed(1)}°`
  }
  const p = session.shownSnapshot.value
  return p ? `${p.lng.toFixed(4)}, ${p.lat.toFixed(4)} · ${p.angle.toFixed(1)}°` : 'No preview'
})

// Narrow portrait (stacked): the boundary between the stage and the side panel is dragged; the panel's share of the
// height is kept per browser, and gives way to the stage's minimum height
const SPLIT_KEY = 'terraining-v3-split'
const SPLIT_MIN = 0.2
const SPLIT_MAX = 0.8
/** The stage keeps at least this height (the map toolbar and the attribution fit, user decision 2026-12-08); the same
 * value is the stage row's minimum in the CSS */
const STAGE_MIN_PX = 304
const clampSplit = (v: number) => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, v))
/** Largest share the panel can take now without the stage going under STAGE_MIN_PX */
const splitLimit = () => {
  const m = main.value
  const stageEl = m?.querySelector('.v3-stage')
  const sideEl = m?.querySelector('.v3-side')
  if (!m || !stageEl || !sideEl) return SPLIT_MAX
  const free = stageEl.getBoundingClientRect().height + sideEl.getBoundingClientRect().height - STAGE_MIN_PX
  return Math.max(SPLIT_MIN, free / m.getBoundingClientRect().height)
}
const split = ref(0.4)
const main = ref<HTMLElement>()
let dragging = false
const onSplitDown = (e: PointerEvent) => {
  dragging = true
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
const onSplitMove = (e: PointerEvent) => {
  if (!dragging || !main.value) return
  const r = main.value.getBoundingClientRect()
  split.value = Math.min(splitLimit(), clampSplit((r.bottom - e.clientY) / r.height))
}
const onSplitUp = () => {
  if (!dragging) return
  dragging = false
  localStorage.setItem(SPLIT_KEY, split.value.toFixed(3))
}
const onSplitKey = (e: KeyboardEvent) => {
  const step = e.key === 'ArrowUp' ? 0.05 : e.key === 'ArrowDown' ? -0.05 : 0
  if (!step) return
  e.preventDefault()
  split.value = Math.min(splitLimit(), clampSplit(split.value + step))
  localStorage.setItem(SPLIT_KEY, split.value.toFixed(3))
}

// Mark the page for the M3 look of the shared components (assets/scss/v3-components.scss): their menus are
// teleported to <body> and the map style menu is a separate app, so a class on <html> reaches them all
// mapbox-gl redraws only on window resizes: the stage also changes size with the split handle and the header strip,
// so the map is resized whenever the stage is (once per frame)
const stageBox = ref<HTMLElement>()
let stageObserver: ResizeObserver | undefined
let resizeFrame = 0
onMounted(() => {
  stageObserver = new ResizeObserver(() => {
    cancelAnimationFrame(resizeFrame)
    resizeFrame = requestAnimationFrame(() => mapbox.value.map?.resize())
  })
  if (stageBox.value) stageObserver.observe(stageBox.value)
})
onBeforeUnmount(() => {
  stageObserver?.disconnect()
  cancelAnimationFrame(resizeFrame)
})

onMounted(() => {
  document.documentElement.classList.add('ui-v3')
  const saved = Number(localStorage.getItem(SPLIT_KEY))
  if (saved) split.value = clampSplit(saved)
})
onBeforeUnmount(() => document.documentElement.classList.remove('ui-v3'))
</script>

<template>
  <div class="v3-app">
    <header class="v3-header" :class="{ compact }">
      <!-- The brand goes back to the Map tab, like a home link -->
      <button type="button" class="v3-brand" title="Go to Map" @click="setPhase('map')">
        <BrandIcon class="v3-brand-icon" />
        <span class="v3-brand-name">Terraining</span>
      </button>
      <!-- Everything right of the brand wraps inside this box, so nothing goes under the brand -->
      <div class="v3-header-main">
        <template v-if="!compact">
          <HeaderCoords />
          <!-- The preview tabs show the fetched area: no search there (user decision 2026-12-07) -->
          <PlaceSearch v-if="stage === 'map'" />
        </template>
        <template v-else>
          <button
            type="button"
            class="v3-coords-toggle"
            :class="{ open: coordsOpen }"
            :aria-expanded="coordsOpen"
            aria-controls="v3-drawer"
            :aria-label="`Coordinates: ${coordsSummary}`"
            @click="toggleCoords"
          >
            <span class="v3-coords-text">{{ coordsSummary }}</span>
            <svg class="v3-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
          <button
            v-if="stage === 'map'"
            type="button"
            class="v3-icon-button"
            :class="{ open: searchOpen }"
            :aria-expanded="searchOpen"
            aria-controls="v3-drawer"
            aria-label="Search place"
            @click="toggleSearch"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2" /><path d="M15 15l5.5 5.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
          </button>
        </template>
        <PhaseTabs class="v3-tabs" />
      </div>
    </header>
    <!-- Phones: the fields of the header buttons -->
    <div v-if="compact && (coordsOpen || searchOpen)" id="v3-drawer" class="v3-drawer">
      <HeaderCoords v-if="coordsOpen" />
      <PlaceSearch v-else-if="searchOpen && stage === 'map'" class="v3-drawer-search" />
    </div>
    <main ref="main" class="v3-main" :style="{ '--v3-split': split }">
      <section ref="stageBox" class="v3-stage" aria-label="Stage">
        <!-- Both stages stay mounted: the map and the 3D viewer keep their state across tabs -->
        <MapStage v-show="stage === 'map'" :visible="stage === 'map'" />
        <PreviewStage v-show="stage === 'preview'" />
      </section>
      <!-- Focus order follows the narrow portrait layout (stage, boundary, status, panel); the grid areas place them, so
           on wide windows the status bar still comes right after the stage it is under -->
      <!-- Narrow portrait: drag (or arrow keys) to share the height between the stage and the panel -->
      <div
        v-if="stacked"
        class="v3-split"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the side panel"
        :aria-valuenow="Math.round(split * 100)"
        aria-valuemin="20"
        aria-valuemax="80"
        tabindex="0"
        @pointerdown="onSplitDown"
        @pointermove="onSplitMove"
        @pointerup="onSplitUp"
        @pointercancel="onSplitUp"
        @keydown="onSplitKey"
      >
        <span class="v3-split-grip" aria-hidden="true"></span>
      </div>
      <StatusBar class="v3-status" />
      <aside class="v3-side" aria-label="Side panel">
        <AreaPanel v-if="phase === 'map'" />
        <PipelinePanel v-else-if="phase === 'modify'" />
        <ExportPanel v-else-if="phase === 'download'" />
        <SettingsPanel v-else />
      </aside>
    </main>
    <ConfirmDialog />
  </div>
</template>

<style lang="scss" scoped>
.v3-app {
  display: flex;
  flex-direction: column;
  height: 100dvh;
  overflow: hidden;
  color: var(--md-sys-color-on-surface);
  // Inter at 14px is the base of the whole Ver3 UI (numbers use tabular-nums where they line up)
  font-family: 'Inter', sans-serif;
  font-size: 14px;
}

.v3-header {
  display: flex;
  align-items: flex-start;
  gap: 1rem;
  flex: 0 0 auto;
  padding: .375rem 1rem;
  min-height: 3.25rem;
  // Same surface as the side panel and the status bar (user decision 2026-12-06): the stage is the only darker area
  background: var(--md-sys-color-surface-container);
}

// The coordinates on the left, the phase tabs on the right. When the window is too narrow for one row, the tabs wrap
// under the coordinates (still right-aligned by their auto margin); narrower still, the rotation / zoom pair wraps too
// (HeaderCoords has one root per pair), then each field. All of it stays right of the brand
.v3-header-main {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .5rem 1rem;
}

.v3-brand {
  display: flex;
  align-items: center;
  gap: .5rem;
  border: none;
  border-radius: .5rem;
  padding: .25rem .375rem;
  margin-left: -.375rem;
  background: transparent;
  color: inherit;
  font: inherit;
  // The brand keeps 16px above the 14px base
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;
  // As tall as the first row of fields / tabs, so the brand stays centered on it when the rest wraps
  min-height: 2.375rem;

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: 0;
  }
}

// Phones: the mark only, so the fields and the tabs keep a usable width beside it
@media (max-width: 479px) {
  .v3-brand-name {
    display: none;
  }
}

.v3-tabs {
  margin-left: auto;
}

.v3-brand-icon {
  // primary, not a green role: a green mountain mark reads too close to the Nuxt logo
  color: var(--md-sys-color-primary);
}

.v3-main {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 22rem;
  grid-template-rows: minmax(0, 1fr) auto;
  grid-template-areas:
    "stage side"
    "status side";
}

.v3-stage {
  grid-area: stage;
  position: relative;
  overflow: hidden;
}

.v3-side {
  grid-area: side;
  overflow-y: auto;
  // 3rem at the bottom, so the last item does not sit on the edge when scrolled down (user decision 2026-12-07)
  padding: 1rem 1rem 3rem;
  background: var(--md-sys-color-surface-container);
}

.v3-status {
  grid-area: status;
}

// Narrow portrait (STACKED_QUERY): the side panel goes under the stage (landscape keeps it on the right), its height
// share set by the boundary handle
@media (orientation: portrait) and (max-width: 767px) {
  .v3-main {
    grid-template-columns: minmax(0, 1fr);
    // The stage at least STAGE_MIN_PX (70% of the height on very short windows); the panel gives way
    grid-template-rows: minmax(min(304px, 70%), 1fr) auto auto minmax(0, calc(var(--v3-split, .4) * 100%));
    grid-template-areas:
      "stage"
      "split"
      "status"
      "side";
  }
}

// Short landscape phones: a narrower panel, so the stage keeps more than half the width
@media (max-height: 499px) and (orientation: landscape) {
  .v3-main {
    grid-template-columns: minmax(0, 1fr) 18rem;
  }
}

.v3-split {
  grid-area: split;
  display: grid;
  place-items: center;
  height: 1rem;
  background: var(--md-sys-color-surface-container);
  cursor: row-resize;
  // The page does not scroll or zoom while the boundary is dragged
  touch-action: none;

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: -2px;
  }
}

// M3 bottom sheet drag handle: 32 × 4, on-surface-variant
.v3-split-grip {
  width: 2rem;
  height: .25rem;
  border-radius: 9999px;
  background: var(--md-sys-color-on-surface-variant);
  opacity: .6;
}

// Phones (COMPACT_QUERY): one row of buttons beside the brand mark; in portrait the tabs take a full-width second row
.v3-header.compact {
  padding: .375rem .75rem;
  gap: .5rem;

  flex-wrap: wrap;
  align-items: center;

  .v3-brand-name {
    display: none;
  }

  // The buttons and the tabs become items of the header itself, so the tabs' row starts at the left edge
  .v3-header-main {
    display: contents;
  }
}

@media (orientation: portrait) {
  .v3-header.compact .v3-tabs {
    flex: 1 1 100%;
    margin-left: 0;

    :deep(.phase-tab) {
      flex: 1 1 0;
    }
  }
}

.v3-coords-toggle {
  display: flex;
  align-items: center;
  gap: .25rem;
  // Basis 0: the button shrinks (its text cut with an ellipsis) instead of pushing the search button to another row
  flex: 1 1 0;
  min-width: 0;
  height: 2.25rem;
  padding: 0 .5rem 0 .75rem;
  border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: 9999px;
  background: transparent;
  color: var(--md-sys-color-on-surface);
  font: inherit;
  font-variant-numeric: tabular-nums;
  cursor: pointer;

  &.open {
    border-color: var(--md-sys-color-primary);

    .v3-chevron {
      transform: rotate(180deg);
    }
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
  }
}

// Landscape: the button only as wide as its text, the tabs right after
@media (orientation: landscape) {
  .v3-coords-toggle {
    flex: 0 1 auto;
  }
}

.v3-coords-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}

.v3-chevron {
  flex: none;
  width: 1.25rem;
  height: 1.25rem;
  color: var(--md-sys-color-on-surface-variant);
  transition: transform .15s;
}

.v3-icon-button {
  display: grid;
  place-items: center;
  flex: none;
  width: 2.25rem;
  height: 2.25rem;
  padding: 0;
  border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: 9999px;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;

  svg {
    width: 1.125rem;
    height: 1.125rem;
  }

  &.open {
    border-color: var(--md-sys-color-primary);
    color: var(--md-sys-color-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
  }
}

// The strip under the header: the same surface, the fields wrapping
.v3-drawer {
  display: flex;
  flex-wrap: wrap;
  gap: .5rem;
  flex: 0 0 auto;
  padding: 0 .75rem .5rem;
  background: var(--md-sys-color-surface-container);
}

.v3-drawer-search {
  flex: 1 1 100%;

  :deep(.input) {
    flex: 1 1 auto;
    width: auto;
    min-width: 0;
  }
}
</style>

<style lang="scss" src="~/assets/scss/v3-components.scss"></style>
