<script setup lang="ts">
// Ver3 UI shell (skeleton). Structure only: the look is decided later, so the styles below are layout and the
// existing Ver2 tokens. The side panel width follows the 2026-12-01 wireframe.
const { phase, stage } = useV3Phase()
</script>

<template>
  <div class="v3-app">
    <header class="v3-header">
      <span class="v3-brand">Terraining</span>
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
  color: $textColor;
  // Inter at 16px is the base of the whole Ver3 UI (numbers use tabular-nums where they line up)
  font-family: 'Inter', sans-serif;
  font-size: 16px;
}

.v3-header {
  display: flex;
  align-items: center;
  gap: 1rem;
  flex: 0 0 auto;
  padding: 0 1rem;
  height: 3.25rem;
  @include opaque;
}

.v3-brand {
  font-weight: 700;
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
  @include opaque;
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
