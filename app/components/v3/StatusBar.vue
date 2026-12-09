<script setup lang="ts">
// Status bar under the stage, on every tab: the place for progress and messages (user decision 2026-12-07, type A).
// Left: what is running (terrain tiles, water, seabed) or Ready; right: the error of a failed step, or the conditions
// of the last Preview. A thin line on the top edge shows the tile progress. Download progress joins here later
const session = usePreviewSession()

const layerState = (status: LoadStatus) =>
  status === 'fetching' || status === 'interim' ? 'loading' : status === 'ready' ? 'ready' : status === 'error' ? 'failed' : ''

/** Terrain step, the main message */
const terrainText = computed(() => {
  const s = session.proxyStatus.value
  const p = session.progress.value
  if (s === 'fetching') {
    if (p?.phase === 'refetching') return 'Retrying tiles that failed'
    if (p?.phase === 'assembling') return 'Assembling terrain'
    return p && p.total > 0 ? `Fetching terrain ${p.done} / ${p.total} tiles` : 'Fetching terrain'
  }
  if (s === 'interim') return 'Retrying tiles that failed'
  if (s === 'error') return 'Preview failed'
  if (s === 'ready') return 'Preview ready'
  return 'Ready'
})

/** Tile progress 0–1 while the tiles are fetched; undefined hides the line */
const fraction = computed(() => {
  const p = session.progress.value
  if (session.proxyStatus.value !== 'fetching' || !p || p.total <= 0) return undefined
  return p.phase === 'assembling' ? 1 : p.done / p.total
})

/** Water and seabed (the seabed only when Bathymetry was on for the run) */
const layers = computed(() => {
  if (!session.snapshot.value || session.proxyStatus.value === 'idle') return []
  const items = [{ name: 'Water', state: layerState(session.waterStatus.value) }]
  if (session.snapshot.value.bathymetry) items.push({ name: 'Seabed', state: layerState(session.seabedStatus.value) })
  return items.filter(i => i.state !== '')
})

const error = computed(() =>
  session.proxyStatus.value === 'error'
    ? session.errorMessage.value
    : session.seabedError.value || session.waterError.value)

/** Conditions of the last Preview: preset, resolution and pixel spacing */
const lastPreview = computed(() => {
  const p = session.snapshot.value
  // Only once that Preview is done (during a run the snapshot is the run's own)
  if (!p || session.proxyStatus.value !== 'ready') return ''
  const intervals = p.sampling === 'vertex' ? p.outputResolution - 1 : p.outputResolution
  return `Last preview: ${mapSpec[p.gridType].name} · ${p.outputResolution} px · ${(p.sizeKm * 1000 / intervals).toFixed(1)} m/px`
})
</script>

<template>
  <footer class="status-bar">
    <div
      v-if="fraction !== undefined"
      class="progress"
      role="progressbar"
      aria-label="Terrain tiles"
      :aria-valuenow="Math.round(fraction * 100)"
      aria-valuemin="0"
      aria-valuemax="100"
    >
      <i :style="{ width: `${fraction * 100}%` }"></i>
    </div>
    <span class="main" :class="{ error: session.proxyStatus.value === 'error' }" role="status">
      {{ terrainText }}
    </span>
    <template v-for="l in layers" :key="l.name">
      <span class="sep" aria-hidden="true">·</span>
      <span :class="{ error: l.state === 'failed' }">{{ l.name }}: {{ l.state }}</span>
    </template>
    <span v-if="error" class="end error" role="alert" :title="error">{{ error }}</span>
    <span v-else-if="lastPreview" class="end">{{ lastPreview }}</span>
  </footer>
</template>

<style lang="scss" scoped>
.status-bar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 1rem;
  min-height: 2.5rem;
  padding: 0 1rem;
  color: var(--md-sys-color-on-surface-variant);
  background: var(--md-sys-color-surface-container);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
}

// M3 linear progress on the top edge: track surface-container-highest, indicator primary
.progress {
  position: absolute;
  inset: 0 0 auto;
  height: 3px;
  background: var(--md-sys-color-surface-container-highest);

  i {
    display: block;
    height: 100%;
    background: var(--md-sys-color-primary);
    transition: width .2s linear;
  }
}

.main {
  color: var(--md-sys-color-on-surface);
}

.sep {
  opacity: .5;
}

.end {
  margin-left: auto;
  overflow: hidden;
  text-overflow: ellipsis;
}

.error {
  color: var(--md-sys-color-error);
}
</style>
