<script setup lang="ts">
// Map tab stage. Skeleton: the Ver2 map (area frame and its move / rotate / resize handles) on the Ver2 settings
const props = defineProps<{ visible: boolean }>()

const mapbox = useMapbox()

// A map hidden with display: none has no size: fit it to the stage again when it comes back
watch(() => props.visible, async (v) => {
  if (!v) return
  await nextTick()
  mapbox.value.map?.resize()
})
</script>

<template>
  <div class="map-stage">
    <MapBox />
  </div>
</template>

<style lang="scss" scoped>
.map-stage {
  position: absolute;
  inset: 0;
}
</style>
