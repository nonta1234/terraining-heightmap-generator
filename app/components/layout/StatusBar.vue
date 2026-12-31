<script setup lang="ts">
// Status bar under the viewport, on every tab: the place for progress and messages (user decision 2026-12-07, type A).
// Left: what the Preview is doing (terrain tiles, water, seabed) or Ready; once it is done, its zooms and the shares of
// water and land instead (user decision 2026-12-19: no "ready" texts, only what loads or failed). Right: the error of a failed Preview step
// and the downloads (heightmap, map image, OSM data): their progress while they run, then "ready" until every file is
// saved, or that one failed until its error is seen on the Download tab (user decision 2026-12-10: the Download tab
// may be out of sight meanwhile); with none of
// these, the conditions of the last Preview. An error nothing else caught shows after the Preview's until the next
// Preview or download starts (user decision 2026-12-14). A thin line on the top edge shows how far the Preview or a download is
import { resolutionText } from '~/utils/areaShape'
import { FLAT_SLOPE, STEEP_SLOPE, wholePercents } from '~/core/preview/landShares'
import { allSteps, allTiles, mapImageBar, previewBar, STEP_WEIGHTS } from '~/core/progress'
import { DL_BAR } from '~/core/dl/progress'
import type { LoadStatus } from '~/types/preview'
import type { BarPosition } from '~/types/progress'

const session = usePreviewSession()
const dl = useDownloadSession()
const mi = useMapImageSession()
const osm = useOsmSession()
const { tab } = useTab()
const unexpected = useUnexpectedError()

// A failed download stays in the footer until its error is seen on the Download tab (the panel keeps the error until
// the next run). A failure while the Download tab is open is seen at once
const failureUnseen = reactive({ heightmap: false, mapImage: false, osm: false })
const watchFailure = (key: keyof typeof failureUnseen, error: () => string) => watch(error, (e) => {
  failureUnseen[key] = !!e && tab.value !== 'download'
})
watchFailure('heightmap', () => dl.error.value)
watchFailure('mapImage', () => mi.error.value)
watchFailure('osm', () => osm.error.value)
watch(tab, (p) => {
  if (p === 'download') Object.assign(failureUnseen, { heightmap: false, mapImage: false, osm: false })
})

const layerState = (status: LoadStatus) =>
  status === 'fetching' || status === 'interim' ? 'loading' : status === 'ready' ? 'ready' : status === 'error' ? 'failed' : ''

/** The water or the seabed still loads (they may come after the terrain) */
const layersLoading = computed(() => session.waterStatus.value === 'fetching' || session.seabedStatus.value === 'fetching')
/** Tiles of the terrain, the water and the seabed together (user decision 2026-12-29); a layer that failed does not count */
const countedLayers = computed(() => {
  const { water, seabed } = session.layerTiles.value
  return [
    { status: session.waterStatus.value, count: water, weights: STEP_WEIGHTS.water },
    { status: session.seabedStatus.value, count: seabed, weights: STEP_WEIGHTS.seabed },
  ].filter(l => l.status === 'fetching' || l.status === 'ready')
})
const tiles = computed(() => allTiles(session.progress.value, countedLayers.value.map(l => l.count)))
/** Their steps after the tiles; a layer that is ready has done them all */
const steps = computed(() => {
  const p = session.progress.value
  return allSteps([
    { weights: STEP_WEIGHTS.terrain, done: session.demStatus.value === 'ready' ? STEP_WEIGHTS.terrain.length : p && p.phase !== 'preparing' ? p.steps ?? 0 : 0 },
    ...countedLayers.value.map(l => ({ weights: l.weights, done: l.status === 'ready' ? l.weights.length : l.count?.steps ?? 0 })),
  ])
})
/** The count stays until the Preview is complete, its water and seabed too. The steps after the tiles work on the whole
 * area, not tile by tile: their share is a percentage beside it (user decisions 2026-12-30) */
const tilesText = computed(() => {
  const t = tiles.value
  if (!t) return 'Fetching tiles'
  return t.done < t.total ? `Fetching tiles ${t.done} / ${t.total}` : `Tiles ${t.done} / ${t.total} · Assembling ${Math.floor(steps.value.at * 100)}%`
})
const retryText = computed(() => `Retrying tiles that failed${tiles.value ? ` ${tiles.value.done} / ${tiles.value.total}` : ''}`)

/** What the Preview does, the main message; none once it is complete, water and seabed too */
const terrainText = computed(() => {
  const s = session.demStatus.value
  const p = session.progress.value
  if (s === 'fetching') {
    if (p?.phase === 'refetching') return retryText.value
    if (p?.phase === 'preparing') return 'Preparing terrain'
    return tilesText.value
  }
  if (s === 'interim') return p?.phase === 'refetching' ? retryText.value : tilesText.value
  // A failed Preview leaves the last one in the viewport (and for the downloads): say so
  if (s === 'error') return session.snapshot.value ? 'Preview failed: showing the last preview' : 'Preview failed'
  if (s === 'ready') return layersLoading.value ? tilesText.value : ''
  return 'Ready'
})

/** Read out when the Preview's state changes, without the tile count (it changes with every tile) */
const terrainAnnouncement = computed(() => {
  const s = session.demStatus.value
  return s === 'fetching' || s === 'interim' ? 'Fetching terrain' : s === 'error' ? 'Preview failed' : s === 'ready' ? 'Preview ready' : ''
})

/** Chunks / tiles done of a download's progress */
const doneOf = (states: readonly string[]) => states.filter(c => c === 'done' || c === 'retried').length
const heightmapDone = computed(() => doneOf(dl.progress.value?.chunks ?? []))
const mapImageTotal = computed(() => mi.progress.value?.tiles.filter(c => c !== 'skipped').length ?? 0)
const mapImageDone = computed(() => doneOf(mi.progress.value?.tiles ?? []))

/** The line on the top edge, over the whole of a run: the Preview until its terrain is shown, else a running
 * download, else the Preview's water and seabed that still load */
const bar = computed<{ label: string, position: BarPosition } | undefined>(() => {
  const s = session.demStatus.value
  if (s === 'fetching' || s === 'interim') return { label: 'Preview', position: previewBar(session.progress.value, tiles.value, steps.value) }
  if (dl.running.value) return { label: 'Heightmap download', position: dl.progress.value?.bar ?? { at: 0, upTo: DL_BAR.outputs } }
  if (mi.running.value) return { label: 'Map image download', position: mapImageBar(mi.progress.value?.phase, mapImageDone.value, mapImageTotal.value) }
  if (s === 'ready' && layersLoading.value) return { label: 'Preview', position: previewBar(session.progress.value, tiles.value, steps.value) }
  return undefined
})
/** A new Preview may start while one runs: its line starts over */
const previewRun = ref(0)
watch(session.runSnapshot, (p) => {
  if (p) previewRun.value++
})

/** Water and seabed while they load or when they failed (the seabed only when Bathymetry was on for the run) */
const layers = computed(() => {
  // The states are the running Preview's while one runs, else the last one's
  const p = session.runSnapshot.value ?? session.snapshot.value
  if (!p || session.demStatus.value === 'idle') return []
  const items = [{ name: 'Water', state: session.levelPending.value ? 'loading' : layerState(session.waterStatus.value) }]
  if (p.bathymetry !== 'none') items.push({ name: 'Seabed', state: layerState(session.seabedStatus.value) })
  return items.filter(i => i.state === 'loading' || i.state === 'failed')
})

/**
 * `14.05 → 14 (103.5%)`: effective zoom → fetched zoom, and the size the resampling gives the terrain's pixels (above
 * 100% enlarged, below reduced), after Upsampling when it subdivides them (user decision 2026-12-15); oversampled: it went
 * past the zoom the output needs (ADR 0029)
 */
const zoomPair = (z: { effective: number, fetched: number, reached: number, target?: number }, note = '') => {
  const scale = `${(100 * 2 ** (z.effective - z.reached)).toFixed(1)}%`
  const upsampled = z.fetched < z.reached ? `${upsampledTo(z)}, ` : ''
  return `${z.effective.toFixed(2)} → ${z.fetched} (${upsampled}${scale}${note})`
}

/** The preview never goes past what it needs: it has no target to compare with */
const upsampledTo = (z: { reached: number, target?: number }) => `${z.target !== undefined && z.reached > z.target ? 'oversampled' : 'upsampled'} to ${z.reached}`

/** Zooms of the heightmap download. CS2 has two outputs, the playable map 4 x finer than the world map */
const downloadZoomText = computed(() => {
  const [first, second] = dl.zooms.value
  if (!first) return ''
  return second ? `Download zoom: Playable ${zoomPair(first)} / World ${zoomPair(second)}` : `Download zoom: ${zoomPair(first)}`
})

/**
 * Zooms of the Preview's terrain: the effective zoom its resolution and size call for (fractional), and the zoom of the
 * tiles fetched (with Upsampling, subdivided up to the zoom reached). With Upsampling on but nothing to
 * subdivide in the preview (its resolution needs no more than the DL fetches), the zoom the DL subdivides up to.
 * The running Preview's while it fetches, else the last one's. On the Download tab, once the Preview is ready: the
 * zooms of its heightmap download instead (the output resolution, not the preview's)
 */
const zoomText = computed(() => {
  const s = session.demStatus.value
  if (tab.value === 'download' && s === 'ready') return downloadZoomText.value
  const p = session.progress.value
  const running = s === 'fetching' || s === 'interim'
  const z = running
    ? p && p.phase !== 'preparing' && { effective: p.effectiveZoom, fetched: p.zoom, reached: p.reachedZoom, download: p.downloadZoom }
    : s === 'ready' ? session.snapshot.value?.zoom : undefined
  if (!z) return ''
  const inDownload = z.fetched >= z.reached && z.download && z.download.reached > z.download.fetched
    ? `, ${upsampledTo(z.download)} in the download`
    : ''
  return `Preview zoom: ${zoomPair(z, inDownload)}`
})

const error = computed(() =>
  session.demStatus.value === 'error'
    ? session.errorMessage.value
    : session.seabedError.value || session.waterError.value)

/** "Heightmap", "Heightmap and map image", "Heightmap, map image and OSM data" */
const listNames = (names: string[]) => {
  const text = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? ''
  return text.charAt(0).toUpperCase() + text.slice(1)
}

interface Message { text: string, error?: boolean }

/** The downloads: one message per running one, then one for the finished ones not saved, one for the failed ones */
const downloadMessages = computed<Message[]>(() => {
  const out: Message[] = []
  const h = dl.progress.value
  if (dl.running.value) {
    out.push({ text: h?.phase === 'chunks' ? `Downloading heightmap ${heightmapDone.value} / ${h.chunks.length}` : h?.phase === 'preparing' ? 'Preparing heightmap' : h ? 'Finishing heightmap' : 'Downloading heightmap' })
  }
  const m = mi.progress.value
  if (mi.running.value) {
    out.push({ text: m?.phase === 'fetching' ? `Downloading map image ${mapImageDone.value} / ${mapImageTotal.value}` : m ? 'Finishing map image' : 'Downloading map image' })
  }
  const o = osm.progress.value
  if (osm.running.value) {
    out.push({ text: o?.phase === 'waiting' ? 'OSM data: waiting for Overpass' : o?.phase === 'writing' ? 'Finishing OSM data' : 'Downloading OSM data' })
  }
  const ready = [
    !dl.running.value && dl.unsaved.value.length > 0 ? 'heightmap' : '',
    !mi.running.value && mi.unsaved.value ? 'map image' : '',
    !osm.running.value && osm.unsaved.value ? 'OSM data' : '',
  ].filter(Boolean)
  if (ready.length) out.push({ text: `${listNames(ready)} ready: Save ${ready.length > 1 ? 'them' : 'it'} on the Download tab` })
  const failed = [
    !dl.running.value && failureUnseen.heightmap ? 'heightmap' : '',
    !mi.running.value && failureUnseen.mapImage ? 'map image' : '',
    !osm.running.value && failureUnseen.osm ? 'OSM data' : '',
  ].filter(Boolean)
  if (failed.length) out.push({ text: `${listNames(failed)} failed: see the Download tab`, error: true })
  return out
})

/** Right side: the Preview error first, then an error nothing caught (useUnexpectedError.ts), then the downloads */
const messages = computed<Message[]>(() => [
  ...(error.value ? [{ text: error.value, error: true }] : []),
  ...(unexpected.message.value ? [{ text: unexpected.message.value, error: true }] : []),
  ...downloadMessages.value,
])
const messagesText = computed(() => messages.value.map(m => m.text).join(' · '))
/** Read out: an error at once, "ready" politely; the counting progress not at all (it changes with every chunk) */
const messagesRole = computed(() => messages.value.some(m => m.error) ? 'alert' : downloadMessages.value.some(m => /ready:/.test(m.text)) ? 'status' : undefined)

/** Water and flat to steep land of the last Preview as shown, with the Modify stages; on CS1 / CS2 of the playable area,
 * said so on CS2, whose world map is an output of its own (user decision 2026-12-19) */
const shares = computed(() => {
  const s = session.landShares.value
  if (!s || session.demStatus.value !== 'ready' || session.waterStatus.value !== 'ready') return undefined
  const [water, flat, hilly, steep] = wholePercents([s.water, s.flat, s.hilly, s.steep])
  const p = session.snapshot.value
  const area = p && mapSpec[p.gridType].grid.play ? 'the playable area' : 'the area'
  const [from, to] = [FLAT_SLOPE, STEEP_SLOPE].map(v => Math.round(v * 100))
  return {
    text: `Water ${water}% · Flat ${flat}% · Hilly ${hilly}% · Steep ${steep}%${p?.gridType === 'cs2' ? ' (Playable area)' : ''}`,
    title: `Shares of ${area}, with the Modify stages. Slope over about 100 m: flat below ${from}%, hilly ${from}–${to}%, steep from ${to}%`,
  }
})

/** The items of the left side, in order */
const items = computed<{ key: string, text: string, kind?: 'main' | 'shares', error?: boolean, title?: string }[]>(() => [
  ...(terrainText.value ? [{ key: 'terrain', text: terrainText.value, kind: 'main' as const, error: session.demStatus.value === 'error' }] : []),
  ...layers.value.map(l => ({ key: l.name, text: `${l.name}: ${l.state}`, error: l.state === 'failed' })),
  ...(zoomText.value ? [{ key: 'zoom', text: zoomText.value }] : []),
  ...(shares.value ? [{ key: 'shares', kind: 'shares' as const, ...shares.value }] : []),
])

/** Conditions of the last Preview: preset, resolution and pixel spacing */
const lastPreview = computed(() => {
  const p = session.snapshot.value
  // Only once that Preview is done (during a run the snapshot is the run's own)
  if (!p || session.demStatus.value !== 'ready') return ''
  const intervals = p.sampling === 'vertex' ? p.outputResolution - 1 : p.outputResolution
  return `Last preview: ${mapSpec[p.gridType].name} · ${resolutionText(p.outputResolution, p.outputResolutionH)} px · ${(p.sizeKm * 1000 / intervals).toFixed(1)} m/px`
})

// Messages longer than their space scroll without end (user decision 2026-12-10): a copy follows the text 3rem after
// its end, and the pair moves left at a steady speed; when the copy reaches the start the loop begins again, so the
// seam does not show. Only when the text does not fit. Hover (mouse), a tap or keyboard focus (a tab stop only while it scrolls) pauses it
// (WCAG 2.2.2). With "reduce motion" it does not move: the bar wraps to show the whole text
const SCROLL_PX_PER_S = 40
/** Before the first loop, so the start can be read */
const START_DELAY_MS = 2000
const messageBox = ref<HTMLElement>()
const messageTrack = ref<HTMLElement>()
const messageText = ref<HTMLElement>()
const messageCopy = ref<HTMLElement>()
/** The text does not fit and scrolls: the copy is shown */
const looping = ref(false)
const reduceMotion = ref(false)
let motionQuery: MediaQueryList | undefined
const onMotionChange = () => {
  reduceMotion.value = !!motionQuery?.matches
}
let scroll: Animation | undefined
/** Paused by a tap (touch / pen), kept until the next tap */
let tapPaused = false
let resizeObserver: ResizeObserver | undefined
/** Text width, box width and motion setting of the running scroll: a progress count that keeps the width (tabular
 * figures) does not restart it */
let measured = ''

const stopScroll = () => {
  scroll?.cancel()
  scroll = undefined
  tapPaused = false
}
/** (Re)start the scroll for the current text and width (nothing when it fits or motion is reduced) */
const updateScroll = async () => {
  const box = messageBox.value
  const text = messageText.value
  const now = box && text ? `${text.offsetWidth}:${box.clientWidth}:${reduceMotion.value}` : ''
  if (now && now === measured) return
  measured = now
  stopScroll()
  looping.value = !!box && !!text && !reduceMotion.value && text.offsetWidth - box.clientWidth > 1
  if (!looping.value) return
  await nextTick()
  const track = messageTrack.value
  const copy = messageCopy.value
  if (!track || !copy || !looping.value) return
  // One loop: from the text's start to the copy's start (the text's width and the 3rem gap)
  const distance = copy.offsetLeft - text!.offsetLeft
  scroll = track.animate(
    [{ transform: 'translateX(0)' }, { transform: `translateX(${-distance}px)` }],
    { duration: distance / SCROLL_PX_PER_S * 1000, delay: START_DELAY_MS, iterations: Infinity, easing: 'linear' },
  )
}
const onMessageEnter = (e: PointerEvent) => {
  if (e.pointerType === 'mouse') scroll?.pause()
}
const onMessageLeave = (e: PointerEvent) => {
  if (e.pointerType === 'mouse' && !tapPaused) scroll?.play()
}
const onMessageTap = (e: PointerEvent) => {
  if (e.pointerType === 'mouse' || !scroll) return
  tapPaused = !tapPaused
  if (tapPaused) scroll.pause()
  else scroll.play()
}
const onMessageFocus = () => scroll?.pause()
const onMessageBlur = () => {
  if (!tapPaused) scroll?.play()
}

watch([messagesText, reduceMotion], async () => {
  await nextTick()
  resizeObserver?.disconnect()
  if (messageBox.value) resizeObserver?.observe(messageBox.value)
  if (messageText.value) resizeObserver?.observe(messageText.value)
  void updateScroll()
})
onMounted(() => {
  motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  onMotionChange()
  motionQuery.addEventListener('change', onMotionChange)
  // The space changes with the window and the other items of the bar; once per frame
  let frame = 0
  resizeObserver = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => void updateScroll())
  })
  if (messageBox.value) resizeObserver.observe(messageBox.value)
})
onBeforeUnmount(() => {
  motionQuery?.removeEventListener('change', onMotionChange)
  resizeObserver?.disconnect()
  stopScroll()
})
</script>

<template>
  <footer class="status-bar" :class="{ wrap: reduceMotion && messages.length }">
    <ProgressLine v-if="bar" :key="`${bar.label} ${previewRun}`" :label="bar.label" :position="bar.position" />
    <span class="visually-hidden" role="status">{{ terrainAnnouncement }}</span>
    <template v-for="(item, i) in items" :key="item.key">
      <span v-if="i" class="sep" aria-hidden="true">·</span>
      <span :class="[item.kind, { error: item.error }]" :title="item.title">{{ item.text }}</span>
    </template>
    <span
      v-if="messages.length"
      ref="messageBox"
      class="end messages"
      :class="{ wrap: reduceMotion }"
      :role="messagesRole"
      :title="messagesText"
      :tabindex="looping ? 0 : undefined"
      @pointerenter="onMessageEnter"
      @pointerleave="onMessageLeave"
      @pointerup="onMessageTap"
      @focus="onMessageFocus"
      @blur="onMessageBlur"
    ><span ref="messageTrack" class="end-track"><span ref="messageText" class="end-text"><template v-for="(m, i) in messages" :key="i"><span v-if="i" class="sep" aria-hidden="true"> · </span><span :class="{ error: m.error }">{{ m.text }}</span></template></span><span
      v-if="looping"
      ref="messageCopy"
      class="end-text end-copy"
      aria-hidden="true"
    ><template v-for="(m, i) in messages" :key="i"><span v-if="i" class="sep"> · </span><span :class="{ error: m.error }">{{ m.text }}</span></template></span></span></span>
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

// The scrolling messages: the box clips, the text moves inside it (no ellipsis, the end comes into view)
.end.messages {
  text-overflow: clip;

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: 2px;
  }
}

.end-track,
.end-text {
  display: inline-block;
}

// The copy that closes the loop, 3rem after the text's end
.end-copy {
  margin-left: 3rem;
}

// Reduce motion: the bar wraps and the messages show in full on as many lines as it needs
.status-bar.wrap {
  flex-wrap: wrap;
  row-gap: .25rem;
  padding-block: .5rem;
  white-space: normal;
}

.end.wrap {
  overflow: visible;

  .end-track,
  .end-text {
    display: inline;
  }
}

.error {
  color: var(--md-sys-color-error);
}

// For screen readers only
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
