<script setup lang="ts">
// App shell. Colors are Material 3 roles (--md-sys-color-*, m3-theme.css): surfaces are told apart by tone,
// not by borders or shadows. The side panel width follows the 2026-12-01 wireframe.
const { tab, viewport, setTab } = useTab()
const { compact, stacked } = useViewport()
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
  document.querySelector<HTMLInputElement>('.shell-drawer input')?.focus()
}
const toggleSearch = async () => {
  searchOpen.value = !searchOpen.value
  if (!searchOpen.value) return
  coordsOpen.value = false
  await nextTick()
  document.querySelector<HTMLInputElement>('.shell-drawer .place-search input')?.focus()
}
// No search on the preview viewport (as on wide windows)
watch(viewport, (s) => {
  if (s !== 'map') searchOpen.value = false
})
watch(compact, (c) => {
  if (!c) coordsOpen.value = searchOpen.value = false
})

/** The coordinates button: the center and rotation the fields show (map) or the last Preview fetched */
const coordsSummary = computed(() => {
  if (viewport.value === 'map') {
    const s = useArea()
    return `${s.lng.toFixed(4)}, ${s.lat.toFixed(4)} · ${s.angle.toFixed(1)}°`
  }
  const p = session.shownSnapshot.value
  return p ? `${p.lng.toFixed(4)}, ${p.lat.toFixed(4)} · ${p.angle.toFixed(1)}°` : 'No preview'
})

// Narrow portrait (stacked): the boundary between the viewport and the side panel is dragged; the panel's share of the
// height is kept per browser, and gives way to the viewport's minimum height
const SPLIT_KEY = 'terraining-split'
const SPLIT_MIN = 0.2
const SPLIT_MAX = 0.8
/** The viewport keeps at least this height (the map toolbar and the attribution fit, user decision 2026-12-08); the same
 * value is the viewport row's minimum in the CSS */
const VIEWPORT_MIN_PX = 304
const clampSplit = (v: number) => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, v))
/** Largest share the panel can take now without the viewport going under VIEWPORT_MIN_PX */
const splitLimit = () => {
  const m = main.value
  const viewportEl = m?.querySelector('.shell-viewport')
  const sideEl = m?.querySelector('.shell-side')
  if (!m || !viewportEl || !sideEl) return SPLIT_MAX
  const free = viewportEl.getBoundingClientRect().height + sideEl.getBoundingClientRect().height - VIEWPORT_MIN_PX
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

// mapbox-gl redraws only on window resizes: the viewport also changes size with the split handle and the header strip,
// so the map is resized whenever the viewport is (once per frame)
const viewportBox = ref<HTMLElement>()
let viewportObserver: ResizeObserver | undefined
let resizeFrame = 0
onMounted(() => {
  viewportObserver = new ResizeObserver(() => {
    cancelAnimationFrame(resizeFrame)
    resizeFrame = requestAnimationFrame(() => mapbox.value.map?.resize())
  })
  if (viewportBox.value) viewportObserver.observe(viewportBox.value)
})
onBeforeUnmount(() => {
  viewportObserver?.disconnect()
  cancelAnimationFrame(resizeFrame)
})

// Mark the page for the M3 look of the shared components (assets/scss/m3-components.scss): their menus are
// teleported to <body> and the map style menu is a separate app, so a class on <html> reaches them all. The saved
// split comes back here too
onMounted(() => {
  document.documentElement.classList.add('ui-m3')
  const saved = Number(localStorage.getItem(SPLIT_KEY))
  if (saved) split.value = clampSplit(saved)
})
onBeforeUnmount(() => document.documentElement.classList.remove('ui-m3'))
</script>

<template>
  <div class="shell">
    <header class="shell-header" :class="{ compact }">
      <!-- The brand goes back to the Map tab, like a home link -->
      <button type="button" class="shell-brand" title="Go to Map" @click="setTab('map')">
        <BrandIcon class="shell-brand-icon" />
        <span class="shell-brand-name">Terraining</span>
      </button>
      <!-- Everything right of the brand wraps inside this box, so nothing goes under the brand -->
      <div class="shell-header-main">
        <template v-if="!compact">
          <HeaderCoords />
          <!-- The preview tabs show the fetched area: no search there (user decision 2026-12-07) -->
          <PlaceSearch v-if="viewport === 'map'" />
        </template>
        <template v-else>
          <button
            type="button"
            class="shell-coords-toggle"
            :class="{ open: coordsOpen }"
            :aria-expanded="coordsOpen"
            aria-controls="shell-drawer"
            :aria-label="`Coordinates: ${coordsSummary}`"
            @click="toggleCoords"
          >
            <span class="shell-coords-text">{{ coordsSummary }}</span>
            <svg class="shell-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
          <button
            v-if="viewport === 'map'"
            type="button"
            class="shell-icon-button"
            :class="{ open: searchOpen }"
            :aria-expanded="searchOpen"
            aria-controls="shell-drawer"
            aria-label="Search place"
            @click="toggleSearch"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2" /><path d="M15 15l5.5 5.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
          </button>
        </template>
        <!-- The tabs and, right of them, the link to the repository -->
        <div class="shell-tabs">
          <TabBar class="shell-tab-bar" />
          <a
            class="shell-help"
            href="https://github.com/nonta1234/terraining-heightmap-generator"
            target="_blank"
            rel="noopener noreferrer"
            title="Help (GitHub)"
            aria-label="Help (GitHub, opens in a new tab)"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /><circle cx="12" cy="17" r="1.1" fill="currentColor" /></svg>
          </a>
        </div>
      </div>
    </header>
    <!-- Phones: the fields of the header buttons -->
    <div v-if="compact && (coordsOpen || searchOpen)" id="shell-drawer" class="shell-drawer">
      <HeaderCoords v-if="coordsOpen" />
      <PlaceSearch v-else-if="searchOpen && viewport === 'map'" class="shell-drawer-search" />
    </div>
    <main ref="main" class="shell-main" :style="{ '--shell-split': split }">
      <section ref="viewportBox" class="shell-viewport" aria-label="Viewport">
        <!-- Both viewports stay mounted: the map and the 3D viewer keep their state across tabs -->
        <MapViewport v-show="viewport === 'map'" :visible="viewport === 'map'" />
        <PreviewViewport v-show="viewport === 'preview'" />
        <FpsMeter />
        <ForestDevPanel />
      </section>
      <!-- Focus order follows the narrow portrait layout (viewport, boundary, status, panel); the grid areas place them, so
           on wide windows the status bar still comes right after the viewport it is under -->
      <!-- Narrow portrait: drag (or arrow keys) to share the height between the viewport and the panel -->
      <div
        v-if="stacked"
        class="shell-split"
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
        <span class="shell-split-grip" aria-hidden="true"></span>
      </div>
      <StatusBar class="shell-status" />
      <aside class="shell-side" aria-label="Side panel">
        <AreaPanel v-if="tab === 'map'" />
        <PipelinePanel v-else-if="tab === 'modify'" />
        <ExportPanel v-else-if="tab === 'download'" />
        <HistoryPanel v-else-if="tab === 'history'" />
        <SettingsPanel v-else />
      </aside>
    </main>
    <!-- Tablets and desktops: on the viewport, centered across and at the golden ratio down; phones: mid-screen -->
    <ConfirmDialog :area="compact ? undefined : viewportBox" />
  </div>
</template>

<style lang="scss" scoped>
.shell {
  display: flex;
  flex-direction: column;
  height: 100dvh;
  overflow: hidden;
  color: var(--md-sys-color-on-surface);
  // Inter at 14px is the base of the whole UI (numbers use tabular-nums where they line up)
  font-family: 'Inter', sans-serif;
  font-size: 14px;
}

.shell-header {
  display: flex;
  align-items: flex-start;
  gap: 1rem;
  flex: 0 0 auto;
  padding: .375rem 1rem;
  min-height: 3.25rem;
  // Same surface as the side panel and the status bar (user decision 2026-12-06): the viewport is the only darker area
  background: var(--md-sys-color-surface-container);
}

// The coordinates on the left, the tab bar on the right. When the window is too narrow for one row, the tabs wrap
// under the coordinates (still right-aligned by their auto margin); narrower still, the rotation / zoom pair wraps too
// (HeaderCoords has one root per pair), then each field. All of it stays right of the brand
.shell-header-main {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .5rem 1rem;
}

.shell-brand {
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
  .shell-brand-name {
    display: none;
  }
}

.shell-tabs {
  // Between the tabs (TabBar.vue) as well as before the help link: one even row
  --tab-gap: .5rem;

  display: flex;
  align-items: center;
  gap: var(--tab-gap);
  margin-left: auto;

  // With room to spare: as wide as the content of the side panel under it, 20rem for six icons of 2.25rem (user decision
  // 2026-12-20). Narrower windows would need a second row for it (the Map tab's header under 1412 px)
  @media (min-width: 1420px) {
    --tab-gap: 1.3rem;
  }
}

.shell-help {
  display: grid;
  place-items: center;
  flex: none;
  width: 2.25rem;
  height: 2.25rem;
  border-radius: 9999px;
  color: var(--md-sys-color-on-surface-variant);

  svg {
    width: 1.5rem;
    height: 1.5rem;
  }

  &:hover {
    background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
  }
}

.shell-brand-icon {
  // primary, not a green role: a green mountain mark reads too close to the Nuxt logo
  color: var(--md-sys-color-primary);
}

.shell-main {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 22rem;
  grid-template-rows: minmax(0, 1fr) auto;
  grid-template-areas:
    "viewport side"
    "status side";
}

.shell-viewport {
  grid-area: viewport;
  position: relative;
  overflow: hidden;
}

.shell-side {
  grid-area: side;
  overflow-y: auto;
  // 3rem at the bottom, so the last item does not sit on the edge when scrolled down (user decision 2026-12-07)
  padding: 1rem 1rem 3rem;
  background: var(--md-sys-color-surface-container);
}

.shell-status {
  grid-area: status;
}

// Narrow portrait (STACKED_QUERY): the side panel goes under the viewport (landscape keeps it on the right), its height
// share set by the boundary handle
@media (orientation: portrait) and (max-width: 767px) {
  .shell-main {
    grid-template-columns: minmax(0, 1fr);
    // The viewport at least VIEWPORT_MIN_PX (70% of the height on very short windows); the panel gives way
    grid-template-rows: minmax(min(304px, 70%), 1fr) auto auto minmax(0, calc(var(--shell-split, .4) * 100%));
    grid-template-areas:
      "viewport"
      "split"
      "status"
      "side";
  }
}

// Short landscape phones: a narrower panel, so the viewport keeps more than half the width
@media (max-height: 499px) and (orientation: landscape) {
  .shell-main {
    grid-template-columns: minmax(0, 1fr) 18rem;
  }

  // Over the content of the panel, whose padding is wider than the header's
  .shell-header.compact .shell-tabs {
    margin-right: .25rem;
  }
}

.shell-split {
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
.shell-split-grip {
  width: 2rem;
  height: .25rem;
  border-radius: 9999px;
  background: var(--md-sys-color-on-surface-variant);
  opacity: .6;
}

// Phones (COMPACT_QUERY): one row of buttons beside the brand mark; in portrait the tabs take a full-width second row
.shell-header.compact {
  padding: .375rem .75rem;
  gap: .5rem;

  flex-wrap: wrap;
  align-items: center;

  .shell-brand-name {
    display: none;
  }

  // The buttons and the tabs become items of the header itself, so the tabs' row starts at the left edge
  .shell-header-main {
    display: contents;
  }
}

@media (orientation: portrait) {
  .shell-header.compact .shell-tabs {
    flex: 1 1 100%;
    margin-left: 0;

    // Six equal parts: the five tabs with their gaps, and the help link
    .shell-tab-bar {
      flex: 5 1 calc(4 * var(--tab-gap));
    }

    :deep(.tab),
    .shell-help {
      flex: 1 1 0;
    }
  }
}

.shell-coords-toggle {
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

    .shell-chevron {
      transform: rotate(180deg);
    }
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
  }
}

// Landscape: the button only as wide as its text, the tabs right after
@media (orientation: landscape) {
  .shell-coords-toggle {
    flex: 0 1 auto;
  }
}

.shell-coords-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}

.shell-chevron {
  flex: none;
  width: 1.25rem;
  height: 1.25rem;
  color: var(--md-sys-color-on-surface-variant);
  transition: transform .15s;
}

.shell-icon-button {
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
.shell-drawer {
  display: flex;
  flex-wrap: wrap;
  gap: .5rem;
  flex: 0 0 auto;
  padding: 0 .75rem .5rem;
  background: var(--md-sys-color-surface-container);
}

.shell-drawer-search {
  flex: 1 1 100%;

  :deep(.input) {
    flex: 1 1 auto;
    width: auto;
    min-width: 0;
  }
}
</style>

<style lang="scss" src="~/assets/scss/m3-components.scss"></style>
