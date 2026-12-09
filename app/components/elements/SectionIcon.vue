<script setup lang="ts">
// Icon before a section title (sectionIcons.ts), in the primary color (user decision 2026-12-07). Decorative: the title
// says what it is
import { SECTION_ICONS, type SectionIconName } from './sectionIcons'

defineProps<{ name: SectionIconName }>()
</script>

<template>
  <svg class="section-icon" viewBox="0 -960 960 960" aria-hidden="true" focusable="false"><path :d="SECTION_ICONS[name]" fill="currentColor" /></svg>
</template>

<style lang="scss" scoped>
.section-icon {
  display: inline-block;
  flex: none;
  width: 1.25rem;
  height: 1.25rem;
  margin-right: .5rem;
  vertical-align: -.25rem;
  color: var(--md-sys-color-primary);
}
</style>
