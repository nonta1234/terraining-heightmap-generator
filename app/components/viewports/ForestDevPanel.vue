<script setup lang="ts">
// Sliders for the values of the forest tuned by eye (forestTuning.ts), in the top left of the viewport under the frame
// rate: shown with ?forest_dev=true in the URL. The values are kept in this browser; Copy puts them on the clipboard
import { FOREST_TUNING, FOREST_TUNING_RANGES, type ForestTuning, type ForestTuningKey } from '~/core/preview/forestTuning'
import { getView, hasView } from '~/composables/preview/view'

const STORAGE_KEY = 'terraining-forest-dev'
const GROUPS: { title: string, keys: ForestTuningKey[] }[] = [
  { title: 'Cards', keys: ['knee', 'soft', 'warm'] },
  { title: 'Far canopy', keys: ['far', 'crowns', 'tips'] },
]

const shown = ref(false)
const values = reactive<ForestTuning>({ ...FOREST_TUNING })
const copied = ref(false)

const apply = () => getView()?.setForestTuning({ ...values })

const load = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Record<string, unknown>>
    for (const key of Object.keys(FOREST_TUNING) as ForestTuningKey[]) {
      const v = saved[key]
      if (typeof v === 'number' && Number.isFinite(v)) values[key] = v
    }
  } catch {
    // Defaults
  }
}

const set = (key: ForestTuningKey, e: Event) => {
  values[key] = Number((e.target as HTMLInputElement).value)
  localStorage.setItem(STORAGE_KEY, JSON.stringify(values))
  apply()
}

const reset = () => {
  Object.assign(values, FOREST_TUNING)
  localStorage.removeItem(STORAGE_KEY)
  apply()
}

const copy = async () => {
  await navigator.clipboard.writeText((Object.keys(values) as ForestTuningKey[]).map(k => `${k} ${values[k]}`).join(', '))
  copied.value = true
  setTimeout(() => (copied.value = false), 1200)
}

onMounted(() => {
  shown.value = new URLSearchParams(window.location.search).get('forest_dev') === 'true'
  if (!shown.value) return
  load()
  apply()
})

// A new viewer starts with the defaults
watch(hasView, (has) => {
  if (has && shown.value) apply()
})
</script>

<template>
  <div v-if="shown" class="forest-dev">
    <section v-for="group in GROUPS" :key="group.title">
      <h3>{{ group.title }}</h3>
      <label v-for="key in group.keys" :key="key">
        <span class="name">{{ key }}</span>
        <input
          type="range"
          :min="FOREST_TUNING_RANGES[key][0]"
          :max="FOREST_TUNING_RANGES[key][1]"
          :step="FOREST_TUNING_RANGES[key][2]"
          :value="values[key]"
          @input="set(key, $event)"
        >
        <span class="value">{{ values[key].toFixed(2) }}</span>
      </label>
    </section>
    <div class="buttons">
      <button type="button" @click="reset">Reset</button>
      <button type="button" @click="copy">{{ copied ? 'Copied' : 'Copy' }}</button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.forest-dev {
  position: absolute;
  top: 2.25rem;
  left: .5rem;
  z-index: 10;
  width: 15rem;
  padding: .375rem .5rem;
  border-radius: 6px;
  background: rgb(0 0 0 / 65%);
  color: #fff;
  font: 12px/1.4 ui-monospace, monospace;
}

h3 {
  margin: .25rem 0 .125rem;
  font-size: 11px;
  font-weight: 600;
  opacity: .75;
}

label {
  display: grid;
  grid-template-columns: 3.25rem 1fr 2.5rem;
  gap: .375rem;
  align-items: center;
}

input {
  width: 100%;
}

.value {
  text-align: right;
}

.buttons {
  display: flex;
  gap: .375rem;
  justify-content: flex-end;
  margin-top: .375rem;
}

button {
  padding: .125rem .5rem;
  border: 1px solid rgb(255 255 255 / 40%);
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
</style>
