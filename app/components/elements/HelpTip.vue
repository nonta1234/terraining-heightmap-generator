<script setup lang="ts">
// "?" button next to a section title that opens its help (user decision 2026-12-07: the Settings descriptions are
// hints, not text always shown). M3 rich tooltip look, opened by click (also works on touch); closes on a second
// click, a click outside or Escape. Shown as a speech bubble to the left of the side panel, its tail at the height of
// the button (user decision 2026-12-07). Teleported out of the panel (it scrolls and would clip it) and placed in
// viewport coordinates, again on scroll and resize
defineProps<{
  /** What the help is about, for the button's accessible name ("Help: <label>") */
  label: string
}>()

const open = ref(false)
const id = useId()
const root = ref<HTMLElement>()
const button = ref<HTMLButtonElement>()

const card = ref<HTMLElement>()

/** Gap between the bubble and the panel: the bubble's right edge lines up with the map and preview controls (.75rem
 * from the panel, user decision 2026-12-07); the tail fills it */
const GAP_PX = 12
/** Tail below the bubble's top: clear of the rounded corner (user decision 2026-12-07) */
const TAIL_TOP_PX = 32
/** Space kept to the viewport edges */
const EDGE_PX = 8
const pos = ref({ left: 0, top: 0, tail: 0, beside: true })
const place = () => {
  const b = button.value
  const c = card.value
  if (!open.value || !b || !c) return
  const side = (b.closest('.shell-side') ?? b).getBoundingClientRect()
  const br = b.getBoundingClientRect()
  const centerY = br.top + br.height / 2
  const h = c.offsetHeight
  const w = c.offsetWidth
  // No room left of the panel (phones: the panel is full width): under the button, else above it, without the tail
  if (side.left - GAP_PX - w < EDGE_PX) {
    const below = br.bottom + 4
    pos.value = {
      left: Math.min(Math.max(br.left + br.width / 2 - w / 2, EDGE_PX), window.innerWidth - w - EDGE_PX),
      top: below + h <= window.innerHeight - EDGE_PX ? below : Math.max(EDGE_PX, br.top - 4 - h),
      tail: 0,
      beside: false,
    }
    return
  }
  // The tail TAIL_TOP_PX below the bubble's top, at the button's height; the bubble kept in the viewport
  const top = Math.min(Math.max(centerY - TAIL_TOP_PX, EDGE_PX), window.innerHeight - h - EDGE_PX)
  pos.value = {
    left: side.left - GAP_PX - w,
    top,
    tail: Math.min(Math.max(centerY - top, 20), h - 20),
    beside: true,
  }
}
watch(open, async (v) => {
  if (!v) return
  await nextTick()
  place()
})
const onReflow = () => place()

const onDocumentPointer = (e: PointerEvent) => {
  const t = e.target as Node
  if (open.value && !root.value?.contains(t) && !card.value?.contains(t)) open.value = false
}
const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && open.value) {
    e.stopPropagation()
    open.value = false
    button.value?.focus()
  }
}
/** The focus moved on (Tab) to a control outside the help: close it, as a click outside does. A click elsewhere is left
 * to onDocumentPointer (in Safari a click on a button moves the focus into nowhere) */
const onFocusout = (e: FocusEvent) => {
  const to = e.relatedTarget as Node | null
  if (open.value && to && !root.value?.contains(to) && !card.value?.contains(to)) open.value = false
}
onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointer)
  // Capture: the side panel's own scroll too
  window.addEventListener('scroll', onReflow, true)
  window.addEventListener('resize', onReflow)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointer)
  window.removeEventListener('scroll', onReflow, true)
  window.removeEventListener('resize', onReflow)
})
</script>

<template>
  <span ref="root" class="help-tip" @keydown="onKeydown" @focusout="onFocusout">
    <button
      ref="button"
      type="button"
      class="help-button"
      :class="{ open }"
      :aria-label="`Help: ${label}`"
      :aria-expanded="open"
      :aria-controls="id"
      @click="open = !open"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.6v.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /><circle cx="12" cy="17" r="1.2" fill="currentColor" /></svg>
    </button>
    <!-- In the app root: keeps the app's font, out of the panel's scroll -->
    <Teleport to=".shell">
      <span
        v-show="open"
        :id="id"
        ref="card"
        class="help-card"
        :class="{ beside: pos.beside }"
        role="note"
        :style="{ left: `${pos.left}px`, top: `${pos.top}px`, '--tail': `${pos.tail}px` }"
      >
        <slot />
      </span>
    </Teleport>
  </span>
</template>

<style lang="scss" scoped>
.help-tip {
  display: inline-flex;
  vertical-align: middle;
}

.help-button {
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  margin-left: .125rem;
  padding: 0;
  border: none;
  border-radius: 9999px;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;

  svg {
    width: 1.125rem;
    height: 1.125rem;
  }

  &:hover {
    background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
  }

  &.open {
    color: var(--md-sys-color-primary);
  }
}

// M3 rich tooltip shape: 12px corners, level-2 shadow; body text, not the title's weight. Background: on-surface 12% over
// surface-container-high (the M3 pressed / focused state layer), lighter than the panel and the M3 surface roles, which
// are too close to it (user decision 2026-12-07). A bubble left of the side panel, its tail pointing at the button
.help-card {
  position: fixed;
  z-index: 100;
  display: block;
  width: 20rem;
  max-width: calc(100vw - 16px);
  padding: .75rem 1rem;
  border-radius: .75rem;
  background: color-mix(in srgb, var(--md-sys-color-on-surface) 12%, var(--md-sys-color-surface-container-high));
  color: var(--md-sys-color-on-surface);
  font-size: .875rem;
  font-weight: 400;
  line-height: 1.5;
  box-shadow: 0 1px 2px rgb(0 0 0 / 30%), 0 2px 6px 2px rgb(0 0 0 / 15%);

  // Tail (beside the panel only): a 20px square turned 45°, its center 2px inside the right edge: 12px out, the tip on the panel's edge
  &.beside::after {
    content: "";
    position: absolute;
    top: var(--tail);
    right: -8px;
    width: 20px;
    height: 20px;
    background: inherit;
    transform: translateY(-50%) rotate(45deg);
    border-radius: 2px;
  }
}
</style>
