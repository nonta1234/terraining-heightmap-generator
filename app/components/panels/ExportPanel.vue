<script setup lang="ts">
// Download tab panel: what the downloads are made from and the height conversion, then the heightmap (ADR 0013,
// structure.md §2.5), the map image and the OSM data (ADR 0016), one section each (panels/export/)
const session = usePreviewSession()

/** Why a download cannot start while a Preview runs: the viewport may show its terrain already, not the last one's
 * (none before the first Preview: the sections say so already) */
const previewBlock = computed(() => session.snapshot.value && session.busy.value ? 'Wait for the preview to finish.' : '')
</script>

<template>
  <div class="export-panel">
    <OutputSection />
    <HeightConversionSection />
    <HeightmapSection :preview-block="previewBlock" />
    <MapImageSection :preview-block="previewBlock" />
    <OsmSection :preview-block="previewBlock" />
  </div>
</template>

<style lang="scss" scoped>
@use "@/assets/scss/panel" as panel;

// The sections' separators (.section + .section): each section's root takes this component's scope too
@include panel.sections;

.export-panel {
  display: flex;
  flex-direction: column;
  gap: 2rem;
}
</style>
