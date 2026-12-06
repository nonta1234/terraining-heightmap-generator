<script setup lang="ts">
// Modify / Download stage: one Three.js viewer shared by both tabs (created on the first Preview result)
const session = usePreviewSession()
const viewRef = ref<HTMLDivElement>()

onMounted(() => {
  if (viewRef.value) session.attach(viewRef.value)
})

// Release the WebGL context with the element
onBeforeUnmount(() => {
  session.detach()
})

const statusText = computed(() => {
  const p = session.progress.value
  if (session.proxyStatus.value === 'fetching') return p && p.total > 0 ? `Fetching ${p.done} / ${p.total} tiles` : 'Fetching'
  if (session.proxyStatus.value === 'interim') return 'Retrying tiles that failed'
  return ''
})
</script>

<template>
  <div class="preview-stage">
    <div ref="viewRef" class="view"></div>
    <p v-if="!session.snapshot.value" class="notice">Press Preview on the Map tab.</p>
    <p v-else-if="session.proxyStatus.value === 'error'" class="notice" role="alert">{{ session.errorMessage.value }}</p>
    <p v-if="statusText" class="progress" role="status">{{ statusText }}</p>
    <ViewControls v-if="session.snapshot.value" class="controls" />
  </div>
</template>

<style lang="scss" scoped>
.preview-stage {
  position: absolute;
  inset: 0;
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

.progress {
  position: absolute;
  top: .75rem;
  left: 50%;
  transform: translateX(-50%);
  color: var(--md-sys-color-on-surface-variant);
  pointer-events: none;
}

// Next to the side panel, low
.controls {
  position: absolute;
  right: .75rem;
  bottom: .75rem;
}
</style>
