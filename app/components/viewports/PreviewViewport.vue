<script setup lang="ts">
// Modify / Download viewport: one Three.js viewer shared by both tabs (created on the first Preview result). Progress
// and errors are in the status bar
import { encodeFit } from '~/core/dl/encode'

const session = usePreviewSession()
const { tab } = useTab()
const hc = useHeightConversion()
const viewRef = ref<HTMLDivElement>()

/** Before the viewer exists: no Preview yet (or the first one cancelled), the first one running, or it failed */
const viewportNotice = computed(() => {
  if (session.hasView.value) return ''
  if (session.busy.value) return 'Fetching terrain…'
  if (session.demStatus.value === 'error') return 'Preview failed. See the status bar.'
  return 'Press Preview on the Map tab.'
})
// On the Download tab, the heights that do not fit the 16-bit values are tinted (user decision 2026-12-28): those the
// warnings under Height conversion tell of
watchEffect(() => {
  const range = session.heightRange.value
  const fit = tab.value === 'download' && range ? encodeFit(hc, range.min, range.max) : {}
  session.setFitRange(fit.under?.base, fit.over?.top)
})

onMounted(() => {
  if (viewRef.value) session.attach(viewRef.value)
})

// Release the WebGL context with the element
onBeforeUnmount(() => {
  session.detach()
})
</script>

<template>
  <div class="preview-viewport">
    <div ref="viewRef" class="view"></div>
    <DepthPoints />
    <PointReadout />
    <!-- Until the first terrain makes the viewer, the viewport says what is going on -->
    <p v-if="viewportNotice" class="notice" role="status">{{ viewportNotice }}</p>
    <SavePictureButton v-if="session.hasView.value" class="save-picture" />
    <PreviewDevPanel />
    <ViewControls v-if="session.hasView.value" class="controls" />
  </div>
</template>

<style lang="scss" scoped>
.preview-viewport {
  position: absolute;
  inset: 0;
  container-type: size;
  // Seen before the first Preview (otherwise the page white shows through). Once the viewer exists its canvas covers
  // this: the 3D background stays black (user decision 2026-12-06), so the renderer's clear color is not themed
  background: var(--md-sys-color-surface);
}

.view {
  position: absolute;
  inset: 0;
}

.notice {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--md-sys-color-on-surface-variant);
  pointer-events: none;
}

// Top right (user decision 2026-12-20), over the view controls
.save-picture {
  position: absolute;
  top: .75rem;
  right: .75rem;

  // No room above the controls, so beside them; lower still, the controls lie along the bottom (ViewControls.vue)
  @container (min-height: 387.02px) and (max-height: 443px) {
    right: calc(1.25rem + 48px);
  }
}

// Next to the side panel, low
.controls {
  position: absolute;
  right: .75rem;
  bottom: .75rem;
}
</style>
