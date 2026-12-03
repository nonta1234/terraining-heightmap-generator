<script setup lang="ts">
// Temporary developer panel for the Ver3 fetch phase (ADR 0017 / 0018 / 0012).
// Uses the Ver2 map settings for the range and rotation. Open the app with ?v3=true.
import { buildProxy, cancelProxy, type ProxyProgress, type ProxyResult } from '~/core/fetchClient'
import { proxyPaddingMeters } from '~/core/proxy/padding'
import type { AvailableSourceId } from '~/core/sources/definitions'

const mapbox = useMapbox()
const canvasRef = ref<HTMLCanvasElement>()
const previewResolution = ref(1024)
const sourceId = ref<AvailableSourceId>('maptiler')
const progress = ref<ProxyProgress>()
const result = ref<ProxyResult>()
const errorMessage = ref('')
const running = ref(false)

const run = async () => {
  const s = mapbox.value.settings
  errorMessage.value = ''
  running.value = true
  try {
    const gridType = s.gridInfo === 'cs2play' ? 'cs2' : s.gridInfo
    const res = await buildProxy(
      {
        grid: {
          lng: s.lng,
          lat: s.lat,
          sizeKm: s.size,
          angle: s.angle,
          outputResolution: s.resolution,
          previewResolution: previewResolution.value,
          sampling: mapSpec[gridType].correction === 1 ? 'vertex' : 'cell-center',
          paddingMeters: proxyPaddingMeters(),
        },
        sourceId: sourceId.value,
        keys: { maptiler: s.accessTokenMT, mapbox: s.accessToken },
      },
      (p) => { progress.value = p },
      (r) => { show(r) },
    )
    show(res)
  } catch (error) {
    const e = error as Error
    if (e.name !== 'CancelledError') errorMessage.value = e.message
  } finally {
    running.value = false
  }
}

const avg = (sum: number, count: number) => (count > 0 ? (sum / count).toFixed(0) : '-')

const show = (r: ProxyResult) => {
  result.value = r
  nextTick(() => draw(r))
}

// Grayscale x hillshade of the inner n x n (padding is not drawn)
const draw = (r: ProxyResult) => {
  const canvas = canvasRef.value
  if (!canvas) return
  const { n, padding, side, spacing } = r.grid
  canvas.width = n
  canvas.height = n
  const ctx = canvas.getContext('2d')!
  const image = ctx.createImageData(n, n)

  let min = Infinity
  let max = -Infinity
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const v = r.data[(y + padding) * side + x + padding]
      if (v < min) min = v
      if (v > max) max = v
    }
  }
  const range = max - min || 1
  const lx = -Math.SQRT1_2 * Math.cos(Math.PI / 4)
  const ly = -Math.SQRT1_2 * Math.cos(Math.PI / 4)
  const lz = Math.SQRT1_2

  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = (y + padding) * side + x + padding
      const dzdx = (r.data[i + 1] - r.data[i - 1]) / (2 * spacing)
      const dzdy = (r.data[i + side] - r.data[i - side]) / (2 * spacing)
      const len = Math.hypot(dzdx, dzdy, 1)
      const shade = Math.max(0, (-dzdx * lx - dzdy * ly + lz) / len)
      const g = ((r.data[i] - min) / range) * 0.6 + shade * 0.4
      const o = (y * n + x) * 4
      image.data[o] = image.data[o + 1] = image.data[o + 2] = Math.round(g * 255)
      image.data[o + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
}
</script>

<template>
  <div class="v3-proxy-preview">
    <div class="row">
      <label>Source
        <select v-model="sourceId">
          <option value="maptiler">MapTiler</option>
          <option value="mapbox">Mapbox</option>
        </select>
      </label>
      <label>Preview resolution
        <select v-model.number="previewResolution">
          <option :value="512">512</option>
          <option :value="1024">1024</option>
          <option :value="2048">2048</option>
        </select>
      </label>
      <button :disabled="running" @click="run">Preview</button>
      <button :disabled="!running" @click="cancelProxy">Cancel</button>
    </div>
    <div v-if="progress" class="row">{{ progress.phase }}: {{ progress.done }} / {{ progress.total }}</div>
    <div v-if="errorMessage" class="row error">{{ errorMessage }}</div>
    <div v-if="result" class="row stats">
      n {{ result.grid.n }} + padding {{ result.grid.padding }} × 2 = {{ result.grid.side }} px,
      {{ result.grid.spacing.toFixed(2) }} m/px, z{{ result.stats.zoom }},
      tiles {{ result.stats.tiles }} (cache {{ result.stats.fromCache }}, parent {{ result.stats.fromParent }}, missing {{ result.stats.missingTiles }}),
      requests {{ result.stats.scheduler.requests }}, retries {{ result.stats.scheduler.retries }},
      {{ (result.stats.scheduler.bytes / 1048576).toFixed(1) }} MB,
      fetch+decode {{ result.stats.ms.fetchDecode.toFixed(0) }} ms
      (avg request {{ avg(result.stats.scheduler.requestMs, result.stats.scheduler.requests) }} ms,
      avg decode {{ avg(result.stats.ms.decode, result.stats.tiles - result.stats.fromCache) }} ms,
      concurrency {{ Object.values(result.stats.scheduler.concurrency).join('/') }}), resample {{ result.stats.ms.resample.toFixed(0) }} ms,
      total {{ result.stats.ms.total.toFixed(0) }} ms{{ result.interim ? ' (interim)' : '' }}
    </div>
    <canvas ref="canvasRef"></canvas>
  </div>
</template>

<style scoped>
/* Layout only; this panel is a temporary developer tool */
.v3-proxy-preview {
  position: absolute;
  top: 58px;
  right: 58px;
  z-index: 10;
  max-width: 540px;
  padding: 8px;
  background: rgb(0 0 0 / 80%);
  font-size: 12px;
}

.row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 6px;
}

.stats {
  color: #fff;
}

.error {
  color: #f66;
}

canvas {
  width: 512px;
  height: 512px;
  image-rendering: pixelated;
}
</style>
