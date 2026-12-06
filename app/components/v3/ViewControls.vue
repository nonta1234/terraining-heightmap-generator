<script setup lang="ts">
// Preview view controls. Skeleton: 2D / 3D and camera reset; zoom, PER, height ratio and the display menu
// (water, colors, highlights, legend) come next
const session = usePreviewSession()
</script>

<template>
  <div class="view-controls" role="group" aria-label="View controls">
    <button
      type="button"
      :aria-pressed="session.viewMode.value === '2d'"
      @click="session.setViewMode(session.viewMode.value === '2d' ? '3d' : '2d')"
    >
      {{ session.viewMode.value === '2d' ? '3D' : '2D' }}
    </button>
    <button type="button" aria-label="Reset camera" @click="session.resetCamera()">Reset</button>
  </div>
</template>

<style lang="scss" scoped>
.view-controls {
  display: flex;
  flex-direction: column;
  gap: .25rem;

  button {
    border: none;
    font: inherit;
    color: var(--md-sys-color-on-surface);
    background-color: var(--md-sys-color-surface-container-high);
    padding: .25rem .5rem;
    cursor: pointer;
  }
}
</style>
