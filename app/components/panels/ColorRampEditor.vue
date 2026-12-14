<script setup lang="ts">
// Color stops of the land colors (Settings > Display, ADR 0008): positions in % of the color range (user decision
// 2026-12-07). A gradient bar with handles below it (drag or arrow keys to move, double-click the bar to add, Delete to
// remove), the selected stop edited in the rows under it, as the profile and depth point editors (user decision
// 2026-12-07: A)
import { MAX_STOPS, MIN_STOPS } from '~/composables/useAppSettings'
import type { ColorStop } from '~/types/preview'

const stops = defineModel<ColorStop[]>({ required: true })

const byPosition = (list: ColorStop[]) => [...list].sort((a, b) => a.at - b.at)
const sorted = computed(() => byPosition(stops.value))

// The handles follow the stops' order in the DOM, which is the Tab order: the stops are kept in position order, put
// back in order when a move ends (release, blur, a typed position), not during it, so a moving handle keeps the focus.
// A key per stop object lets Vue move the handles instead of relabeling them
const keys = new WeakMap<ColorStop, number>()
let nextKey = 0
const keyOf = (stop: ColorStop) => {
  let k = keys.get(stop)
  if (k === undefined) {
    k = nextKey++
    keys.set(stop, k)
  }
  return k
}
const handlesRef = ref<HTMLElement>()
const sortStops = async () => {
  const list = stops.value
  if (list.every((s, i) => i === 0 || list[i - 1]!.at <= s.at)) return
  // A handle that has the focus gets it back once moved (moving an element can drop its focus)
  const focused = document.activeElement as HTMLElement | null
  const focusedKey = focused && handlesRef.value?.contains(focused) ? focused.dataset.key : undefined
  stops.value = byPosition(list)
  if (focusedKey === undefined) return
  await nextTick()
  handlesRef.value?.querySelector<HTMLElement>(`[data-key="${focusedKey}"]`)?.focus()
}
const gradient = computed(() => `linear-gradient(to right, ${sorted.value.map(s => `${s.color} ${s.at}%`).join(', ')})`)

const selected = ref<ColorStop | undefined>(stops.value[0])
watch(stops, (v) => {
  if (!selected.value || !v.includes(selected.value)) selected.value = v[0]
})

const hexToRgb = (hex: string): [number, number, number] => {
  const v = Number.parseInt(hex.slice(1), 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}
const toHex = (rgb: number[]) => `#${rgb.map(c => Math.round(c).toString(16).padStart(2, '0')).join('')}`
/** Color of the ramp at a position, for a new stop (there are always MIN_STOPS or more) */
const colorAt = (at: number) => {
  const s = sorted.value
  if (at <= s[0]!.at) return s[0]!.color
  for (let i = 0; i < s.length - 1; i++) {
    const a = s[i]!
    const b = s[i + 1]!
    if (at <= b.at) {
      const f = b.at > a.at ? (at - a.at) / (b.at - a.at) : 0
      const ca = hexToRgb(a.color)
      const cb = hexToRgb(b.color)
      return toHex(ca.map((c, k) => c + (cb[k]! - c) * f))
    }
  }
  return s[s.length - 1]!.color
}

const canAdd = computed(() => stops.value.length < MAX_STOPS)
const canRemove = computed(() => stops.value.length > MIN_STOPS)
const addAt = (at: number) => {
  if (!canAdd.value) return
  const stop = { at: Math.min(Math.max(Math.round(at), 0), 100), color: colorAt(at) }
  stops.value = byPosition([...stops.value, stop])
  selected.value = stop
}
const remove = (stop: ColorStop) => {
  if (!canRemove.value) return
  stops.value = stops.value.filter(s => s !== stop)
}
const setAt = (stop: ColorStop, at: number) => {
  stop.at = Math.min(Math.max(Math.round(at), 0), 100)
}
const setColor = (stop: ColorStop, e: Event) => {
  const input = e.target as HTMLInputElement
  const v = input.value.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(v)) stop.color = v
  // Text that is not a color goes back to the stop's color (the binding does not redraw an unchanged value)
  input.value = stop.color
}

// Dragging a handle along the bar
const barRef = ref<HTMLElement>()
const atOf = (clientX: number) => {
  const r = barRef.value!.getBoundingClientRect()
  return (clientX - r.left) / r.width * 100
}
let dragging: ColorStop | undefined
const onHandleDown = (e: PointerEvent, stop: ColorStop) => {
  selected.value = stop
  dragging = stop
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
}
const onHandleMove = (e: PointerEvent) => {
  if (dragging) setAt(dragging, atOf(e.clientX))
}
const onHandleUp = () => {
  dragging = undefined
  void sortStops()
}
const onHandleKey = (e: KeyboardEvent, stop: ColorStop) => {
  const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
  if (d) {
    e.preventDefault()
    setAt(stop, stop.at + d * (e.shiftKey ? 10 : 1))
  }
  else if (e.key === 'Delete' || e.key === 'Backspace') remove(stop)
}

const TRASH = 'M5 7h14M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3'
const uid = useId()
</script>

<template>
  <div class="ramp-editor">
    <!-- The gradient and its handles -->
    <div class="bar-wrap">
      <div ref="barRef" class="bar" :style="{ background: gradient }" title="Double-click to add a stop" @dblclick="addAt(atOf($event.clientX))"></div>
      <div ref="handlesRef" class="handles">
        <button
          v-for="s in stops"
          :key="keyOf(s)"
          :data-key="keyOf(s)"
          type="button"
          class="handle"
          :class="{ selected: s === selected }"
          :style="{ left: `${s.at}%`, '--c': s.color }"
          :aria-label="`Stop at ${s.at}%`"
          :aria-pressed="s === selected"
          @pointerdown="onHandleDown($event, s)"
          @pointermove="onHandleMove"
          @pointerup="onHandleUp"
          @pointercancel="onHandleUp"
          @keydown="onHandleKey($event, s)"
          @blur="sortStops"
        ></button>
      </div>
    </div>

    <!-- The selected stop -->
    <div v-if="selected" class="rows">
      <div class="row">
        <label class="label" :for="`${uid}-at`">Position</label>
        <div class="control with-action">
          <NumberInput :model-value="selected.at" :input-id="`${uid}-at`" class="field" :min="0" :max="100" unit="%" @update:model-value="setAt(selected!, $event); sortStops()" />
          <button type="button" class="icon-button" :disabled="!canRemove" title="Delete the stop" aria-label="Delete the stop" @click="remove(selected!)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="TRASH" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
        </div>
      </div>
      <div class="row">
        <label class="label" :for="`${uid}-hex`">Color</label>
        <div class="control field color-field">
          <input class="swatch" type="color" :value="selected.color" aria-label="Pick the color" @input="setColor(selected!, $event)">
          <input :id="`${uid}-hex`" class="input hex" :value="selected.color" spellcheck="false" maxlength="7" @change="setColor(selected!, $event)">
        </div>
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
@use "@/assets/scss/panel" as panel;

@include panel.controls;

.ramp-editor {
  display: flex;
  flex-direction: column;
  gap: .75rem;
}

.rows {
  grid-template-columns: 6.5rem minmax(0, 1fr);
}

.bar-wrap {
  position: relative;
  // The bar is 8px in from both sides (user decision 2026-12-09); the handles follow it
  padding: 0 .5rem 1.25rem;
}

.bar {
  height: 1.75rem;
  border-radius: .5rem;
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 8%);
}

.bar {
  cursor: copy;
}

// Handles under the bar, centered on their position
.handles {
  position: absolute;
  inset: auto .5rem 0;
  height: 1.25rem;
}

.handle {
  position: absolute;
  top: .25rem;
  width: 1rem;
  height: 1rem;
  margin-left: -.5rem;
  padding: 0;
  border: 2px solid var(--md-sys-color-on-surface);
  border-radius: 50%;
  background: var(--c);
  cursor: ew-resize;
  touch-action: none;

  // A notch pointing up to the bar
  &::before {
    content: "";
    position: absolute;
    top: -.4rem;
    left: 50%;
    width: 2px;
    height: .3rem;
    margin-left: -1px;
    background: var(--md-sys-color-on-surface-variant);
  }

  &.selected {
    border-color: var(--md-sys-color-primary);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--md-sys-color-primary) 35%, transparent);

    &::before {
      background: var(--md-sys-color-primary);
    }
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: 2px;
  }
}

.color-field {
  gap: .5rem;
  padding-left: .375rem;
}

// Native color picker shown as a round swatch
.swatch {
  flex: none;
  width: 1.5rem;
  height: 1.5rem;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: none;
  cursor: pointer;

  &::-webkit-color-swatch-wrapper {
    padding: 0;
  }

  &::-webkit-color-swatch {
    border: 1px solid rgb(255 255 255 / 20%);
    border-radius: 50%;
  }

  &::-moz-color-swatch {
    border: 1px solid rgb(255 255 255 / 20%);
    border-radius: 50%;
  }
}

.hex {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--md-sys-color-on-surface);
  font: inherit;
  text-transform: lowercase;
}
</style>
