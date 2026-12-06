<script setup lang="ts">
// Download tab panel: Heightmap, Map image and OSM data (ADR 0013 / 0016). Skeleton: what the download would
// use, from the last Preview; the encode settings, the run and its progress come next
const session = usePreviewSession()

const snap = computed(() => session.snapshot.value)
const presetName = computed(() => snap.value ? mapSpec[snap.value.gridType].name : '')
const oversamplingLabel = computed(() => {
  const steps = snap.value?.oversampling.steps ?? 0
  return steps > 0 ? `x${2 ** steps}` : 'Off'
})
</script>

<template>
  <div class="export-panel">
    <section class="block" aria-labelledby="v3-heightmap-title">
      <h2 id="v3-heightmap-title" class="title">Heightmap</h2>
      <dl v-if="snap" class="values">
        <dt>Preset</dt>
        <dd>{{ presetName }}{{ snap.gridType === 'cs2' ? ' (heightmap and worldmap)' : '' }}</dd>
        <dt>Resolution</dt>
        <dd class="num">{{ snap.outputResolution }} px</dd>
        <dt>Distance per pixel</dt>
        <dd class="num">{{ (snap.sizeKm * 1000 / snap.outputResolution).toFixed(2) }} m/px</dd>
        <dt>Oversampling</dt>
        <dd>{{ oversamplingLabel }} (change it in Settings)</dd>
      </dl>
      <p v-else class="placeholder">Press Preview on the Map tab first.</p>
      <button type="button" class="action" disabled>Download</button>
    </section>
    <section class="block" aria-labelledby="v3-map-image-title">
      <h2 id="v3-map-image-title" class="title">Map image</h2>
      <p class="placeholder">Coming next.</p>
    </section>
    <section class="block" aria-labelledby="v3-osm-title">
      <h2 id="v3-osm-title" class="title">OSM data</h2>
      <p class="placeholder">Coming next.</p>
    </section>
  </div>
</template>

<style lang="scss" scoped>
.export-panel {
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
}

.block {
  display: flex;
  flex-direction: column;
  gap: .75rem;
}

.title {
  font-size: 1rem;
  font-weight: 700;
}

.values {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: .25rem 1rem;

  dt {
    color: var(--md-sys-color-on-surface-variant);
  }
}

.num {
  font-variant-numeric: tabular-nums;
}

.placeholder {
  color: var(--md-sys-color-on-surface-variant);
}

.action {
  border: none;
  font: inherit;
  // The main action keeps 16px above the 14px base, like Preview
  font-size: 16px;
  font-weight: 700;
  color: var(--md-sys-color-on-primary);
  background-color: var(--md-sys-color-primary);
  padding: .625rem 1.5rem;
  border-radius: 9999px;
  cursor: pointer;

  // M3 disabled: on-surface at 12% (container) and 38% (content)
  &:disabled {
    color: color-mix(in srgb, var(--md-sys-color-on-surface) 38%, transparent);
    background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 12%, transparent);
    cursor: default;
  }
}
</style>
