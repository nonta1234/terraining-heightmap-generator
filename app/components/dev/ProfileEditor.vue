<script setup lang="ts">
// Shoreline profile editor (ADR 0005 §14 / §22), temporary developer version.
// One graph: left = water side (S from −1 to 0), right = land side (0 to 1), center = shoreline (S = 0, fixed).
// Drag points to move them (the array is re-sorted by x on every move), double-click to add,
// right-click or drag outside the graph to remove.
import { MIN_GAP, PROFILE_PRESETS, profileCurve, type ProfilePoint, type ProfilePreset } from '~/core/water/profile'

type Side = 'water' | 'land'

const props = withDefaults(defineProps<{
  water: ProfilePoint[]
  land: ProfilePoint[]
  /** Show the preset selects under the graph (the Ver3 panel puts its own in its rows) */
  presets?: boolean
}>(), { presets: true })
const emit = defineEmits<{
  'update:water': [ProfilePoint[]]
  'update:land': [ProfilePoint[]]
}>()

const W = 480
const H = 232
const PAD = 22
/** Room under the plot for the −W / shoreline / +W labels */
const PAD_BOTTOM = 32
const REMOVE_MARGIN = 28
const plotW = W - PAD * 2
const plotH = H - PAD - PAD_BOTTOM

/** Water 3 : land 2 (user decision 2026-12-07; the water side has more points): the shoreline sits at 3/5 of the
 * width, the water surface at 3/5 of the height from the bottom */
const SPLIT = 0.6

// Graph coordinates (X in [−1, 1], S in [−1, 1]) <-> SVG pixels; each side keeps its own scale on both axes
const toPx = (X: number, S: number) => ({
  x: PAD + (X < 0 ? (1 + X) * SPLIT : SPLIT + X * (1 - SPLIT)) * plotW,
  y: PAD + (S >= 0 ? (1 - S) * (1 - SPLIT) : (1 - SPLIT) - S * SPLIT) * plotH,
})
const fromPx = (px: number, py: number) => {
  const t = (px - PAD) / plotW
  const u = (py - PAD) / plotH
  return {
    X: t < SPLIT ? t / SPLIT - 1 : (t - SPLIT) / (1 - SPLIT),
    S: u < 1 - SPLIT ? 1 - u / (1 - SPLIT) : -(u - (1 - SPLIT)) / SPLIT,
  }
}

/** Point of one side in graph coordinates */
const graphPoint = (side: Side, p: ProfilePoint) => (side === 'water' ? toPx(-p.x, -p.y) : toPx(p.x, p.y))

const curvePath = (side: Side) => {
  const f = profileCurve(side === 'water' ? props.water : props.land)
  const parts: string[] = []
  for (let i = 0; i <= 100; i++) {
    const t = i / 100
    const p = side === 'water' ? toPx(-t, -f(t)) : toPx(t, f(t))
    parts.push(`${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
  }
  return parts.join(' ')
}
const waterPath = computed(() => curvePath('water'))
const landPath = computed(() => curvePath('land'))

const svgRef = ref<SVGSVGElement>()
const drag = ref<{ side: Side, point: ProfilePoint, outside: boolean }>()

const localPos = (e: PointerEvent | MouseEvent) => {
  const r = svgRef.value!.getBoundingClientRect()
  return { px: (e.clientX - r.left) * W / r.width, py: (e.clientY - r.top) * H / r.height }
}

const setSide = (side: Side, points: ProfilePoint[]) => {
  const sorted = [...points].sort((a, b) => a.x - b.x)
  if (side === 'water') emit('update:water', sorted)
  else emit('update:land', sorted)
}

/** Clamp to the side's open interval in x and to [0, 1] in y (the profile never crosses the shoreline height) */
const clampToSide = (side: Side, X: number, S: number): ProfilePoint => {
  const x = side === 'water' ? -X : X
  const y = side === 'water' ? -S : S
  return { x: Math.min(Math.max(x, MIN_GAP), 1 - MIN_GAP), y: Math.min(Math.max(y, 0), 1) }
}

const onPointDown = (e: PointerEvent, side: Side, point: ProfilePoint) => {
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  drag.value = { side, point, outside: false }
}

const onPointerMove = (e: PointerEvent) => {
  const d = drag.value
  if (!d) return
  const { px, py } = localPos(e)
  d.outside = px < -REMOVE_MARGIN || px > W + REMOVE_MARGIN || py < -REMOVE_MARGIN || py > H + REMOVE_MARGIN
  const { X, S } = fromPx(px, py)
  const c = clampToSide(d.side, X, S)
  // Track the point by reference so that re-sorting does not swap the grabbed point
  d.point.x = c.x
  d.point.y = c.y
  setSide(d.side, d.side === 'water' ? props.water : props.land)
}

const onPointerUp = () => {
  const d = drag.value
  if (!d) return
  if (d.outside) removePoint(d.side, d.point)
  drag.value = undefined
}

const removePoint = (side: Side, point: ProfilePoint) => {
  setSide(side, (side === 'water' ? props.water : props.land).filter(p => p !== point))
}

const onDoubleClick = (e: MouseEvent) => {
  const { px, py } = localPos(e)
  const { X, S } = fromPx(px, py)
  const side: Side = X < 0 ? 'water' : 'land'
  setSide(side, [...(side === 'water' ? props.water : props.land), clampToSide(side, X, S)])
}

const applyPreset = (side: Side, preset: ProfilePreset) => {
  setSide(side, PROFILE_PRESETS[preset].map(p => ({ ...p })))
}
const presetNames = Object.keys(PROFILE_PRESETS) as ProfilePreset[]

const origin = toPx(0, 0)
const corners = { tl: toPx(-1, 1), br: toPx(1, -1), waterEnd: toPx(-1, -1), landEnd: toPx(1, 1) }
</script>

<template>
  <div class="profile-editor">
    <svg
      ref="svgRef"
      :viewBox="`0 0 ${W} ${H}`"
      class="graph"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @dblclick="onDoubleClick"
      @contextmenu.prevent
    >
      <rect :x="PAD" :y="PAD" :width="plotW" :height="plotH" class="frame" />
      <rect :x="PAD" :y="origin.y" :width="plotW * SPLIT" :height="plotH * SPLIT" class="water-area" />
      <line :x1="corners.tl.x" :y1="origin.y" :x2="corners.br.x" :y2="origin.y" class="axis" />
      <line :x1="origin.x" :y1="corners.tl.y" :x2="origin.x" :y2="corners.br.y" class="axis" />
      <text :x="PAD + 5" :y="PAD + 17" class="label">Water</text>
      <text :x="W - PAD - 5" :y="PAD + plotH - 7" class="label end">Land</text>
      <text :x="PAD" :y="H - 6" class="label">−W</text>
      <text :x="origin.x" :y="H - 6" class="label middle">shoreline</text>
      <text :x="W - PAD" :y="H - 6" class="label end">+W</text>

      <path :d="waterPath" class="curve water" />
      <path :d="landPath" class="curve land" />

      <circle :cx="origin.x" :cy="origin.y" r="4" class="fixed" />
      <circle :cx="corners.waterEnd.x" :cy="corners.waterEnd.y" r="4" class="fixed" />
      <circle :cx="corners.landEnd.x" :cy="corners.landEnd.y" r="4" class="fixed" />

      <template v-for="side in (['water', 'land'] as const)" :key="side">
        <circle
          v-for="(p, i) in (side === 'water' ? props.water : props.land)"
          :key="`${side}-${i}`"
          :cx="graphPoint(side, p).x"
          :cy="graphPoint(side, p).y"
          r="7"
          class="handle"
          :class="{ removing: drag?.point === p && drag.outside }"
          @pointerdown.stop="onPointDown($event, side, p)"
          @dblclick.stop
          @contextmenu.prevent.stop="removePoint(side, p)"
        />
      </template>
    </svg>
    <div v-if="props.presets" class="presets">
      <label>Water preset
        <select @change="applyPreset('water', ($event.target as HTMLSelectElement).value as ProfilePreset)">
          <option value="" selected disabled>—</option>
          <option v-for="name in presetNames" :key="name" :value="name">{{ name }}</option>
        </select>
      </label>
      <label>Land preset
        <select @change="applyPreset('land', ($event.target as HTMLSelectElement).value as ProfilePreset)">
          <option value="" selected disabled>—</option>
          <option v-for="name in presetNames" :key="name" :value="name">{{ name }}</option>
        </select>
      </label>
    </div>
  </div>
</template>

<style scoped>
/* Layout only; temporary developer tool (final look: user decision) */
.graph {
  display: block;
  width: 480px;
  height: 232px;
  touch-action: none;
  user-select: none;
}

.frame {
  fill: rgb(255 255 255 / 4%);
  stroke: rgb(255 255 255 / 30%);
}

.water-area {
  fill: rgb(60 120 220 / 12%);
}

.axis {
  stroke: rgb(255 255 255 / 40%);
  stroke-dasharray: 3 3;
}

.label {
  fill: #fff;
  /* SVG units: the graph is scaled to its box (about 2/3 in the Ver3 side panel) */
  font-size: 16px;
}

.label.middle {
  text-anchor: middle;
}

.label.end {
  text-anchor: end;
}

.curve {
  fill: none;
  stroke-width: 2;
}

.curve.water {
  stroke: #5aa0ff;
}

.curve.land {
  stroke: #f0a050;
}

.fixed {
  fill: #fff;
}

.handle {
  fill: #fff;
  stroke: #333;
  cursor: grab;
}

.handle.removing {
  fill: #f55;
}

.presets {
  display: flex;
  gap: 8px;
  margin-top: 4px;
}

.presets label {
  color: #fff;
}
</style>
