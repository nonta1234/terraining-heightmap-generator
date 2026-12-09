<script setup lang="ts">
// Depth points of the area depth correction on the 2D preview (ADR 0007 §6, ADR 0015 §6): shown and edited only on
// the Modify tab's Seabed & Depth stage, in 2D, with the correction on (3D shows no points, user decision 2026-12-04).
// Double-click adds a point, drag moves it, right-click deletes it; the 4 corners stay at the corners and stay.
// No undo or confirmation (ADR 0015 §2). Colors as the map frame handles (GRID_BLUE)
import { CORNER_COUNT } from '~/core/water/depthCorrection'

const session = usePreviewSession()
const st = usePipelineStages()
const { phase } = useV3Phase()

/** The correction editing screen: Seabed & Depth open with the correction on and the water layers there */
const editing = computed(() => phase.value === 'modify' && st.currentStage.value === 'seabedDepth'
  && st.correction.enabled && session.waterStatus.value === 'ready')
/** The points are shown and edited in 2D only */
const active = computed(() => editing.value && session.viewMode.value === '2d')

// On the editing screen the water gets darker with the correction, in 2D and 3D (user decision 2026-12-07)
watch(editing, on => session.setCorrectionShade(on), { immediate: true })

const svgRef = ref<SVGSVGElement>()

/** Points on the screen; recomputed on every drawn frame (pan and zoom) */
const screenPoints = computed(() => {
  void session.viewTick.value
  if (!active.value) return []
  return st.correction.points.map((p, i) => ({ i, depth: p.depth, s: session.toScreen(p.x, p.y) }))
})

const localPos = (e: MouseEvent) => {
  const r = svgRef.value!.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}

let dragging = -1
const onPointDown = (e: PointerEvent, i: number) => {
  if (e.button !== 0) return
  st.selectedPoint.value = i
  if (i < CORNER_COUNT) return
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  dragging = i
}
const onPointMove = (e: PointerEvent) => {
  if (dragging < 0) return
  const { x, y } = localPos(e)
  const n = session.toNormalized(x, y)
  if (n) st.movePoint(dragging, n.x, n.y)
}
const onPointUp = () => {
  dragging = -1
}

// Double-click and right-click land on the viewer under the overlay: listen on the stage element
const onDoubleClick = (e: MouseEvent) => {
  if (!active.value) return
  const { x, y } = localPos(e)
  const n = session.toNormalized(x, y)
  if (n) st.addPoint(n.x, n.y)
}
const onContextMenu = (e: MouseEvent) => {
  if (active.value) e.preventDefault()
}
let host: HTMLElement | null = null
onMounted(() => {
  host = svgRef.value?.parentElement ?? null
  host?.addEventListener('dblclick', onDoubleClick)
  host?.addEventListener('contextmenu', onContextMenu)
})
onBeforeUnmount(() => {
  host?.removeEventListener('dblclick', onDoubleClick)
  host?.removeEventListener('contextmenu', onContextMenu)
})
</script>

<template>
  <svg ref="svgRef" class="depth-points" :class="{ active }" aria-hidden="true">
    <g v-for="sp in screenPoints" :key="sp.i">
      <template v-if="sp.s">
        <rect
          v-if="sp.i < CORNER_COUNT"
          :x="sp.s.x - 6"
          :y="sp.s.y - 6"
          width="12"
          height="12"
          class="handle corner"
          :class="{ selected: sp.i === st.selectedPoint.value }"
          @pointerdown.stop="onPointDown($event, sp.i)"
          @dblclick.stop
          @contextmenu.prevent.stop
        />
        <circle
          v-else
          :cx="sp.s.x"
          :cy="sp.s.y"
          r="7"
          class="handle"
          :class="{ selected: sp.i === st.selectedPoint.value }"
          @pointerdown.stop="onPointDown($event, sp.i)"
          @pointermove="onPointMove"
          @pointerup="onPointUp"
          @pointercancel="onPointUp"
          @dblclick.stop
          @contextmenu.prevent.stop="st.removePoint(sp.i)"
        />
        <text :x="sp.s.x + 12" :y="sp.s.y + 5" class="depth">{{ sp.depth }} m</text>
      </template>
    </g>
  </svg>
</template>

<style lang="scss" scoped>
.depth-points {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}

.handle {
  fill: #fff;
  stroke: #2f6fed;
  stroke-width: 2.5;
  cursor: grab;
  pointer-events: auto;
  touch-action: none;

  &:active {
    cursor: grabbing;
  }

  &.corner {
    cursor: pointer;
  }

  &.selected {
    fill: #2f6fed;
    stroke: #fff;
  }
}

.depth {
  fill: #fff;
  font-size: 14px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  paint-order: stroke;
  stroke: rgb(0 0 0 / 75%);
  stroke-width: 3px;
  stroke-linejoin: round;
}
</style>
