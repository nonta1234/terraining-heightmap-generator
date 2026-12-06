<script setup lang="ts">
// Status bar under the stage. Skeleton: the water / seabed state on the preview (the area center is in the header)
const { stage } = useV3Phase()
const session = usePreviewSession()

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
    <span v-if="stage === 'preview' && layers" role="status">{{ layers }}</span>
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
</style>
