<script setup lang="ts">
// Settings tab panel (the viewport keeps the view of the tab it was opened from; structure.md §2.6). Same sections as
// the Modify panel. API keys are app settings (never exported, ADR 0022); the preview
// resolution and the Upsampling parameters are app settings (useAppSettings). Both apply on the next Preview.
// Project: export / import / reset of the area and the pipeline settings (useProject, ADR 0014).
// Ground textures: the user's images, kept in IndexedDB (GroundTextures.vue, ADR 0025)
// Land colors and Water: display only (app settings, ADR 0008). OSM data: the Overpass endpoint (app setting, ADR 0016)
// PNG option: the PNG compression of the heightmap (app setting)
// Cache for Mapterhorn: the size of the terrain tile cache of the downloads (app setting)
import { limitArchiveCache } from '~/core/clients/fetchClient'
import { GBS_LIMITS } from '~/core/grid/gbs'
import { isOverpassUrl } from '~/core/osm/overpass'
import type { KeyCheck, KeyService } from '~/types/sources'

const apiKeys = useApiKeys()
const app = useAppSettings()
const session = usePreviewSession()
/** These two are used when the terrain is fetched: a change waits for the next Preview */
const resolutionPending = computed(() => session.changes.value.includes('preview resolution'))
const upsamplingPending = computed(() => session.changes.value.includes('upsampling'))

// API keys: hidden by default, shown with the eye button. Saved as they are typed (app settings)
const showMaptiler = ref(false)
const showMapbox = ref(false)

// Key check (user decision 2026-12-10): when a key is pasted, or its field is left / Enter is pressed. Nothing at
// start; a key already checked in this page is not asked again (checkKey keeps the answers)
const keyCheck = useKeyCheck()
const keyField: Record<KeyService, () => string> = {
  maptiler: () => apiKeys.maptiler,
  mapbox: () => apiKeys.mapbox,
}
const KEY_NAME: Record<KeyService, string> = { maptiler: 'MapTiler key', mapbox: 'Mapbox token' }
const SERVICE_NAME: Record<KeyService, string> = { maptiler: 'MapTiler', mapbox: 'Mapbox' }
/** The shown answer, for the key it was asked for (an edited key hides it) */
const keyState = reactive<Record<KeyService, { key: string, state: KeyCheck | 'checking' } | undefined>>({ maptiler: undefined, mapbox: undefined })
const runKeyCheck = async (service: KeyService) => {
  const key = keyField[service]().trim()
  if (!key) {
    keyState[service] = undefined
    return
  }
  if (keyState[service]?.key === key && keyState[service]!.state !== 'unknown') return
  keyState[service] = { key, state: 'checking' }
  const state = await keyCheck.check(service, key)
  // Still the key in the field
  if (keyField[service]().trim() === key) keyState[service] = { key, state }
}
const onKeyChange = (service: KeyService) => {
  void runKeyCheck(service)
}
/** The pasted text is in the field once the paste's input event has run */
const onKeyPaste = (service: KeyService) => {
  setTimeout(() => void runKeyCheck(service), 0)
}
/** Typing hides an answer that belongs to another key */
const onKeyInput = (service: KeyService) => {
  if (keyState[service] && keyState[service]!.key !== keyField[service]().trim()) keyState[service] = undefined
}
const keyMessage = (service: KeyService) => {
  const k = keyState[service]
  if (!k) return undefined
  const name = KEY_NAME[service]
  if (k.state === 'checking') return { text: `Checking the ${name}…`, error: false }
  if (k.state === 'valid') return { text: `${name}: valid.`, error: false }
  if (k.state === 'restricted') return { text: 'Mapbox accepts this token, but not for the terrain from this site. Check its URL restrictions.', error: true }
  if (k.state === 'refused') return { text: `${SERVICE_NAME[service]} refused this ${service === 'mapbox' ? 'token' : 'key'}. Check that it is copied in full and allowed for this site.`, error: true }
  return { text: `Couldn't check the ${name}. Check the connection; it is saved anyway.`, error: false }
}

const resolutionOptions = computed(() => app.previewResolutions.value.map(r => ({ value: r, label: `${r}` })))
// 4096 asks first (user decision 2026-12-09): about 4 times the tile requests, and the tile servers may refuse some for a while
const LARGE_PREVIEW_MESSAGE = 'It fetches about 4 times as many tiles as 2048 px on every Preview, and needs a lot of GPU memory. '
  + 'Too many requests at once can make the tile servers refuse some for a while.'
const resolutionModel = computed({
  get: () => app.previewResolution.value,
  set: (v: number) => {
    if (v === 4096 && app.previewResolution.value !== 4096) {
      // The menu keeps showing the current value until the answer
      void confirmDialog({ title: 'Preview at 4096 px?', message: LARGE_PREVIEW_MESSAGE, confirmLabel: 'Use 4096 px' })
        .then((ok) => {
          if (ok) app.previewResolution.value = 4096
        })
      return
    }
    app.previewResolution.value = v as typeof app.previewResolution.value
  },
})
const compressionOptions = [
  { value: 'fast', label: 'Fast' },
  { value: 'best', label: 'Best' },
]
const cacheOptions = MAPTERHORN_CACHE_SIZES.map(v => ({ value: v, label: v ? `${v} MB` : 'Off' }))
watch(app.mapterhornCacheMb, mb => void limitArchiveCache(mb * 1024 ** 2))

const waterColorOptions = [
  { value: 'auto', label: 'Auto' },
  { value: 'fixed', label: 'Fixed' },
]
const setWaterColor = (e: Event) => {
  const input = e.target as HTMLInputElement
  const v = input.value.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(v)) app.display.waterColor = v
  // Text that is not a color goes back to the color in use (the binding does not redraw an unchanged value)
  input.value = app.display.waterColor
}

// OSM data: saved when the field is left, if empty or an http(s) URL
const overpassDraft = ref(app.osm.overpassUrl)
const overpassError = ref('')
const saveOverpass = () => {
  const v = overpassDraft.value.trim()
  overpassDraft.value = v
  if (v && !isOverpassUrl(v)) {
    overpassError.value = 'Not a URL. Enter the interpreter URL, like https://example.com/api/interpreter, or leave it empty.'
    return
  }
  overpassError.value = ''
  app.osm.overpassUrl = v
}

// Project
const project = useProject()
const fileInput = ref<HTMLInputElement>()
const onFile = async (e: Event) => {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) await project.importProject(file)
}

const RESET_ICON = 'M19 12a7 7 0 1 1-2.05-4.95M19 5v4h-4'
const DOWNLOAD_ICON = 'M12 4v11M7 10l5 5 5-5M5 20h14'
const UPLOAD_ICON = 'M12 15V4M7 9l5-5 5 5M5 20h14'
const EYE = 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z'
</script>

<template>
  <div class="settings-panel">
    <!-- API keys -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="key" />API keys<HelpTip label="API keys">Both are optional: without them the terrain, the water and the seafloor come from Mapterhorn, OpenFreeMap and Mapzen. A MapTiler key adds MapTiler as a source on the Map tab and MapTiler map images, and the place search then uses MapTiler; a Mapbox token adds Mapbox as the terrain source and Mapbox map images. The keys stay in this browser and are never written to exported files.</HelpTip></h2>
      </div>
      <div class="rows">
        <div class="row">
          <label class="label" for="key-maptiler">MapTiler</label>
          <div class="control field key">
            <input
              id="key-maptiler"
              v-model.trim="apiKeys.maptiler"
              :aria-describedby="keyMessage('maptiler') ? 'key-maptiler-check' : undefined"
              class="input"
              :type="showMaptiler ? 'text' : 'password'"
              autocomplete="off"
              spellcheck="false"
              placeholder="Optional"
              @change="onKeyChange('maptiler')"
              @paste="onKeyPaste('maptiler')"
              @input="onKeyInput('maptiler')"
            >
            <button type="button" class="eye" :aria-pressed="showMaptiler" :aria-label="showMaptiler ? 'Hide the MapTiler key' : 'Show the MapTiler key'" @click="showMaptiler = !showMaptiler">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="EYE" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" /><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2" /><path v-if="!showMaptiler" d="M4 4l16 16" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
            </button>
          </div>
        </div>
        <div class="row">
          <label class="label" for="key-mapbox">Mapbox</label>
          <div class="control field key">
            <input
              id="key-mapbox"
              v-model.trim="apiKeys.mapbox"
              :aria-describedby="keyMessage('mapbox') ? 'key-mapbox-check' : undefined"
              class="input"
              :type="showMapbox ? 'text' : 'password'"
              autocomplete="off"
              spellcheck="false"
              placeholder="Optional"
              @change="onKeyChange('mapbox')"
              @paste="onKeyPaste('mapbox')"
              @input="onKeyInput('mapbox')"
            >
            <button type="button" class="eye" :aria-pressed="showMapbox" :aria-label="showMapbox ? 'Hide the Mapbox token' : 'Show the Mapbox token'" @click="showMapbox = !showMapbox">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="EYE" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" /><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2" /><path v-if="!showMapbox" d="M4 4l16 16" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
            </button>
          </div>
        </div>
      </div>
      <template v-for="svc in (['maptiler', 'mapbox'] as const)" :key="svc">
        <p
          v-if="keyMessage(svc)"
          :id="`key-${svc}-check`"
          :class="keyMessage(svc)!.error ? 'field-error' : 'hint'"
          :role="keyMessage(svc)!.error ? 'alert' : 'status'"
        >
          {{ keyMessage(svc)!.text }}
        </p>
      </template>
    </div>

    <!-- Preview -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="preview" />Preview<HelpTip label="Preview resolution">Up to the output resolution. Lower it on slow devices (default: 2048 px on desktop, 1024 px on phones and tablets). 4096 px is offered on desktop GPUs that take it: it is heavier and makes about 4 times as many tile requests. Applies on the next Preview.</HelpTip></h2>
      </div>
      <div class="rows">
        <label class="row" for="preview-resolution">
          <span class="label">Resolution</span>
          <SelectMenu id="preview-resolution" v-model="resolutionModel" class="control num" :options="resolutionOptions" unit="px" />
        </label>
      </div>
      <p v-if="resolutionPending" class="hint notice-card" role="status">Applies when you press Preview on the Map tab.</p>
    </div>

    <!-- Upsampling parameters (ADR 0029): preview and download. On / off and the factor are on the Map tab -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="highRes" />Upsampling<HelpTip label="Upsampling">How the detail of Upsampling is generated; turn it on on the Map tab. Enhance: how strong the generated relief is. Margin: how far a new height may go beyond those around it. Damping: how much weaker the relief gets with each step. The detail is plausible, not measured. Applies on the next Preview.</HelpTip></h2>
        <button type="button" class="icon-button" title="Reset enhance, margin and damping" aria-label="Reset upsampling" @click="app.resetGbs()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      </div>
      <div class="rows">
        <div class="row">
          <label class="label" for="gbs-enhance">Enhance</label>
          <NumberInput v-model="app.gbs.enhance" input-id="gbs-enhance" class="control field" :min="0" :max="GBS_LIMITS.enhance" unit="%" />
        </div>
        <div class="row">
          <label class="label" for="gbs-margin">Margin</label>
          <NumberInput v-model="app.gbs.margin" input-id="gbs-margin" class="control field" :min="0" :max="GBS_LIMITS.margin" unit="%" />
        </div>
        <div class="row">
          <label class="label" for="gbs-damping">Damping</label>
          <NumberInput v-model="app.gbs.damping" input-id="gbs-damping" class="control field" :min="0" :max="GBS_LIMITS.damping" unit="%" />
        </div>
      </div>
      <p v-if="upsamplingPending" class="hint notice-card" role="status">Applies when you press Preview on the Map tab.</p>
    </div>

    <!-- Land colors (ADR 0008): the color mode of the view controls; grayscale stays fixed -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="palette" />Land colors<HelpTip label="Land colors">The colors of the color mode (the swatch button on the preview). Stops are placed in % from the lowest to the highest land height of the area (land below sea level included); the ground under the water below the lowest land is shown in a rock color that darkens down to the lowest height. Display only: nothing here changes the output.</HelpTip></h2>
        <button type="button" class="icon-button" title="Back to Hypsometric" aria-label="Reset land colors" @click="app.resetLandColors()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      </div>
      <ColorRampEditor v-model="app.display.landStops" />
    </div>

    <!-- Ground textures (ADR 0025): the user's images on the ground of the realistic colors -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="landscape" />Ground textures<HelpTip label="Ground textures">Your own images for the grass, the rock, the beaches (Sand) and the deserts and other bare land (Desert) of the realistic colors (the swatch button on the preview). The image shows near the camera and turns into its mean color farther away; the rock keeps a pattern made from its image. Seamless images that show nothing but the material work best: moss in a rock image, for example, tints all the rock. PNG, JPEG or WebP, up to 20 MB; the square in the middle is used, resized to 512 x 512 px. It covers 120 x 120 m of the ground and repeats, so images taken from above look more natural than close-ups. The images stay in this browser and are not uploaded. Display only: nothing here changes the output.</HelpTip></h2>
      </div>
      <GroundTextures />
    </div>

    <!-- Water (ADR 0008): the same color for ocean and fresh water -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="water" />Water<HelpTip label="Water">The color and opacity of the water on the preview, for the ocean and fresh water. Auto is a deep blue; with the realistic colors the shallows turn lighter, and the sea turquoise toward the tropics. Fixed is the color you pick, everywhere. The realistic colors have an opacity of their own, and their shallow water is more see-through than that. A lower opacity shows more of the ground under the water. Display only: nothing here changes the output.</HelpTip></h2>
        <button type="button" class="icon-button" title="Reset the water color and opacity" aria-label="Reset water" @click="app.resetWater()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      </div>
      <div class="rows">
        <div class="row">
          <label class="label" for="water-color-mode">Color</label>
          <SelectMenu id="water-color-mode" v-model="app.display.waterColorMode" class="control" :options="waterColorOptions" />
        </div>
        <div v-if="app.display.waterColorMode === 'fixed'" class="row">
          <label class="label" for="water-color">Fixed color</label>
          <div class="control field color-field">
            <input class="swatch" type="color" :value="app.display.waterColor" aria-label="Pick the water color" @input="setWaterColor">
            <input id="water-color" class="input hex" :value="app.display.waterColor" spellcheck="false" maxlength="7" @change="setWaterColor">
          </div>
        </div>
        <div class="row">
          <label class="label" for="water-opacity">Opacity</label>
          <NumberInput v-model="app.display.waterOpacity" input-id="water-opacity" class="control field" :min="0" :max="100" unit="%" />
        </div>
        <div class="row">
          <label class="label" for="water-opacity-realistic">Opacity (realistic)</label>
          <NumberInput v-model="app.display.waterOpacityRealistic" input-id="water-opacity-realistic" class="control field" :min="0" :max="100" unit="%" />
        </div>
      </div>
    </div>

    <!-- OSM data (ADR 0016) -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="addRoad" />OSM data<HelpTip label="OSM data">Where the Download tab's OSM data comes from: the interpreter URL of an Overpass API instance. Empty uses the public overpass-api.de, and overpass.private.coffee when it keeps failing. With a URL, only that instance is used (a paid or your own one; put its key in the URL if it needs one).</HelpTip></h2>
      </div>
      <div class="rows">
        <div class="row">
          <label class="label" for="overpass-url">Overpass</label>
          <div class="control field key url">
            <input
              id="overpass-url"
              v-model="overpassDraft"
              class="input"
              type="url"
              autocomplete="off"
              spellcheck="false"
              placeholder="Public instances"
              @change="saveOverpass"
            >
          </div>
        </div>
      </div>
      <p v-if="overpassError" class="field-error" role="alert">{{ overpassError }}</p>
    </div>

    <!-- PNG option: compression of the heightmap -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="filePng" />PNG option<HelpTip label="PNG option">PNG compression of the heightmap. Both are lossless and give the same heights: Fast writes the file several times quicker, Best makes it somewhat smaller (about 10 % on typical terrain). RAW files are not compressed.</HelpTip></h2>
      </div>
      <div class="rows">
        <label class="row" for="png-compression">
          <span class="label">PNG</span>
          <SelectMenu id="png-compression" v-model="app.download.pngCompression" class="control" :options="compressionOptions" />
        </label>
      </div>
    </div>

    <!-- Cache for Mapterhorn: terrain tiles of the downloads -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="cache" />Cache for Mapterhorn<HelpTip label="Cache for Mapterhorn">Keeps the terrain tiles of Mapterhorn downloads, so that downloading the same place again is quicker and uses less data. Other sources use the browser's own cache, but Mapterhorn downloads read parts of very large files (PMTiles), which that cache does not handle well. The oldest tiles go first when it is full, and nothing is kept while storage is low. Closing or reloading the page ends the cache. Default: 200 MB on desktop, Off on phones and tablets.</HelpTip></h2>
      </div>
      <div class="rows">
        <label class="row" for="mapterhorn-cache">
          <span class="label">Size</span>
          <SelectMenu id="mapterhorn-cache" v-model="app.mapterhornCacheMb.value" class="control" :options="cacheOptions" />
        </label>
      </div>
    </div>

    <!-- Project (ADR 0014): the area and the pipeline settings -->
    <div class="section">
      <div class="section-head">
        <h2 class="section-title"><SectionIcon name="folderOpen" />Project<HelpTip label="Project">Export saves the area, the height conversion, every Modify setting and the download choices to a .terraining.json file, without the API keys or any fetched data. Import also reads Ver2 settings files (the area, the depth points and the water values); it replaces the current area and settings, and nothing is fetched until Preview. Reset puts every Modify stage back to its defaults and keeps the area. The last project is kept in this browser.</HelpTip></h2>
      </div>
      <div class="file-buttons">
        <button type="button" class="tonal-button" @click="project.exportProject()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="DOWNLOAD_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          Export
        </button>
        <button type="button" class="tonal-button" @click="fileInput?.click()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="UPLOAD_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          Import
        </button>
        <input ref="fileInput" type="file" accept=".json,application/json" hidden @change="onFile">
      </div>
      <!-- Labeled, not an icon in the head: it resets more than the stage resets (user decision 2026-12-07: B) -->
      <button type="button" class="outlined-button" @click="project.resetProject()">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="RESET_ICON" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
        Reset Modify settings
      </button>
      <p v-if="project.message.value" class="hint notice-card message" :class="{ error: project.message.value.error }" role="status">{{ project.message.value.text }}</p>
    </div>
  </div>
</template>

<style lang="scss" scoped>
@use "@/assets/scss/panel" as panel;

@include panel.controls;
@include panel.sections;

.settings-panel {
  display: flex;
  flex-direction: column;
  gap: 2rem;
}

// Same label width as the Modify panel
.rows {
  grid-template-columns: 6.5rem minmax(0, 1fr);
}

// Color: a round native color picker and the hex code
.color-field {
  gap: .5rem;
  padding-left: .375rem;
}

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
}

// Project: Export and Import side by side
.file-buttons {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: .5rem;
  margin-top: .25rem;
}

.tonal-button,
.outlined-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: .5rem;
  padding: 0 1rem;

  svg {
    width: 1.125rem;
    height: 1.125rem;
  }
}

// M3 outlined button. 1rem more than the section gap above it, 1.5rem in all: Reset is apart from Export / Import
// (user decision 2026-12-07)
.outlined-button {
  height: 2.5rem;
  margin-top: 1rem;
  border: 1px solid var(--md-sys-color-outline);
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
  }
}

.message.error {
  color: var(--md-sys-color-error);
}

.field-error {
  margin: .5rem 0 0;
  color: var(--md-sys-color-error);
}

// Key field: the text input and the eye button inside the pill
.key {
  padding-right: .25rem;

  .input {
    flex: 1 1 auto;
    min-width: 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--md-sys-color-on-surface);
    font: inherit;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: .875em;

    // The key in a fixed-width font; the placeholder in the panel's font
    &:placeholder-shown {
      font-family: inherit;
      font-size: inherit;
    }

    &::placeholder {
      color: var(--md-sys-color-on-surface-variant);
    }
  }
}

.eye {
  flex: none;
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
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
}

// A key field without the eye button
.key.url {
  padding-right: .75rem;
}
</style>
