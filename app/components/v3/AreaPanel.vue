<script setup lang="ts">
// Map tab panel. Skeleton: the area comes from the Ver2 settings and is edited with the handles on the map;
// the preset, size, resolution, rotation and source inputs come next
const mapbox = useMapbox()
const session = usePreviewSession()
const { setPhase } = useV3Phase()
const download = useDownloadSession()

const s = computed(() => mapbox.value.settings)
const presetName = computed(() => mapSpec[s.value.gridInfo].name)
const metersPerPixel = computed(() => {
  const n = s.value.resolution
  return n > 1 ? s.value.size * 1000 / n : 0
})

const onPreview = () => {
  if (session.busy.value) {
    session.cancel()
    return
  }
  // The preview opens on the Modify tab (ADR 0008)
  setPhase('modify')
  void session.start()
}
</script>

<template>
  <div class="area-panel">
    <h2 class="title">Area</h2>
    <dl class="values">
      <dt>Preset</dt>
      <dd>{{ presetName }}</dd>
      <dt>World size</dt>
      <dd class="num">{{ s.size.toFixed(3) }} km</dd>
      <dt>Resolution</dt>
      <dd class="num">{{ s.resolution }} px</dd>
      <dt>Distance per pixel</dt>
      <dd class="num">{{ metersPerPixel.toFixed(2) }} m/px</dd>
      <dt>Rotation</dt>
      <dd class="num">{{ s.angle.toFixed(2) }}°</dd>
    </dl>
    <p v-if="session.areaChanged.value" class="notice" role="status">
      Area changed. Modify and Download keep the last preview until you press Preview.
    </p>
    <button
      type="button"
      class="preview-button"
      :disabled="download.running.value"
      :aria-describedby="download.running.value ? 'preview-disabled-reason' : undefined"
      @click="onPreview"
    >
      {{ session.busy.value ? 'Cancel' : 'Preview' }}
    </button>
    <p v-if="download.running.value" id="preview-disabled-reason" class="notice">
      Preview is not available during a download.
    </p>
  </div>
</template>

<style lang="scss" scoped>
.area-panel {
  display: flex;
  flex-direction: column;
  gap: 1rem;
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

.notice {
  color: var(--md-sys-color-on-surface-variant);
}

.preview-button {
  border: none;
  font: inherit;
  // The main action keeps 16px above the 14px base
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
