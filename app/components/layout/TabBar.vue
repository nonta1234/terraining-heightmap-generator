<script setup lang="ts">
// The tabs as icons, without names or a frame, in one even row with the help link (user decision 2026-12-20). The name
// shows on hover and is read by screen readers
import { SECTION_ICONS, type SectionIconName } from '~/components/elements/sectionIcons'
import type { TabId } from '~/types/ui'

const { tab: current, setTab } = useTab()
const { previewOutdated, changesText } = usePreviewSession()
const dl = useDownloadSession()
const mi = useMapImageSession()
const osm = useOsmSession()
/** A finished download has a file not saved yet (user decision 2026-12-10); a running one shows in the status bar */
const unsaved = computed(() => dl.unsaved.value.length > 0 || !!mi.unsaved.value || !!osm.unsaved.value)

const tabs: { id: TabId, label: string, icon: SectionIconName }[] = [
  { id: 'map', label: 'Map', icon: 'map' },
  { id: 'modify', label: 'Modify', icon: 'tune' },
  { id: 'download', label: 'Download', icon: 'download' },
  { id: 'history', label: 'History', icon: 'history' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
]

/** What the lamp of a tab says; undefined: no lamp */
const noteOf = (id: TabId) => {
  // Something the Preview uses differs from the last Preview: the area, the source, Bathymetry or the fetch settings
  if (id === 'map' && previewOutdated.value) return `${changesText.value}. Press Preview to apply.`
  if (id === 'download' && unsaved.value) return 'A downloaded file is not saved yet'
  return undefined
}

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
      :title="noteOf(tab.id) ? `${tab.label}: ${noteOf(tab.id)}` : tab.label"
      @click="setTab(tab.id)"
      @keydown="onKeydown($event, i)"
    >
      <svg viewBox="0 -960 960 960" aria-hidden="true"><path :d="SECTION_ICONS[tab.icon]" fill="currentColor" /></svg>
      <span class="name">{{ tab.label }}</span>
      <span v-if="noteOf(tab.id)" class="lamp" :class="tab.id" role="img" :aria-label="noteOf(tab.id)"></span>
    </button>
  </nav>
</template>

<style lang="scss" scoped>
// The size and the gap are those of the help link next to it (AppShell.vue)
.tab-bar {
  display: flex;
  gap: var(--tab-gap);
}

.tab {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  width: 2.25rem;
  height: 2.25rem;
  padding: 0;
  border: none;
  border-radius: 9999px;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  font: inherit;
  cursor: pointer;

  svg {
    width: 1.5rem;
    height: 1.5rem;
  }

  // M3 state layer: on-surface 8% on hover, as on the stage tabs and the segmented buttons (the selected tab below
  // keeps its own color)
  &:hover {
    background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }

  // The selected tab gets the M3 selected color, secondary-container, quieter than the filled primary kept for the
  // actions (Preview, Download). Its icon is secondary tone 95, lighter than the unselected ones (user decision
  // 2026-12-12), as on every selected item
  &.active {
    color: var(--md-ref-palette-secondary95);
    background-color: var(--md-sys-color-secondary-container);
  }

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
  }
}

// For screen readers
.name {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

// On the top right of the icon. Map: the settings differ from the last Preview, a green lamp that glows: a lighter
// center and a soft halo (user decision 2026-12-13)
.lamp {
  position: absolute;
  top: .25rem;
  left: calc(50% + .5rem);
  width: .4375rem;
  height: .4375rem;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 35%, #d6ffd9 0%, #5cf26a 45%, #22b83a 100%);
  box-shadow: 0 0 4px 1px rgb(92 242 106 / 70%), 0 0 10px 2px rgb(92 242 106 / 35%);

  // Download: a file not saved yet, a plain dot
  &.download {
    background: var(--md-sys-color-primary);
    box-shadow: none;
  }
}
</style>
