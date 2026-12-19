<script setup lang="ts">
// Camera button at the top right of the preview: saves what is seen as a PNG (composables/preview/picture.ts). An error
// goes to the status bar
const session = usePreviewSession()
const saving = ref(false)

const save = async () => {
  if (saving.value) return
  saving.value = true
  try {
    await session.savePicture()
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <button type="button" class="save-picture" title="Save this view as a picture" aria-label="Save this view as a picture" :aria-disabled="saving" @click="save">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 6 10 4h4l1.5 2H19a2 2 0 0 1 2 2v9.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" /><circle cx="12" cy="12.5" r="3.5" fill="none" stroke="currentColor" stroke-width="2" /></svg>
  </button>
</template>

<style lang="scss" scoped>
// The surface of the view controls, as wide as they are
.save-picture {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: var(--md-sys-color-surface-container);
  box-shadow: 0 2px 6px 2px rgb(0 0 0 / 15%);
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;

  svg {
    width: 20px;
    height: 20px;
  }

  &:hover {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, var(--md-sys-color-surface-container));
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: -2px;
  }
}
</style>
