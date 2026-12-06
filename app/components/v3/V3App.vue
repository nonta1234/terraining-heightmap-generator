<script setup lang="ts">
// Ver3 UI shell. Colors are Material 3 roles (--md-sys-color-*, m3-theme.css): surfaces are told apart by tone,
// not by borders or shadows. The side panel width follows the 2026-12-01 wireframe.
const { phase, stage, setPhase } = useV3Phase()
</script>

<template>
  <div class="v3-app">
    <header class="v3-header">
      <!-- The brand goes back to the Map tab, like a home link -->
      <button type="button" class="v3-brand" title="Go to Map" @click="setPhase('map')">
        <BrandIcon class="v3-brand-icon" />
        Terraining
      </button>
      <PhaseTabs />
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
  // Inter at 16px is the base of the whole Ver3 UI (numbers use tabular-nums where they line up)
  font-family: 'Inter', sans-serif;
  font-size: 16px;
}

.v3-header {
  display: flex;
  align-items: center;
  // The brand on the left, the phase tabs on the right
  justify-content: space-between;
  gap: 1rem;
  flex: 0 0 auto;
  padding: 0 1rem;
  height: 3.25rem;
  background: var(--md-sys-color-surface);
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
  font-weight: 700;
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: 0;
  }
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
  padding: 1rem;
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
