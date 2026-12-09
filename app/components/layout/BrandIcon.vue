<script setup lang="ts">
// The Terraining mark (same drawing as public/favicon.svg): a 4x4 heightmap tile, a ridge line over it and two
// staggered bars for the sea. Drawn on a 16-unit grid so the tiles and bars land on whole pixels at 16 / 32px,
// in currentColor so the header sets its color
</script>

<template>
  <svg class="brand-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <g fill="currentColor">
      <rect x=".5" y=".5" width="3" height="3" fill-opacity=".09" />
      <rect x="4.5" y=".5" width="3" height="3" fill-opacity=".16" />
      <rect x="8.5" y=".5" width="3" height="3" fill-opacity=".25" />
      <rect x="12.5" y=".5" width="3" height="3" fill-opacity=".16" />
      <rect x=".5" y="4.5" width="3" height="3" fill-opacity=".16" />
      <rect x="4.5" y="4.5" width="3" height="3" fill-opacity=".27" />
      <rect x="8.5" y="4.5" width="3" height="3" fill-opacity=".45" />
      <rect x="12.5" y="4.5" width="3" height="3" fill-opacity=".27" />
      <rect x=".5" y="8.5" width="3" height="3" fill-opacity=".14" />
      <rect x="4.5" y="8.5" width="3" height="3" fill-opacity=".23" />
      <rect x="8.5" y="8.5" width="3" height="3" fill-opacity=".32" />
      <rect x="12.5" y="8.5" width="3" height="3" fill-opacity=".2" />
    </g>
    <g fill="none" stroke="currentColor">
      <path d="M1,9.5L4.5,4.5L7,7L10.5,2.5L15,10" stroke-width="1.6" stroke-linejoin="miter" />
      <path d="M1,12.5H11M4,14.5H15" stroke-width="1" />
    </g>
  </svg>
</template>

<style lang="scss" scoped>
.brand-icon {
  display: block;
  width: 1.75rem;
  height: 1.75rem;
  flex: 0 0 auto;
}
</style>
