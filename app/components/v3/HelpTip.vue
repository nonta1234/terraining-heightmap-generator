<script setup lang="ts">
// "?" button next to a section title that opens its help (user decision 2026-12-07: the Settings descriptions are
// hints, not text always shown). M3 rich tooltip look, opened by click (also works on touch); closes on a second
// click, a click outside or Escape. The card spans the section head (its positioned ancestor), under the title
defineProps<{
  /** What the help is about, for the button's accessible name ("Help: <label>") */
  label: string
}>()

const open = ref(false)
const id = useId()
const root = ref<HTMLElement>()
const button = ref<HTMLButtonElement>()

const onDocumentPointer = (e: PointerEvent) => {
  if (open.value && !root.value?.contains(e.target as Node)) open.value = false
}
const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && open.value) {
    e.stopPropagation()
    open.value = false
    button.value?.focus()
  }
}
onMounted(() => document.addEventListener('pointerdown', onDocumentPointer))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocumentPointer))
</script>

<template>
  <span ref="root" class="help-tip" @keydown="onKeydown">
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
    <span v-show="open" :id="id" class="help-card" role="note">
      <slot />
    </span>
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

// M3 rich tooltip: surface-container-high, 12px corners, level-2 shadow; body text, not the title's weight
.help-card {
  position: absolute;
  top: calc(100% + .25rem);
  right: 0;
  left: 0;
  z-index: 10;
  display: block;
  padding: .75rem 1rem;
  border-radius: .75rem;
  background: var(--md-sys-color-surface-container-high);
  color: var(--md-sys-color-on-surface-variant);
  font-size: .875rem;
  font-weight: 400;
  line-height: 1.5;
  box-shadow: 0 1px 2px rgb(0 0 0 / 30%), 0 2px 6px 2px rgb(0 0 0 / 15%);
}
</style>
