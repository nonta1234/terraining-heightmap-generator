<script setup lang="ts">
// M3 basic dialog for confirmDialog(): headline, supporting text, Cancel and the action as text buttons on the right
// (user decision 2026-12-09). The native <dialog> gives the modal layer, the focus trap and Esc
// Tablets and desktops pass the viewport (AppShell): the dialog is centered on it across, and at the golden ratio down
// (space above : below = 1 : 1.618), not on the whole window (user decision 2026-12-12). Phones pass nothing: the
// middle of the screen
const props = defineProps<{ area?: HTMLElement }>()

const { request, answer } = useConfirmDialog()
const dialog = ref<HTMLDialogElement>()
const cancelButton = ref<HTMLButtonElement>()

/** Share of the free height above the dialog: 1 / (1 + φ) */
const ABOVE = 1 / (1 + (1 + Math.sqrt(5)) / 2)

/**
 * Across, the inset follows the area's box so that margin auto centers the dialog there; down, the top is set from the
 * dialog's height (measured, so call it once the dialog is open and filled). Without an area: the CSS centering
 */
const place = () => {
  const d = dialog.value
  if (!d) return
  const r = props.area?.getBoundingClientRect()
  if (!r || r.width <= 0 || r.height <= 0) {
    d.style.inset = ''
    d.style.marginBlock = ''
    return
  }
  const top = r.top + Math.max(0, r.height - d.offsetHeight) * ABOVE
  d.style.inset = `${top}px ${window.innerWidth - r.right}px auto ${r.left}px`
  d.style.marginBlock = '0'
}
// While open: the area moves with window resizes, the split handle and the header wrapping; the dialog's own height
// changes when a new request replaces the text
let observer: ResizeObserver | undefined
const follow = (on: boolean) => {
  observer?.disconnect()
  observer = undefined
  window.removeEventListener('resize', place)
  if (!on) return
  window.addEventListener('resize', place)
  observer = new ResizeObserver(place)
  if (dialog.value) observer.observe(dialog.value)
  if (props.area) observer.observe(props.area)
}
watch(() => props.area, () => {
  if (!dialog.value?.open) return
  place()
  follow(true)
})
onBeforeUnmount(() => follow(false))

watch(request, async (r) => {
  const d = dialog.value
  if (!d) return
  if (r && !d.open) {
    d.showModal()
    // The text is rendered on the next tick: the height to place by is known then (still before the first paint)
    await nextTick()
    place()
    follow(true)
    // Cancel first: Enter right after the click that opened the dialog does not discard anything
    cancelButton.value?.focus()
  } else if (!r && d.open) {
    follow(false)
    d.close()
  }
})

/** Esc, or a click on the backdrop (outside the dialog box) */
const onCancel = (e: Event) => {
  e.preventDefault()
  answer(false)
}
const onBackdrop = (e: MouseEvent) => {
  if (e.target === dialog.value) answer(false)
}
</script>

<template>
  <dialog
    ref="dialog"
    class="confirm-dialog"
    aria-labelledby="confirm-title"
    aria-describedby="confirm-message"
    @cancel="onCancel"
    @click="onBackdrop"
  >
    <div v-if="request" class="box">
      <h2 id="confirm-title" class="headline">{{ request.title }}</h2>
      <p id="confirm-message" class="message">{{ request.message }}</p>
      <div class="actions">
        <button ref="cancelButton" type="button" class="text-button" @click="answer(false)">Cancel</button>
        <button type="button" class="text-button" @click="answer(true)">{{ request.confirmLabel }}</button>
      </div>
    </div>
  </dialog>
</template>

<style lang="scss" scoped>
// M3 basic dialog: surface-container-high, 28px corners, 24px padding, headline 24px, body on-surface-variant
.confirm-dialog {
  max-width: min(35rem, calc(100vw - 3rem));
  min-width: min(17.5rem, calc(100vw - 3rem));
  // Centered in its inset box (the window; across the viewport on tablets and desktops: place()): the browser's modal
  // dialog centers with margin auto, which the reset's margin 0 undoes
  margin: auto;
  padding: 0;
  border: none;
  border-radius: 1.75rem;
  background-color: var(--md-sys-color-surface-container-high);
  color: var(--md-sys-color-on-surface);
  font-family: 'Inter', sans-serif;
  font-size: 14px;

  &::backdrop {
    // M3 scrim: black at 32%
    background-color: rgb(0 0 0 / 32%);
  }
}

.box {
  padding: 1.5rem;
}

.headline {
  margin: 0 0 1rem;
  font-size: 1.5rem;
  font-weight: 400;
  line-height: 2rem;
}

.message {
  margin: 0;
  color: var(--md-sys-color-on-surface-variant);
  line-height: 1.25rem;
  white-space: pre-line;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: .5rem;
  margin-top: 1.5rem;
}

// M3 text button: primary label, 8% state layer on hover
.text-button {
  height: 2.5rem;
  padding: 0 .75rem;
  border: none;
  border-radius: 9999px;
  background: transparent;
  color: var(--md-sys-color-primary);
  font: inherit;
  font-weight: 500;
  cursor: pointer;

  &:hover {
    background-color: color-mix(in srgb, var(--md-sys-color-primary) 8%, transparent);
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: 0;
  }
}
</style>
