<script setup lang="ts">
// Progress line: moves to `at` at once, then on toward `upTo`, slower and slower, until the next report, so a step
// that cannot tell how far it is does not look frozen. An animation of the transform: the browser runs it off the main
// thread, so it goes on while the page is busy (building the terrain). Never goes back: give a new run a new key
import type { BarPosition } from '~/types/progress'

const props = defineProps<{ label: string, position: BarPosition }>()

const line = useTemplateRef<HTMLElement>('line')
let animation: Animation | undefined
let movedAt = 0
let timer: ReturnType<typeof setTimeout> | undefined

/** Time to reach `at` */
const STEP_MS = 200
/** Reports closer than this are taken together: an animation started over at every one of them would never get going */
const MIN_INTERVAL_MS = 100
/** Half of the way from `at` to `upTo` takes this long */
const HALF_MS = 3000
/** Points of the slow part (ms after `at`); the line stands still after the last one */
const SLOW_MS = [500, 1000, 2000, 4000, 8000, 15_000, 30_000, 60_000, 120_000, 300_000]

const shown = (el: HTMLElement) => {
  const t = getComputedStyle(el).transform
  return t === 'none' ? 0 : new DOMMatrixReadOnly(t).a
}

const move = () => {
  timer = undefined
  const el = line.value
  if (!el) return
  movedAt = performance.now()
  const from = animation ? shown(el) : 0
  const at = Math.min(1, Math.max(from, props.position.at))
  const upTo = Math.min(1, Math.max(at, props.position.upTo))
  const duration = STEP_MS + SLOW_MS.at(-1)!
  const frame = (x: number, ms: number) => ({ transform: `scaleX(${x})`, offset: ms / duration })
  const next = el.animate([
    frame(from, 0),
    frame(at, STEP_MS),
    ...SLOW_MS.map(ms => frame(at + (upTo - at) * ms / (ms + HALF_MS), STEP_MS + ms)),
  ], { duration, fill: 'forwards' })
  animation?.cancel()
  animation = next
}

onMounted(move)
watch(() => [props.position.at, props.position.upTo], () => {
  timer ??= setTimeout(move, Math.max(0, movedAt + MIN_INTERVAL_MS - performance.now()))
})
onBeforeUnmount(() => {
  clearTimeout(timer)
  animation?.cancel()
})
</script>

<template>
  <div
    class="progress"
    role="progressbar"
    :aria-label="label"
    :aria-valuenow="Math.round(position.at * 100)"
    aria-valuemin="0"
    aria-valuemax="100"
  >
    <i ref="line"></i>
  </div>
</template>

<style lang="scss" scoped>
// M3 linear progress on the top edge: track surface-container-highest, indicator primary
.progress {
  position: absolute;
  inset: 0 0 auto;
  height: 3px;
  overflow: hidden;
  background: var(--md-sys-color-surface-container-highest);

  i {
    display: block;
    height: 100%;
    background: var(--md-sys-color-primary);
    transform: scaleX(0);
    transform-origin: left;
  }
}
</style>
