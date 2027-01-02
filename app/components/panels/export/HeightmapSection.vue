<script setup lang="ts">
// Download tab: the heightmap (ADR 0013, structure.md §2.5): the format, Download / Cancel, the progress per chunk and
// the files to save
import { heightFitWarnings } from '~/composables/useDownloadSession'
import { countDone, DOWNLOAD_ICONS, durationParts, formatFileSize, PROGRESS_STATE_LABEL } from '~/utils/downloadFormat'

/** Why a download cannot start while a Preview runs (ExportPanel) */
defineProps<{ previewBlock: string }>()

const session = usePreviewSession()
const dl = useDownloadSession()
const st = usePipelineStages()
const hc = useHeightConversion()

const PHASE_LABEL: Record<string, string> = { water: 'Water surface', preparing: 'Preparing', chunks: 'Processing chunks', assembling: 'Assembling', encoding: 'Encoding', done: 'Finishing' }
const doneCount = computed(() => countDone(dl.progress.value?.chunks ?? []))
/** Heights of the result that do not fit the 16-bit range, from the DL's exact range */
const resultWarnings = computed(() => heightFitWarnings(hc, dl.result.value))

const onStart = async () => {
  if (await confirmReplaceFiles(dl.unsaved.value.map(f => f.name))) void dl.start()
}
const saveError = ref('')
const onSave = async (f: Parameters<typeof dl.save>[0]) => {
  saveError.value = ''
  try {
    await dl.save(f)
  } catch (e) {
    saveError.value = `Save failed: ${(e as Error).message}`
  }
}
/** A saved file goes without asking */
const onDiscard = async (f: Parameters<typeof dl.discard>[0]) => {
  if (!f.saved && !await confirmDiscardFile(f.name)) return
  await dl.discard(f)
}
</script>

<template>
  <div class="section">
    <div class="section-head">
      <h2 class="section-title"><SectionIcon name="landscape" />Heightmap<HelpTip label="Heightmap">The heightmap of the last Preview, with every Modify stage that is on. CS2 makes two files: the playable map and the world map around it. The download is made in chunks, fetched and processed in the background; the preview stays usable meanwhile, but changes made now do not affect the running download. Keep the tab open until it ends. Each file is then saved with Save, under a name from the center and the rotation (you can change it). The files stay until the next download.</HelpTip></h2>
    </div>
    <div class="rows">
      <div class="row">
        <span id="format-label" class="label">Format</span>
        <div class="control segmented" role="group" aria-labelledby="format-label">
          <button type="button" :aria-pressed="dl.format.value === 'raw'" :class="{ selected: dl.format.value === 'raw' }" :disabled="dl.running.value" @click="dl.format.value = 'raw'">RAW</button>
          <button type="button" :aria-pressed="dl.format.value === 'png'" :class="{ selected: dl.format.value === 'png' }" :disabled="dl.running.value" @click="dl.format.value = 'png'">PNG</button>
        </div>
      </div>
    </div>
    <!-- The erosion is on but its preview is out of date: the download still applies it, so the file differs from what
         is shown until Update is pressed -->
    <p v-if="session.snapshot.value && st.erosionStale.value" class="hint notice-card" role="status">The preview does not show the erosion yet (Update on the Modify tab); the download applies it.</p>
    <!-- Disabled while a Preview runs or after one that was cancelled / failed: say why -->
    <p v-if="previewBlock && !dl.running.value" id="download-block" class="hint notice-card" role="status">{{ previewBlock }}</p>
    <button
      type="button"
      class="main-button"
      :aria-describedby="previewBlock && !dl.running.value ? 'download-block' : undefined"
      :disabled="!dl.running.value && !dl.canStart.value"
      @click="dl.running.value ? dl.cancel() : onStart()"
    >
      {{ dl.running.value ? 'Cancel' : 'Download' }}
    </button>

    <!-- Progress -->
    <div v-if="dl.running.value && dl.progress.value" class="progress" role="status">
      <p class="progress-text">
        {{ PHASE_LABEL[dl.progress.value.phase] }}<template v-if="dl.progress.value.output">: {{ dl.progress.value.output }}</template>
        <span v-if="dl.progress.value.chunks.length" class="count num">{{ doneCount }} / {{ dl.progress.value.chunks.length }}</span>
      </p>
      <div class="chunks" :style="{ gridTemplateColumns: `repeat(${dl.progress.value.cols}, 1fr)` }" aria-hidden="true">
        <span v-for="(c, i) in dl.progress.value.chunks" :key="i" class="chunk" :class="c" :title="PROGRESS_STATE_LABEL[c]"></span>
      </div>
      <p v-if="dl.progress.value.step" class="hint">{{ dl.progress.value.step }}</p>
    </div>
    <p v-else-if="dl.running.value" class="hint" role="status">Starting…</p>

    <!-- Result -->
    <div v-if="dl.result.value && !dl.running.value" class="result">
      <ul class="files">
        <li v-for="f in dl.result.value.files" :key="f.name" class="file">
          <span class="file-name">{{ f.name }}<span class="file-size">{{ formatFileSize(f.file.size) }}</span></span>
          <button type="button" class="tonal-button" @click="onSave(f)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="DOWNLOAD_ICONS.save" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            Save
          </button>
          <button type="button" class="icon-button" :title="`Discard ${f.name}`" :aria-label="`Discard ${f.name}`" @click="onDiscard(f)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="DOWNLOAD_ICONS.discard" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
        </li>
      </ul>
      <div class="rows">
        <div class="row">
          <span class="label">Heights</span>
          <span class="control readout num">{{ dl.result.value.min.toFixed(1) }} – {{ dl.result.value.max.toFixed(1) }}<span class="unit">m</span></span>
        </div>
        <div class="row">
          <span class="label">Time</span>
          <span class="control readout num"><template v-for="(t, i) in durationParts(dl.result.value.ms.total)" :key="t.unit"><template v-if="i"> </template>{{ t.value }}<span class="unit">{{ t.unit }}</span></template><template v-if="dl.result.value.retries">, {{ dl.result.value.retries }} retried</template></span>
        </div>
      </div>
      <div v-if="resultWarnings.length" class="warnings notice-card" role="status">
        <p v-for="w in resultWarnings" :key="w" class="warning">{{ w }}</p>
      </div>
      <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
    </div>
    <p v-if="dl.error.value" class="error" role="alert">{{ dl.error.value }}</p>
  </div>
</template>

<style lang="scss" scoped>
@use "@/assets/scss/panel" as panel;
@use "@/assets/scss/downloads" as downloads;

@include panel.controls;
@include panel.sections;
@include downloads.sections;
</style>
