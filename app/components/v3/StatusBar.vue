<script setup lang="ts">
// Status bar under the stage. Skeleton: the area center on the map, the water / seabed state on the preview
const mapbox = useMapbox()
const { stage } = useV3Phase()
const session = usePreviewSession()

const center = computed(() => `${mapbox.value.settings.lat.toFixed(4)}, ${mapbox.value.settings.lng.toFixed(4)}`)

const layerText = (name: string, status: string) => {
  if (status === 'fetching') return `${name}: loading`
  if (status === 'error') return `${name}: failed`
  return ''
}
const layers = computed(() => [
  layerText('Water', session.waterStatus.value),
  layerText('Seabed', session.seabedStatus.value),
].filter(t => t !== '').join(' · '))
</script>

<template>
  <footer class="status-bar">
    <span v-if="stage === 'map'">Center <span class="num">{{ center }}</span></span>
    <span v-else-if="layers" role="status">{{ layers }}</span>
  </footer>
</template>

<style lang="scss" scoped>
.status-bar {
  display: flex;
  align-items: center;
  gap: 1rem;
  min-height: 2.5rem;
  padding: 0 1rem;
  color: var(--md-sys-color-on-surface-variant);
  background: var(--md-sys-color-surface-container);
}

.num {
  font-variant-numeric: tabular-nums;
  color: var(--md-sys-color-on-surface);
}
</style>
