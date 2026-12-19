<script setup lang="ts">
import type { TabId } from '~/types/ui'

const { tab: current, setTab } = useTab()
const { previewOutdated, changesText } = usePreviewSession()
const dl = useDownloadSession()
const mi = useMapImageSession()
const osm = useOsmSession()
/** A finished download has a file not saved yet (user decision 2026-12-10); a running one shows in the status bar */
const unsaved = computed(() => dl.unsaved.value.length > 0 || !!mi.unsaved.value || !!osm.unsaved.value)

const tabs: { id: TabId, label: string }[] = [
  { id: 'map', label: 'Map' },
  { id: 'modify', label: 'Modify' },
  { id: 'download', label: 'Download' },
  { id: 'history', label: 'History' },
  { id: 'settings', label: 'Settings' },
]

const onKeydown = (e: KeyboardEvent, index: number) => {
  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  if (!step) return
  e.preventDefault()
  const next = tabs[(index + step + tabs.length) % tabs.length]!
  setTab(next.id)
  document.getElementById(`tab-${next.id}`)?.focus()
}
</script>

<template>
  <nav class="tab-bar" role="tablist" aria-label="Tabs">
    <button
      v-for="(tab, i) in tabs"
      :id="`tab-${tab.id}`"
      :key="tab.id"
      type="button"
      role="tab"
      class="tab"
      :class="{ active: current === tab.id }"
      :aria-selected="current === tab.id"
      :tabindex="current === tab.id ? 0 : -1"
      @click="setTab(tab.id)"
      @keydown="onKeydown($event, i)"
    >
      {{ tab.label }}
      <!-- Something the Preview uses differs from the last Preview: the area, the source, Bathymetry or the fetch settings -->
      <span v-if="tab.id === 'map' && previewOutdated" class="lamp" role="img" :title="`${changesText}. Press Preview to apply.`" :aria-label="`${changesText}. Press Preview to apply.`"></span>
      <span v-if="tab.id === 'download' && unsaved" class="mark" title="A downloaded file is not saved yet" aria-label="A downloaded file is not saved yet">•</span>
    </button>
  </nav>
</template>

<style lang="scss" scoped>
.tab-bar {
  // M3 segmented button: one 1px outline around the group, dividers between the items. outline-variant, not the
  // standard outline: the frame only groups the items and stays behind the labels
  display: flex;
  border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: 9999px;
  overflow: hidden;
}

.tab {
  border: none;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  font: inherit;
  padding: .375rem 1.25rem;
  cursor: pointer;

  & + & {
    border-left: 1px solid var(--md-sys-color-outline-variant);
  }

  // M3 state layer: on-surface 8% on hover, as on the stage tabs and the segmented buttons (the selected tab below
  // keeps its own color)
  &:hover {
    background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }

  // The selected tab gets the M3 selected color, secondary-container (no check mark: these are tabs), quieter than the
  // filled primary kept for the actions (Preview, Download). Its text is secondary tone 95, lighter than the unselected
  // text (user decision 2026-12-12), as on every selected item
  &.active {
    color: var(--md-ref-palette-secondary95);
    background-color: var(--md-sys-color-secondary-container);
  }

  // Phones: narrower items so the five tabs and the help link fit one row
  @media (max-width: 539px) {
    padding: .375rem .375rem;
  }

  @media (max-width: 379px) {
    padding: .375rem .25rem;
  }

  // 4px more at both ends of the block (user decision 2026-12-07), inside the end tabs so that the selected color
  // still reaches the rounded ends
  &:first-child {
    padding-left: calc(1.25rem + 4px);
  }

  &:last-child {
    padding-right: calc(1.25rem + 4px);
  }

  @media (max-width: 539px) {
    &:first-child {
      padding-left: calc(.375rem + 4px);
    }

    &:last-child {
      padding-right: calc(.375rem + 4px);
    }
  }

  @media (max-width: 379px) {
    &:first-child {
      padding-left: calc(.25rem + 4px);
    }

    &:last-child {
      padding-right: calc(.25rem + 4px);
    }
  }

  // Drawn inside: the group clips anything outside the items
  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: -4px;
  }
}

// Map: the settings differ from the last Preview. A green lamp that glows: a lighter center and a soft halo
// (user decision 2026-12-13)
.lamp {
  display: inline-block;
  width: .4375rem;
  height: .4375rem;
  margin-left: .375rem;
  vertical-align: .125em;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 35%, #d6ffd9 0%, #5cf26a 45%, #22b83a 100%);
  box-shadow: 0 0 4px 1px rgb(92 242 106 / 70%), 0 0 10px 2px rgb(92 242 106 / 35%);
}
</style>
