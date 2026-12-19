<script setup lang="ts">
// Elevation (water: depth) and slope of the point picked in the preview with a click, right-click or tap (user decision
// 2026-12-20), in 2D and 3D: a dot on the terrain and a label over it that follow the camera and the changes on the
// Modify tab. Closed with its button, Escape, or a click beside the area
const session = usePreviewSession()
const rootRef = ref<HTMLElement>()

/** Room the label needs over the dot and to each side of it (px); without it, it goes below or aside */
const LABEL_ROOM_TOP = 76
const LABEL_HALF_WIDTH = 84

const place = computed(() => {
  void session.viewTick.value
  const el = rootRef.value
  const p = session.pickedPoint.value && session.pickedOnScreen()
  if (!el || !p || p.x < 0 || p.y < 0 || p.x > el.clientWidth || p.y > el.clientHeight) return undefined
  const x = Math.max(Math.min(p.x, el.clientWidth - LABEL_HALF_WIDTH), LABEL_HALF_WIDTH)
  return { dot: p, labelX: x, below: p.y < LABEL_ROOM_TOP }
})

/** No "-0.0" */
const meters = (v: number) => `${(Math.round(v * 10) / 10 + 0).toFixed(1)} m`
const rows = computed(() => {
  const r = session.pickedPoint.value?.reading
  if (!r) return []
  const height = { name: r.depth === undefined ? 'Elevation' : 'Bottom', value: meters(r.height) }
  if (r.depth !== undefined) return [{ name: 'Depth', value: meters(r.depth) }, height]
  return r.slope === undefined ? [height] : [height, { name: 'Slope', value: `${Math.round(r.slope * 100)}%` }]
})

const onKeyDown = (e: KeyboardEvent) => {
  if (e.key === 'Escape') session.clearPickedPoint()
}
onMounted(() => window.addEventListener('keydown', onKeyDown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown))
</script>

<template>
  <div ref="rootRef" class="point-readout">
    <template v-if="place">
      <span class="dot" :style="{ transform: `translate(${place.dot.x}px, ${place.dot.y}px)` }"></span>
      <div
        class="label"
        :class="{ below: place.below }"
        :style="{ left: `${place.labelX}px`, top: `${place.dot.y}px` }"
        role="status"
      >
        <dl>
          <div v-for="r in rows" :key="r.name">
            <dt>{{ r.name }}</dt>
            <dd>{{ r.value }}</dd>
          </div>
        </dl>
        <button type="button" aria-label="Close the point readout" @click="session.clearPickedPoint()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
    </template>
  </div>
</template>

<style lang="scss" scoped>
// The view keeps its gestures under the label; only the close button takes the pointer
.point-readout {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

.dot {
  position: absolute;
  top: -5px;
  left: -5px;
  width: 10px;
  height: 10px;
  border: 2px solid #fff;
  border-radius: 50%;
  background: #2f6fed;
  box-shadow: 0 0 3px rgb(0 0 0 / 60%);
}

.label {
  position: absolute;
  display: flex;
  align-items: flex-start;
  gap: 2px;
  padding: 6px 4px 6px 12px;
  border-radius: 8px;
  background: var(--md-sys-color-surface-container);
  box-shadow: 0 2px 6px 2px rgb(0 0 0 / 15%);
  color: var(--md-sys-color-on-surface);
  font-size: 13px;
  line-height: 20px;
  white-space: nowrap;
  transform: translate(-50%, calc(-100% - 12px));

  &.below {
    transform: translate(-50%, 12px);
  }
}

dl {
  margin: 0;

  div {
    display: flex;
    justify-content: space-between;
    gap: 12px;
  }
}

dt {
  color: var(--md-sys-color-on-surface-variant);
}

dd {
  margin: 0;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

button {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  margin-top: -2px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;
  pointer-events: auto;

  &:hover {
    background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }

  svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentcolor;
    stroke-width: 2;
    stroke-linecap: round;
  }
}
</style>
