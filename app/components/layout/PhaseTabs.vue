<script setup lang="ts">
import type { Phase } from '~/composables/usePhase'

const { phase, setPhase } = usePhase()
const { previewOutdated, changesText } = usePreviewSession()
const dl = useDownloadSession()
const mi = useMapImageSession()
const osm = useOsmSession()
/** A finished download has a file not saved yet (user decision 2026-12-10); a running one shows in the status bar */
const unsaved = computed(() => dl.unsaved.value.length > 0 || !!mi.unsaved.value || !!osm.unsaved.value)

const tabs: { id: Phase, label: string }[] = [
  { id: 'map', label: 'Map' },
  { id: 'modify', label: 'Modify' },
  { id: 'download', label: 'Download' },
  { id: 'settings', label: 'Settings' },
]

const onKeydown = (e: KeyboardEvent, index: number) => {
  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  if (!step) return
  e.preventDefault()
  const next = tabs[(index + step + tabs.length) % tabs.length]!
  setPhase(next.id)
  document.getElementById(`phase-tab-${next.id}`)?.focus()
}
</script>

<template>
  <nav class="phase-tabs" role="tablist" aria-label="Phases">
    <button
      v-for="(tab, i) in tabs"
      :id="`phase-tab-${tab.id}`"
      :key="tab.id"
      type="button"
      role="tab"
      class="phase-tab"
      :class="{ active: phase === tab.id }"
      :aria-selected="phase === tab.id"
      :tabindex="phase === tab.id ? 0 : -1"
      @click="setPhase(tab.id)"
      @keydown="onKeydown($event, i)"
    >
      {{ tab.label }}
      <!-- Something the Preview uses differs from the last Preview: the area, the source, Bathymetry or the fetch settings -->
      <span v-if="tab.id === 'map' && previewOutdated" class="mark" :title="`${changesText}. Press Preview to apply.`" :aria-label="`${changesText}. Press Preview to apply.`">•</span>
      <span v-if="tab.id === 'download' && unsaved" class="mark" title="A downloaded file is not saved yet" aria-label="A downloaded file is not saved yet">•</span>
    </button>
  </nav>
</template>

<style lang="scss" scoped>
.phase-tabs {
  // M3 segmented button: one 1px outline around the group, dividers between the items. outline-variant, not the
  // standard outline: the frame only groups the items and stays behind the labels
  display: flex;
  border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: 9999px;
  overflow: hidden;
}

.phase-tab {
  border: none;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  font: inherit;
  padding: .375rem 1.25rem;
  cursor: pointer;

  & + & {
    border-left: 1px solid var(--md-sys-color-outline-variant);
  }

  // The selected tab gets the M3 selected colors, secondary-container (no check mark: these are tabs). With Tonal
  // Spot it is a bluish gray, quieter than the filled primary kept for the actions (Preview, Download)
  &.active {
    color: var(--md-sys-color-on-secondary-container);
    background-color: var(--md-sys-color-secondary-container);
  }

  // Phones: narrower items so the four tabs fit one row
  @media (max-width: 479px) {
    padding: .375rem .625rem;
  }

  // 4px more at both ends of the block (user decision 2026-12-07), inside the end tabs so that the selected color
  // still reaches the rounded ends
  &:first-child {
    padding-left: calc(1.25rem + 4px);
  }

  &:last-child {
    padding-right: calc(1.25rem + 4px);
  }

  @media (max-width: 479px) {
    &:first-child {
      padding-left: calc(.625rem + 4px);
    }

    &:last-child {
      padding-right: calc(.625rem + 4px);
    }
  }

  // Drawn inside: the group clips anything outside the items
  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: -4px;
  }
}
</style>
