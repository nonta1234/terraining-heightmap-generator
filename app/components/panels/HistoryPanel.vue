<script setup lang="ts">
// History tab: the last Previews, newest first or sorted, to compare places and go back to one. Picking an entry puts its area
// back on the map and fetches nothing. Pinned entries stay on top and are kept until unpinned (user decision
// 2026-12-20): they have no remove button. The heights and the shares are the fetched terrain's, before the Modify stages
import { wholePercents } from '~/core/preview/landShares'
import { THUMBNAIL_ATTRIBUTION } from '~/core/mapImage/thumbnail'
import { areaHeightKm, mapSpec } from '~/utils/const'
import { usePreviewHistory, type HistorySortKey } from '~/composables/preview/history'
import type { OptionItem } from '~/types/ui'

const history = usePreviewHistory()
const { sortKey, sortUp } = history

/** The menu, with what the two directions of the arrow mean: highest first (down), lowest first (up) */
const SORTS: Record<HistorySortKey, { label: string, down: string, up: string }> = {
  date: { label: 'Date', down: 'newest first', up: 'oldest first' },
  lng: { label: 'Lng', down: 'east to west', up: 'west to east' },
  lat: { label: 'Lat', down: 'north to south', up: 'south to north' },
  water: { label: 'Water', down: 'most first', up: 'least first' },
  flat: { label: 'Flat', down: 'most first', up: 'least first' },
  hilly: { label: 'Hilly', down: 'most first', up: 'least first' },
  steep: { label: 'Steep', down: 'most first', up: 'least first' },
}
const sortOptions: OptionItem[] = Object.entries(SORTS).map(([value, { label }]) => ({ value, label }))
const sortTitle = computed(() => {
  const s = SORTS[sortKey.value]
  return `${s.label}, ${sortUp.value ? s.up : s.down}. Click to reverse`
})

const km = (v: number) => `${Math.round(v * 1000) / 1000}`
/** English like the rest of the UI */
const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' })

const items = computed(() => history.entries.value.map((entry) => {
  const { area, range, shares } = entry
  const height = areaHeightKm(area)
  const percents = shares && wholePercents([shares.water, shares.flat, shares.hilly, shares.steep])
  return {
    entry,
    title: `${mapSpec[area.preset].name} · ${km(area.sizeKm)}${height === area.sizeKm ? '' : ` × ${km(height)}`} km`,
    date: dateFormat.format(entry.at),
    place: `${area.lng.toFixed(5)}, ${area.lat.toFixed(5)}`,
    heights: `Max ${Math.round(range.max)} m · Min ${Math.round(range.min)} m`,
    shares: percents && ['Water', 'Flat', 'Hilly', 'Steep'].map((name, i) => `${name} ${percents[i]}%`),
    sharesTitle: `Shares of ${mapSpec[area.preset].grid.play ? 'the playable area' : 'the area'}, before the Modify stages`,
  }
}))

const hasPictures = computed(() => history.entries.value.some(e => e.image))
</script>

<template>
  <div class="history-panel">
    <div class="head">
      <h2 class="title"><SectionIcon name="history" />History<HelpTip label="History">The last {{ history.limit }} previews, kept in this browser. Pick one to put its area back on the map; nothing is fetched until Preview. Pinned previews are listed first from the next time you open this tab or change the order, are kept beyond the last {{ history.limit }} and are not cleared. The heights and the shares are those of the fetched terrain, before the Modify stages. The pictures are drawn from OpenFreeMap tiles; previewing the same area again reuses its picture.</HelpTip></h2>
      <div v-if="items.length" class="actions">
        <label for="history-sort" class="sort-label">Sort by: {{ SORTS[sortKey].label }}</label>
        <SelectMenu id="history-sort" v-model="sortKey" class="sort" title="Sort by" :options="sortOptions" menu-position="left" :menu-width="160">
          <template #icon>{{ SORTS[sortKey].label }}</template>
        </SelectMenu>
        <button type="button" class="direction" :title="sortTitle" :aria-label="sortTitle" @click="sortUp = !sortUp">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="sortUp ? 'M11 6h4M11 12h7M11 18h10M5 19V5M2 8l3-3 3 3' : 'M11 6h10M11 12h7M11 18h4M5 5v14M2 16l3 3 3-3'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        <button type="button" class="clear" :disabled="!history.clearable.value" @click="history.clear()">Clear all</button>
      </div>
    </div>
    <p v-if="history.unsaved.value" class="notice" role="status">The last change to the history could not be saved: the browser's storage is full or blocked.{{ items.length ? ' Remove entries to make room.' : '' }}</p>
    <p v-if="!items.length" class="empty">No previews yet. Press Preview on the Map tab: each one that succeeds is listed here.</p>
    <ul v-else class="list">
      <li v-for="item in items" :key="item.entry.at" class="item" :class="{ current: history.isCurrent(item.entry) }">
        <button type="button" class="open" title="Put this area back on the map" :aria-current="history.isCurrent(item.entry) || undefined" @click="history.open(item.entry)">
          <img v-if="item.entry.image" class="picture" :src="item.entry.image" alt="" width="88" height="88">
          <span v-else class="picture" aria-hidden="true"></span>
          <span class="texts">
            <span class="name">{{ item.title }}</span>
            <span>{{ item.date }}</span>
            <span>{{ item.place }}</span>
            <span>{{ item.heights }}</span>
          </span>
          <span v-if="item.shares" class="shares" :title="item.sharesTitle"><span v-for="s in item.shares" :key="s">{{ s }}</span></span>
        </button>
        <button type="button" class="pin" :class="{ pinned: item.entry.pinned }" :title="item.entry.pinned ? 'Unpin' : 'Pin: keep this preview'" :aria-label="`Pin ${item.title}, ${item.date}`" :aria-pressed="!!item.entry.pinned" @click="history.setPinned(item.entry.at, !item.entry.pinned)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" :fill="item.entry.pinned ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        <button v-if="!item.entry.pinned" type="button" class="remove" title="Remove from the history" :aria-label="`Remove ${item.title}, ${item.date}`" @click="history.remove(item.entry.at)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
        </button>
      </li>
    </ul>
    <p v-if="hasPictures" class="attribution">Pictures: {{ THUMBNAIL_ATTRIBUTION }}</p>
  </div>
</template>

<style lang="scss" scoped>
.history-panel {
  display: flex;
  flex-direction: column;
  gap: .5rem;
  font-variant-numeric: tabular-nums;
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 2.25rem;
}

.title {
  display: flex;
  align-items: center;
  margin: 0;
  font-size: 1rem;
  font-weight: 700;
}

.clear,
.direction,
.open,
.pin,
.remove {
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: -2px;
  }
}

.actions {
  position: relative;
  display: flex;
  align-items: center;
}

// For screen readers: the button shows only what the list is sorted by
.sort-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

// M3 text button, as Clear all; as wide as the name it shows
.sort {
  height: 2rem;
  border-radius: 9999px;
  color: var(--md-sys-color-primary);

  &:hover {
    background: color-mix(in srgb, var(--md-sys-color-primary) 8%, transparent);
  }

  &:has(:focus-visible) {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: -2px;
  }

  :deep(.select-menu-icon) {
    display: grid;
    place-items: center;
    padding: 0 .75rem;
    // Over the menu's own hover and focus color
    color: var(--md-sys-color-primary) !important;
  }

  // Phones: the name gives the width, the native select lies over it
  :deep(.native-icon) {
    position: static;
  }

  :deep(select) {
    position: absolute;
    inset: 0;
  }
}

// Next to the sort menu: which way the list runs, bars with an arrow (user decision 2026-12-20)
.direction {
  display: grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  padding: 0;
  border-radius: 9999px;
  color: var(--md-sys-color-primary);

  svg {
    width: 1.25rem;
    height: 1.25rem;
  }

  &:hover {
    background: color-mix(in srgb, var(--md-sys-color-primary) 8%, transparent);
  }
}

// M3 text button
.clear {
  padding: .375rem .75rem;
  border-radius: 9999px;
  color: var(--md-sys-color-primary);

  &:hover:not(:disabled) {
    background: color-mix(in srgb, var(--md-sys-color-primary) 8%, transparent);
  }

  &:disabled {
    color: color-mix(in srgb, var(--md-sys-color-on-surface) 38%, transparent);
    cursor: default;
  }
}

// As the warning cards of the other panels
.notice {
  margin: 0;
  padding: .75rem 1rem;
  border-radius: 1rem;
  background-color: var(--md-sys-color-surface-container-highest);
  color: var(--md-custom-color-edit);
}

.empty,
.attribution {
  margin: 0;
  color: var(--md-sys-color-on-surface-variant);
}

// Told apart from the last entry by a line (user decision 2026-12-20)
.attribution {
  margin-top: .25rem;
  padding-top: .75rem;
  border-top: 1px solid var(--md-sys-color-outline-variant);
}

.list {
  display: flex;
  flex-direction: column;
  gap: .5rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.item {
  position: relative;
  border-radius: 12px;
  color: var(--md-sys-color-on-surface-variant);
  // Narrower than the rest of the UI (user decision 2026-12-20)
  font-family: 'Inter Tight', 'Inter', sans-serif;

  &:hover {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }

  // The area on the map: the selected color of the tabs and the stage list
  &.current {
    color: var(--md-ref-palette-secondary95);
    background: var(--md-sys-color-secondary-container);
  }
}

.open {
  display: grid;
  grid-template-columns: 5.5rem minmax(0, 1fr);
  gap: .375rem .75rem;
  width: 100%;
  padding: .5rem;
  border-radius: inherit;
  text-align: left;
}

.picture {
  display: block;
  width: 5.5rem;
  height: 5.5rem;
  border-radius: 8px;
  background: var(--md-sys-color-surface-container-highest);
}

.texts {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.name {
  // Clear of the remove button
  padding-right: 1.75rem;
  color: var(--md-sys-color-on-surface);
}

.shares {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0 .5rem;
  // A step back from the lines above, also on the selected entry
  color: color-mix(in srgb, currentColor 75%, transparent);
}

.pin,
.remove {
  position: absolute;
  display: grid;
  place-items: center;
  padding: 0;
  border-radius: 9999px;
}

// On the top left corner of the picture. Black in the shape of the pin with a soft edge behind it, to be seen on any map
// (user decision 2026-12-20); not themed, as the pictures are light in either theme
.pin {
  --halo: drop-shadow(0 0 1.5px rgb(0 0 0 / 60%));

  top: .5rem;
  left: .375rem;
  width: 1.875rem;
  height: 1.875rem;
  color: #fff;

  svg {
    width: 1.375rem;
    height: 1.375rem;
    overflow: visible;
    filter: var(--halo) var(--halo) var(--halo);
  }

  &:not(.pinned) path {
    fill: rgb(0 0 0 / 50%);
  }

  &:hover {
    --halo: drop-shadow(0 0 2px rgb(0 0 0 / 80%));
  }

  // Red, which the maps hardly have, with a white edge and a light shadow (user decision 2026-12-20)
  &.pinned {
    --halo: drop-shadow(0 0 1px #fff);

    color: #e5252a;

    svg {
      filter: var(--halo) var(--halo) var(--halo) var(--halo) var(--halo) drop-shadow(0 1px 1.5px rgb(0 0 0 / 45%));
    }

    &:hover {
      color: #b8151a;
    }
  }
}

.remove {
  top: .25rem;
  right: .25rem;
  width: 2rem;
  height: 2rem;

  svg {
    width: 1.25rem;
    height: 1.25rem;
  }

  &:hover {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }
}
</style>
