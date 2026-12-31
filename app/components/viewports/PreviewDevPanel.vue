<script setup lang="ts">
// Buttons in the bottom left of the preview that give its state as JSON (composables/preview/devState.ts), for checking
// only: shown with ?preview_dev=true in the URL. With it the page also has window.terrainingPreviewDev, by which a
// script reads the state and opens one again
import { previewState, restorePreviewState } from '~/composables/preview/devState'
import { baseFileName } from '~/composables/useDownloadSession'
import { saveFile } from '~/utils/saveFile'

const NOTE_MS = 1500

const session = usePreviewSession()
const shown = ref(false)
const note = ref<{ button: 'copy' | 'save', text: string }>()
let noteTimer: ReturnType<typeof setTimeout> | undefined

const read = () => previewState(session.changes.value)

const show = (button: 'copy' | 'save', text: string) => {
  note.value = { button, text }
  clearTimeout(noteTimer)
  noteTimer = setTimeout(() => (note.value = undefined), NOTE_MS)
}
/** What a button says after its work */
const run = async (button: 'copy' | 'save', work: (json: string, name: string) => Promise<boolean>, done: string) => {
  try {
    const state = read()
    if (!state) return
    if (await work(JSON.stringify(state, null, 2), `${baseFileName(state.shown)}_${state.view.mode}.preview.json`)) show(button, done)
  } catch (error) {
    console.warn('Preview state:', error)
    show(button, 'Failed')
  }
}
const copy = () => run('copy', async (json) => {
  await navigator.clipboard.writeText(json)
  return true
}, 'Copied')
const save = () => run('save', (json, name) =>
  saveFile(name, new Blob([json], { type: 'application/json' }), { description: 'Preview state', accept: { 'application/json': ['.json'] } }), 'Saved')

onMounted(() => {
  shown.value = new URLSearchParams(window.location.search).get('preview_dev') === 'true'
  if (shown.value) Object.assign(window, { terrainingPreviewDev: { read, restore: restorePreviewState } })
})
onBeforeUnmount(() => {
  clearTimeout(noteTimer)
  if (shown.value) Reflect.deleteProperty(window, 'terrainingPreviewDev')
})
</script>

<template>
  <div v-if="shown && session.hasView.value" class="preview-dev">
    <button type="button" title="Copy the settings, the camera and what it looks at as JSON" @click="copy">{{ note?.button === 'copy' ? note.text : 'Copy state' }}</button>
    <button type="button" title="Save the settings, the camera and what it looks at as a JSON file" @click="save">{{ note?.button === 'save' ? note.text : 'Save state' }}</button>
  </div>
</template>

<style scoped lang="scss">
.preview-dev {
  position: absolute;
  bottom: .75rem;
  left: .75rem;
  z-index: 10;
  display: flex;
  gap: .375rem;
  padding: .375rem;
  border-radius: 6px;
  background: rgb(0 0 0 / 65%);
  color: #fff;
  font: 12px/1.4 ui-monospace, monospace;
}

button {
  min-width: 6rem;
  padding: .25rem .5rem;
  border: 1px solid rgb(255 255 255 / 40%);
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;

  &:hover {
    background: rgb(255 255 255 / 15%);
  }

  &:focus-visible {
    outline: 2px solid #fff;
    outline-offset: 1px;
  }
}
</style>
