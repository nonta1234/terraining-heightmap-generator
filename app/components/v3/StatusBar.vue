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

// An error longer than its space scrolls without end (user decision 2026-12-10): a copy follows the text 3rem after
// its end, and the pair moves left at a steady speed; when the copy reaches the start the loop begins again, so the
// seam does not show. Only when the text does not fit. Hover (mouse), a tap or keyboard focus pauses it
// (WCAG 2.2.2). With "reduce motion" it does not move: the bar wraps to show the whole text
const SCROLL_PX_PER_S = 40
/** Before the first loop, so the start can be read */
const START_DELAY_MS = 2000
const errorBox = ref<HTMLElement>()
const errorTrack = ref<HTMLElement>()
const errorText = ref<HTMLElement>()
const errorCopy = ref<HTMLElement>()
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

const stopScroll = () => {
  scroll?.cancel()
  scroll = undefined
  tapPaused = false
}
/** Restart the scroll for the current text and width (nothing when it fits or motion is reduced) */
const updateScroll = async () => {
  stopScroll()
  const box = errorBox.value
  const text = errorText.value
  looping.value = !!box && !!text && !reduceMotion.value && text.offsetWidth - box.clientWidth > 1
  if (!looping.value) return
  await nextTick()
  const track = errorTrack.value
  const copy = errorCopy.value
  if (!track || !copy || !looping.value) return
  // One loop: from the text's start to the copy's start (the text's width and the 3rem gap)
  const distance = copy.offsetLeft - text!.offsetLeft
  scroll = track.animate(
    [{ transform: 'translateX(0)' }, { transform: `translateX(${-distance}px)` }],
    { duration: distance / SCROLL_PX_PER_S * 1000, delay: START_DELAY_MS, iterations: Infinity, easing: 'linear' },
  )
}
const onErrorEnter = (e: PointerEvent) => {
  if (e.pointerType === 'mouse') scroll?.pause()
}
const onErrorLeave = (e: PointerEvent) => {
  if (e.pointerType === 'mouse' && !tapPaused) scroll?.play()
}
const onErrorTap = (e: PointerEvent) => {
  if (e.pointerType === 'mouse' || !scroll) return
  tapPaused = !tapPaused
  if (tapPaused) scroll.pause()
  else scroll.play()
}
const onErrorFocus = () => scroll?.pause()
const onErrorBlur = () => {
  if (!tapPaused) scroll?.play()
}

watch([error, reduceMotion], async () => {
  await nextTick()
  resizeObserver?.disconnect()
  if (errorBox.value) resizeObserver?.observe(errorBox.value)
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
  if (errorBox.value) resizeObserver.observe(errorBox.value)
})
onBeforeUnmount(() => {
  motionQuery?.removeEventListener('change', onMotionChange)
  resizeObserver?.disconnect()
  stopScroll()
})
</script>

<template>
  <footer class="status-bar" :class="{ wrap: reduceMotion && error }">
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
    <span
      v-if="error"
      ref="errorBox"
      class="end error"
      :class="{ wrap: reduceMotion }"
      role="alert"
      :title="error"
      tabindex="0"
      @pointerenter="onErrorEnter"
      @pointerleave="onErrorLeave"
      @pointerup="onErrorTap"
      @focus="onErrorFocus"
      @blur="onErrorBlur"
    ><span ref="errorTrack" class="end-track"><span ref="errorText" class="end-text">{{ error }}</span><span
      v-if="looping"
      ref="errorCopy"
      class="end-text end-copy"
      aria-hidden="true"
    >{{ error }}</span></span></span>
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

// The scrolling error: the box clips, the text moves inside it (no ellipsis, the end comes into view)
.end.error {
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

// Reduce motion: the bar wraps and the error shows in full on as many lines as it needs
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
</style>
