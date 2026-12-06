<script setup lang="ts">
// Settings tab panel (the stage keeps the view of the tab it was opened from). Skeleton: the sections only
const sections = ['API keys', 'Preview', 'Oversampling', 'Display', 'OSM', 'Project']
</script>

<template>
  <div class="settings-panel">
    <section v-for="name in sections" :key="name" class="block">
      <h2 class="title">{{ name }}</h2>
      <p class="placeholder">Coming next.</p>
    </section>
  </div>
</template>

<style lang="scss" scoped>
.settings-panel {
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
}

.title {
  font-size: 1rem;
  font-weight: 700;
}

.placeholder {
  color: var(--md-sys-color-on-surface-variant);
}
</style>
