<script setup lang="ts">
// Place search in the header: type a place, press Enter, pick one of up to 5 results; the grid center and the map
// move there (as a click on the map does). Searches only on Enter (one request each). ARIA combobox with a listbox
import type { PlaceResult } from '~/types/ui'

const apiKeys = useApiKeys()
const siteMapbox = useRuntimeConfig().public.mapboxToken
// Like the coordinate fields: only while the viewport shows the map
const { viewport } = useTab()
const locked = computed(() => viewport.value !== 'map')

const query = ref('')
const results = ref<PlaceResult[]>([])
const open = ref(false)
const active = ref(-1)
const status = ref<'idle' | 'searching' | 'empty' | 'error'>('idle')
const message = ref('')
/** The text was typed and not searched yet */
const edited = ref(false)

const listId = useId()
const optionId = (i: number) => `${listId}-${i}`

let controller: AbortController | undefined

const search = async () => {
  const q = query.value.trim()
  if (!q) return
  edited.value = false
  controller?.abort()
  controller = new AbortController()
  status.value = 'searching'
  // The last search's places do not match this text: none to pick until the answer
  results.value = []
  open.value = true
  active.value = -1
  try {
    results.value = await searchPlaces(q, { maptiler: apiKeys.maptiler, siteMapbox }, controller.signal)
    status.value = results.value.length ? 'idle' : 'empty'
    active.value = results.value.length ? 0 : -1
  }
  catch (e) {
    if ((e as Error).name === 'AbortError') return
    results.value = []
    status.value = 'error'
    message.value = e instanceof PlaceSearchError ? e.message : 'Place search failed.'
  }
}

const close = () => {
  open.value = false
  active.value = -1
}

const select = (place: PlaceResult) => {
  setGrid(place.center, true)
  query.value = place.name
  edited.value = false
  close()
}

const onKeydown = (e: KeyboardEvent) => {
  if (e.isComposing) return
  if (e.key === 'Enter') {
    e.preventDefault()
    // A held Enter repeats: one search (one request) per press
    if (e.repeat) return
    const place = open.value ? results.value[active.value] : undefined
    if (place) select(place)
    else search()
  }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!open.value || !results.value.length) return
    e.preventDefault()
    const n = results.value.length
    active.value = (active.value + (e.key === 'ArrowDown' ? 1 : -1) + n) % n
  }
  else if (e.key === 'Escape' && open.value) {
    e.preventDefault()
    close()
  }
}

// Typing again starts a new search: the old results no longer match the text
const onInput = () => {
  edited.value = query.value.trim() !== ''
  if (open.value) close()
  status.value = 'idle'
}

watch(locked, (v) => {
  if (v) close()
})

const root = ref<HTMLElement>()
const onFocusOut = (e: FocusEvent) => {
  if (!root.value?.contains(e.relatedTarget as Node | null)) close()
}

onBeforeUnmount(() => controller?.abort())
</script>

<template>
  <div ref="root" class="place-search" @focusout="onFocusOut">
    <label class="field" :class="{ edited, locked }">
      <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2" />
        <path d="M15 15l5.5 5.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
      </svg>
      <input
        v-model="query"
        class="input"
        type="search"
        placeholder="Search place"
        enterkeyhint="search"
        autocomplete="off"
        :disabled="locked"
        role="combobox"
        aria-label="Search place"
        aria-autocomplete="list"
        :aria-expanded="open"
        :aria-controls="listId"
        :aria-activedescendant="open && active >= 0 ? optionId(active) : undefined"
        @keydown="onKeydown"
        @input="onInput"
      />
    </label>
    <div v-show="open" class="popup">
      <p v-if="status === 'searching'" class="note" role="status">Searching…</p>
      <p v-else-if="status === 'empty'" class="note" role="status">No places found.</p>
      <p v-else-if="status === 'error'" class="note" role="alert">{{ message }}</p>
      <ul :id="listId" role="listbox" aria-label="Places" class="list">
        <li
          v-for="(place, i) in results"
          :id="optionId(i)"
          :key="place.id"
          role="option"
          :aria-selected="i === active"
          class="option"
          :class="{ active: i === active }"
          @mousedown.prevent
          @click="select(place)"
          @mousemove="active = i"
        >
          <span class="name">{{ place.name }}</span>
          <span v-if="place.fullName !== place.name" class="full">{{ place.fullName }}</span>
        </li>
      </ul>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.place-search {
  position: relative;
}

// Same frame as the coordinate fields
.field {
  display: flex;
  align-items: center;
  gap: .5rem;
  height: 2.25rem;
  padding: 0 .75rem;
  border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: 9999px;
  cursor: text;

  &:focus-within {
    border-color: var(--md-sys-color-primary);
  }

  // M3 disabled: outline on-surface 12%, content on-surface 38%
  &.locked {
    border-color: color-mix(in srgb, var(--md-sys-color-on-surface) 12%, transparent);
    cursor: default;

    .icon,
    .input,
    .input::placeholder {
      color: color-mix(in srgb, var(--md-sys-color-on-surface) 38%, transparent);
    }
  }

  // Typed and not searched yet: orange text like the edited number fields (M3 custom color "edit")
  &.edited {
    .input {
      color: var(--md-custom-color-edit);
    }
  }
}

.icon {
  flex: 0 0 auto;
  width: 1.125rem;
  height: 1.125rem;
  color: var(--md-sys-color-on-surface-variant);
}

.input {
  appearance: none;
  border: none;
  outline: none;
  background: transparent;
  color: var(--md-sys-color-on-surface);
  font: inherit;
  width: 12rem;

  &::placeholder {
    color: var(--md-sys-color-on-surface-variant);
  }

  &::-webkit-search-cancel-button {
    display: none;
  }
}

// M3 menu: surface-container, rounded, above the viewport
.popup {
  position: absolute;
  top: calc(100% + .25rem);
  left: 0;
  z-index: 10;
  min-width: 100%;
  width: max-content;
  max-width: 24rem;
  padding: .25rem 0;
  border-radius: .75rem;
  background: var(--md-sys-color-surface-container-high);
  box-shadow: 0 2px 6px rgb(0 0 0 / 30%);
}

.note {
  margin: 0;
  padding: .5rem 1rem;
  color: var(--md-sys-color-on-surface-variant);
}

.list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.option {
  display: flex;
  flex-direction: column;
  padding: .5rem 1rem;
  cursor: pointer;

  &.active {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 10%, transparent);
  }
}

.name {
  color: var(--md-sys-color-on-surface);
}

.full {
  color: var(--md-sys-color-on-surface-variant);
  font-size: .75rem;
}
</style>
