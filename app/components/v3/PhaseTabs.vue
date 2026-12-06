<script setup lang="ts">
import type { Phase } from '~/composables/useV3Phase'

const { phase, setPhase } = useV3Phase()
const { areaChanged } = usePreviewSession()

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
  document.getElementById(`v3-tab-${next.id}`)?.focus()
}
</script>

<template>
  <nav class="phase-tabs" role="tablist" aria-label="Phases">
    <button
      v-for="(tab, i) in tabs"
      :id="`v3-tab-${tab.id}`"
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
      <!-- The area being edited differs from the last Preview -->
      <span v-if="tab.id === 'map' && areaChanged" class="mark" aria-label="Area changed since the last preview">•</span>
    </button>
  </nav>
</template>

<style lang="scss" scoped>
.phase-tabs {
  display: flex;
  gap: .25rem;
}

.phase-tab {
  border: none;
  background: transparent;
  color: $textAlt;
  font: inherit;
  padding: .25rem .75rem;
  cursor: pointer;

  &.active {
    color: $textColor;
    background-color: $inputBgF;
  }
}
</style>
