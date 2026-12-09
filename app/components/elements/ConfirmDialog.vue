<script setup lang="ts">
// M3 basic dialog for confirmDialog(): headline, supporting text, Cancel and the action as text buttons on the right
// (user decision 2026-12-09). The native <dialog> gives the modal layer, the focus trap and Esc
const { request, answer } = useConfirmDialog()
const dialog = ref<HTMLDialogElement>()
const cancelButton = ref<HTMLButtonElement>()

watch(request, async (r) => {
  const d = dialog.value
  if (!d) return
  if (r && !d.open) {
    d.showModal()
    // Cancel first: Enter right after the click that opened the dialog does not discard anything
    await nextTick()
    cancelButton.value?.focus()
  } else if (!r && d.open) {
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
    aria-labelledby="v3-confirm-title"
    aria-describedby="v3-confirm-message"
    @cancel="onCancel"
    @click="onBackdrop"
  >
    <div v-if="request" class="box">
      <h2 id="v3-confirm-title" class="headline">{{ request.title }}</h2>
      <p id="v3-confirm-message" class="message">{{ request.message }}</p>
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
