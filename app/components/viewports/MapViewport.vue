<script setup lang="ts">
// Map tab viewport: the map with the area frame (blue frame and handle marks, composables/map/layers.ts) on the area (useArea)
const props = defineProps<{ visible: boolean }>()

const mapbox = useMapbox()

// A map hidden with display: none has no size: fit it to the viewport again when it comes back
watch(() => props.visible, async (v) => {
  if (!v) return
  await nextTick()
  mapbox.value.map?.resize()
})
</script>

<template>
  <div class="map-viewport">
    <MapBox />
  </div>
</template>

<style lang="scss" scoped>
.map-viewport {
  position: absolute;
  inset: 0;
  // The map's toolbar follows the height of the stage (MapBox.vue)
  container-type: size;
}
</style>
