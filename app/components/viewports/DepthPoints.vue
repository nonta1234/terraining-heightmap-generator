<script setup lang="ts">
// Depth points of the area depth correction on the 2D preview (ADR 0007 §6, ADR 0015 §6): shown and edited only on
// the Modify tab's Seabed & Depth stage, in 2D, with the correction on (3D shows no points, user decision 2026-12-04).
// Double-click adds a point, drag moves the selected points, right-click or the Delete key deletes; Shift+click adds a
// point to the selection or takes it out, Shift+drag on the map selects the points in a rectangle, Escape or a click
// elsewhere on the map (not a pan) clears the selection. The 4 corners stay at the corners and stay. No undo or confirmation (ADR 0015 §2). Colors as the map
// frame handles (GRID_BLUE, composables/map/layers.ts)
import { CORNER_COUNT } from '~/core/water/depthCorrection'

const session = usePreviewSession()
const st = usePipelineStages()
const { tab } = useTab()

/** The correction editing screen: Seabed & Depth open with the correction on and the water layers there */
const editing = computed(() => tab.value === 'modify' && st.currentStage.value === 'seabedDepth'
  && st.correctionActive.value && session.waterStatus.value === 'ready')
/** The points are shown and edited in 2D only */
const active = computed(() => editing.value && session.viewMode.value === '2d')

// On the editing screen the water gets darker with the correction, in 2D and 3D (user decision 2026-12-07)
watch(editing, on => session.setCorrectionShade(on), { immediate: true })
// While the points are edited (2D) the elevation contours are off; they come back as they were (user decision 2026-12-12)
watch(active, on => session.setContourSuppressed(on), { immediate: true })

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

const selected = computed(() => new Set(st.selectedPoints.value))

/** Dragging the selected points: where the drag started (normalized) and the points' start positions */
let drag: { x: number, y: number, points: { i: number, x: number, y: number }[] } | undefined
const onPointDown = (e: PointerEvent, i: number) => {
  if (e.button !== 0) return
  const sel = st.selectedPoints.value
  if (e.shiftKey) {
    // Shift+click: add the point to the selection or take it out (no drag)
    st.selectPoints(sel.includes(i) ? sel.filter(k => k !== i) : [...sel, i])
    return
  }
  // A point outside the selection becomes the only one; one inside drags the whole selection
  if (!sel.includes(i)) st.selectPoints([i])
  const pos = localPos(e)
  const n = session.toNormalized(pos.x, pos.y)
  const points = st.selectedPoints.value
    .filter(k => k >= CORNER_COUNT)
    .map(k => ({ i: k, x: st.correction.points[k]!.x, y: st.correction.points[k]!.y }))
  if (!n || !points.length) return
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  drag = { x: n.x, y: n.y, points }
}
const onPointMove = (e: PointerEvent) => {
  if (!drag) return
  const { x, y } = localPos(e)
  const n = session.toNormalized(x, y)
  if (n) st.movePoints(drag.points, n.x - drag.x, n.y - drag.y)
}
const onPointUp = () => {
  drag = undefined
}

/** Shift+drag on the map: the rectangle (screen px) and the selection it adds to */
const marquee = ref<{ x0: number, y0: number, x1: number, y1: number }>()
let marqueeBase: number[] = []
const marqueeRect = computed(() => {
  const m = marquee.value
  if (!m) return undefined
  return { x: Math.min(m.x0, m.x1), y: Math.min(m.y0, m.y1), width: Math.abs(m.x1 - m.x0), height: Math.abs(m.y1 - m.y0) }
})
const selectInMarquee = () => {
  const r = marqueeRect.value
  if (!r) return
  const inside = screenPoints.value
    .filter(sp => sp.s && sp.s.x >= r.x && sp.s.x <= r.x + r.width && sp.s.y >= r.y && sp.s.y <= r.y + r.height)
    .map(sp => sp.i)
  st.selectPoints([...marqueeBase, ...inside])
}
/** Pointer moves (px) up to which a press on the map is a click, not a pan */
const CLICK_SLOP_PX = 4
/** A plain press on the map (not on a point or the view controls): a click there clears the selection */
let mapPress: { x: number, y: number } | undefined
// Listened in the capture phase on the viewport element, so that the map does not pan under a Shift+drag
const onHostPointerDown = (e: PointerEvent) => {
  mapPress = undefined
  if (!active.value || e.button !== 0) return
  if ((e.target as Element).closest('.handle')) return
  if (!e.shiftKey) {
    // The map still pans: only remember the press
    if (e.target instanceof HTMLCanvasElement) mapPress = { x: e.clientX, y: e.clientY }
    return
  }
  e.stopPropagation()
  e.preventDefault()
  host!.setPointerCapture(e.pointerId)
  const { x, y } = localPos(e)
  marqueeBase = [...st.selectedPoints.value]
  marquee.value = { x0: x, y0: y, x1: x, y1: y }
}
const onHostPointerMove = (e: PointerEvent) => {
  if (!marquee.value) return
  const { x, y } = localPos(e)
  marquee.value = { ...marquee.value, x1: x, y1: y }
  selectInMarquee()
}
const onHostPointerUp = (e: PointerEvent) => {
  marquee.value = undefined
  const p = mapPress
  mapPress = undefined
  if (p && e.type === 'pointerup' && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= CLICK_SLOP_PX) st.selectPoints([])
}

/** Delete / Backspace deletes the selected points (the corners stay), Escape clears the selection; not while typing */
const onKeyDown = (e: KeyboardEvent) => {
  if (!active.value || !st.selectedPoints.value.length || e.altKey || e.ctrlKey || e.metaKey) return
  const t = e.target as HTMLElement | null
  if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault()
    st.removePoints(st.selectedPoints.value)
  } else if (e.key === 'Escape') {
    st.selectPoints([])
  }
}

// Double-click and right-click land on the viewer under the overlay: listen on the viewport element
const onDoubleClick = (e: MouseEvent) => {
  if (!active.value || !(e.target instanceof HTMLCanvasElement)) return
  // Adds a point here instead of zooming in (listened in the capture phase, before the viewer)
  e.stopPropagation()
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
  host?.addEventListener('dblclick', onDoubleClick, { capture: true })
  host?.addEventListener('contextmenu', onContextMenu)
  host?.addEventListener('pointerdown', onHostPointerDown, { capture: true })
  host?.addEventListener('pointermove', onHostPointerMove)
  host?.addEventListener('pointerup', onHostPointerUp)
  host?.addEventListener('pointercancel', onHostPointerUp)
  window.addEventListener('keydown', onKeyDown)
})
onBeforeUnmount(() => {
  session.setContourSuppressed(false)
  host?.removeEventListener('dblclick', onDoubleClick, { capture: true })
  host?.removeEventListener('contextmenu', onContextMenu)
  host?.removeEventListener('pointerdown', onHostPointerDown, { capture: true })
  host?.removeEventListener('pointermove', onHostPointerMove)
  host?.removeEventListener('pointerup', onHostPointerUp)
  host?.removeEventListener('pointercancel', onHostPointerUp)
  window.removeEventListener('keydown', onKeyDown)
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
          :class="{ selected: selected.has(sp.i) }"
          @pointerdown.stop="onPointDown($event, sp.i)"
          @pointermove="onPointMove"
          @pointerup="onPointUp"
          @pointercancel="onPointUp"
          @dblclick.stop
          @contextmenu.prevent.stop
        />
        <circle
          v-else
          :cx="sp.s.x"
          :cy="sp.s.y"
          r="7"
          class="handle"
          :class="{ selected: selected.has(sp.i) }"
          @pointerdown.stop="onPointDown($event, sp.i)"
          @pointermove="onPointMove"
          @pointerup="onPointUp"
          @pointercancel="onPointUp"
          @dblclick.stop
          @contextmenu.prevent.stop="st.removePoints([sp.i])"
        />
        <text :x="sp.s.x + 12" :y="sp.s.y + 5" class="depth">{{ sp.depth }} m</text>
      </template>
    </g>
    <rect v-if="marqueeRect" v-bind="marqueeRect" class="marquee" />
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

.marquee {
  fill: rgb(47 111 237 / 12%);
  stroke: #2f6fed;
  stroke-width: 1;
  stroke-dasharray: 4 3;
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
