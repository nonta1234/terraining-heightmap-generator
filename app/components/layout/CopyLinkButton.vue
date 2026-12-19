<script setup lang="ts">
// Next to the coordinates: copies a link to their area (project/urlArea.ts). A check for a moment once it is copied
import { areaUrl } from '~/composables/project/urlArea'
import type { Area } from '~/types/area'

const props = defineProps<{
  /** Center and rotation; undefined: nothing to link to yet */
  area?: Pick<Area, 'lng' | 'lat' | 'angle'>
}>()

const SHOWN_MS = 2000
const result = ref<'copied' | 'failed'>()
let timer: ReturnType<typeof setTimeout> | undefined

const copy = async () => {
  if (!props.area) return
  try {
    // Not there on plain http
    await navigator.clipboard.writeText(areaUrl(props.area))
    result.value = 'copied'
  } catch {
    result.value = 'failed'
  }
  clearTimeout(timer)
  timer = setTimeout(() => {
    result.value = undefined
  }, SHOWN_MS)
}
onBeforeUnmount(() => clearTimeout(timer))

const title = computed(() => result.value === 'copied' ? 'Link copied' : result.value === 'failed' ? 'Could not copy the link' : 'Copy a link to this place')
const icon = computed(() => result.value === 'copied'
  ? 'M5 12.5l4.5 4.5L19 7.5'
  : result.value === 'failed'
    ? 'M7 7l10 10M17 7L7 17'
    : 'M10 14a4 4 0 0 0 5.7 0l3.1-3.1a4 4 0 0 0-5.7-5.7L12 6.3M14 10a4 4 0 0 0-5.7 0l-3.1 3.1a4 4 0 0 0 5.7 5.7L12 17.7')
</script>

<template>
  <button type="button" class="copy-link" :class="result" :disabled="!area" :title="title" :aria-label="title" @click="copy">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
    <span class="status" role="status">{{ result ? title : '' }}</span>
  </button>
</template>

<style lang="scss" scoped>
// A ring as the fields have (user decision 2026-12-20: B)
.copy-link {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  width: 2.25rem;
  height: 2.25rem;
  padding: 0;
  border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: 9999px;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;

  svg {
    width: 1.125rem;
    height: 1.125rem;
  }

  &:hover:enabled {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
  }

  &.copied {
    color: var(--md-sys-color-primary);
  }

  &.failed {
    color: var(--md-sys-color-error);
  }

  // M3 disabled: on-surface 38%
  &:disabled {
    color: color-mix(in srgb, var(--md-sys-color-on-surface) 38%, transparent);
    cursor: default;
  }
}

// For screen readers
.status {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
