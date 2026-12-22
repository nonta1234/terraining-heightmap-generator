<script setup lang="ts">
// Frame rate in the top left of the viewport, for checking only: shown with ?fps=true (or ?forest_dev=true) in the URL. "fps" counts the
// frames of the browser; "3D" the frames the preview drew, which it does only while something changes
import { getView } from '~/composables/preview/view'

/** Time (ms) over which the rates are counted */
const WINDOW_MS = 500

const shown = ref(false)
const fps = ref(0)
const drawn = ref(0)
let frame = 0

onMounted(() => {
  const query = new URLSearchParams(window.location.search)
  // Also over the forest panel (ForestDevPanel.vue)
  shown.value = query.get('fps') === 'true' || query.get('forest_dev') === 'true'
  if (!shown.value) return
  let from = performance.now()
  let frames = 0
  let draws = getView()?.drawCount ?? 0
  const tick = (now: number) => {
    frames++
    if (now - from >= WINDOW_MS) {
      const count = getView()?.drawCount ?? 0
      fps.value = Math.round(frames * 1000 / (now - from))
      drawn.value = Math.round(Math.max(count - draws, 0) * 1000 / (now - from))
      from = now
      frames = 0
      draws = count
    }
    frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
})

onBeforeUnmount(() => cancelAnimationFrame(frame))
</script>

<template>
  <div v-if="shown" class="fps-meter" aria-hidden="true">
    {{ fps }} fps · 3D {{ drawn }}/s
  </div>
</template>

<style scoped lang="scss">
.fps-meter {
  position: absolute;
  top: .5rem;
  left: .5rem;
  z-index: 10;
  padding: .125rem .375rem;
  border-radius: 4px;
  background: rgb(0 0 0 / 60%);
  color: #fff;
  font: 12px/1.4 ui-monospace, monospace;
  pointer-events: none;
}
</style>
