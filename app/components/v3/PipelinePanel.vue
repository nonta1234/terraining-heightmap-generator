<script setup lang="ts">
// Modify tab panel: one tab per pipeline stage, in the fixed order (ADR 0015). Skeleton: the tabs and the 2D switch
// of Seabed & Depth; the on / off switches, the parameters and the reset come next. Water Area Slope has no on / off
// switch: it always runs (user decision 2026-12-06); only its thin water channels and water lines can be turned off
import type { ViewMode } from '~/core/preview/TerrainView'

type StageId = 'blurSharpen' | 'noise' | 'erosion' | 'seabedDepth' | 'waterSlope'

const stages: { id: StageId, label: string }[] = [
  { id: 'blurSharpen', label: 'Blur / Sharpen' },
  { id: 'noise', label: 'Noise' },
  { id: 'erosion', label: 'Erosion' },
  { id: 'seabedDepth', label: 'Seabed & Depth' },
  { id: 'waterSlope', label: 'Water Area Slope' },
]

const session = usePreviewSession()
const current = ref<StageId>('blurSharpen')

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

onBeforeUnmount(() => {
  // Leaving the Modify tab on Seabed & Depth keeps 2D only while that tab is open
  if (current.value === 'seabedDepth' && modeBefore) session.setViewMode(modeBefore)
})

const onKeydown = (e: KeyboardEvent, index: number) => {
  const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
  if (!step) return
  e.preventDefault()
  const next = stages[(index + step + stages.length) % stages.length]!
  current.value = next.id
  document.getElementById(`v3-stage-tab-${next.id}`)?.focus()
}
</script>

<template>
  <div class="pipeline-panel">
    <div class="stage-tabs" role="tablist" aria-label="Pipeline stages" aria-orientation="vertical">
      <button
        v-for="(stage, i) in stages"
        :id="`v3-stage-tab-${stage.id}`"
        :key="stage.id"
        type="button"
        role="tab"
        class="stage-tab"
        :class="{ active: current === stage.id }"
        :aria-selected="current === stage.id"
        :aria-controls="`v3-stage-${stage.id}`"
        :tabindex="current === stage.id ? 0 : -1"
        @click="current = stage.id"
        @keydown="onKeydown($event, i)"
      >
        {{ stage.label }}
      </button>
    </div>
    <section
      :id="`v3-stage-${current}`"
      class="stage-body"
      role="tabpanel"
      :aria-labelledby="`v3-stage-tab-${current}`"
    >
      <p class="placeholder">Stage settings come here.</p>
    </section>
  </div>
</template>

<style lang="scss" scoped>
.pipeline-panel {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.stage-tabs {
  display: flex;
  flex-direction: column;
  gap: .125rem;
}

.stage-tab {
  border: none;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  font: inherit;
  text-align: left;
  padding: .25rem .75rem;
  border-radius: 9999px;
  cursor: pointer;

  // Same selected colors as the phase tabs
  &.active {
    color: var(--md-sys-color-on-secondary-container);
    background-color: var(--md-sys-color-secondary-container);
  }
}

.placeholder {
  color: var(--md-sys-color-on-surface-variant);
}
</style>
