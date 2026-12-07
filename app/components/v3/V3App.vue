<script setup lang="ts">
// Ver3 UI shell. Colors are Material 3 roles (--md-sys-color-*, m3-theme.css): surfaces are told apart by tone,
// not by borders or shadows. The side panel width follows the 2026-12-01 wireframe.
const { phase, stage, setPhase } = useV3Phase()

// Mark the page for the M3 look of the shared components (assets/scss/v3-components.scss): their menus are
// teleported to <body> and the map style menu is a separate app, so a class on <html> reaches them all
onMounted(() => document.documentElement.classList.add('ui-v3'))
onBeforeUnmount(() => document.documentElement.classList.remove('ui-v3'))
</script>

<template>
  <div class="v3-app">
    <header class="v3-header">
      <!-- The brand goes back to the Map tab, like a home link -->
      <button type="button" class="v3-brand" title="Go to Map" @click="setPhase('map')">
        <BrandIcon class="v3-brand-icon" />
        <span class="v3-brand-name">Terraining</span>
      </button>
      <!-- Everything right of the brand wraps inside this box, so nothing goes under the brand -->
      <div class="v3-header-main">
        <HeaderCoords />
        <!-- The preview tabs show the fetched area: no search there (user decision 2026-12-07) -->
        <PlaceSearch v-if="stage === 'map'" />
        <PhaseTabs class="v3-tabs" />
      </div>
    </header>
    <main class="v3-main">
      <section class="v3-stage" aria-label="Stage">
        <!-- Both stages stay mounted: the map and the 3D viewer keep their state across tabs -->
        <MapStage v-show="stage === 'map'" :visible="stage === 'map'" />
        <PreviewStage v-show="stage === 'preview'" />
      </section>
      <aside class="v3-side" aria-label="Side panel">
        <AreaPanel v-if="phase === 'map'" />
        <PipelinePanel v-else-if="phase === 'modify'" />
        <ExportPanel v-else-if="phase === 'download'" />
        <SettingsPanel v-else />
      </aside>
      <StatusBar class="v3-status" />
    </main>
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

// Phones in portrait: the side panel goes under the stage (landscape keeps it on the right)
@media (orientation: portrait) and (max-width: 767px) {
  .v3-main {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) auto 40%;
    grid-template-areas:
      "stage"
      "status"
      "side";
  }
}
</style>

<style lang="scss" src="~/assets/scss/v3-components.scss"></style>
