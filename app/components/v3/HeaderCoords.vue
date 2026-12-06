<script setup lang="ts">
// Area center, grid rotation and map zoom in the header, next to the brand. Typed values apply on Enter / blur
// (NumberInput), the same way as the Ver2 info panel: the center and the rotation redraw the grid (the center also pans
// the map there), the zoom zooms the map. Dragging or zooming the map updates the fields. Longitude first, as in Ver2.
// Two roots, one per pair (center / view), so the header can wrap them separately on narrow windows.
// Editable only while the stage shows the map: Modify and Download work on the last Preview, so the area is read-only
// there (shown, not editable)
const mapbox = useMapbox()
const { stage } = useV3Phase()
const locked = computed(() => stage.value !== 'map')

const onLngLatChange = () => {
  setGrid(mapbox, [mapbox.value.settings.lng, mapbox.value.settings.lat], true)
}

const onAngleChange = () => {
  setGrid(mapbox, [mapbox.value.settings.lng, mapbox.value.settings.lat], false)
}

const onZoomChange = () => {
  mapbox.value.map?.zoomTo(mapbox.value.settings.zoom)
}
</script>

<template>
  <div class="header-coords" role="group" aria-label="Area center">
    <label class="field" :class="{ locked }">
      <span class="label">Lng</span>
      <NumberInput
        v-model="mapbox.settings.lng"
        class="value coord"
        :max="180"
        :min="-180"
        :step="0.00001"
        :disabled="locked"
        aria-label="Longitude"
        @change="onLngLatChange"
      />
    </label>
    <label class="field" :class="{ locked }">
      <span class="label">Lat</span>
      <NumberInput
        v-model="mapbox.settings.lat"
        class="value coord"
        :max="85"
        :min="-85"
        :step="0.00001"
        :disabled="locked"
        aria-label="Latitude"
        @change="onLngLatChange"
      />
    </label>
  </div>
  <div class="header-coords" role="group" aria-label="Rotation and zoom">
    <label class="field" :class="{ locked }">
      <span class="label">Rotation</span>
      <NumberInput
        v-model="mapbox.settings.angle"
        class="value angle"
        :max="180"
        :min="-180"
        :step="0.01"
        unit="°"
        :disabled="locked"
        aria-label="Rotation"
        @change="onAngleChange"
      />
    </label>
    <label class="field" :class="{ locked }">
      <span class="label">Zoom</span>
      <NumberInput
        v-model="mapbox.settings.zoom"
        class="value zoom"
        :max="22"
        :min="0"
        :step="0.01"
        :disabled="locked"
        aria-label="Zoom"
        @change="onZoomChange"
      />
    </label>
  </div>
</template>

<style lang="scss" scoped>
.header-coords {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .5rem;
}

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

    .label,
    .value :deep(.input),
    .value :deep(.unit) {
      color: color-mix(in srgb, var(--md-sys-color-on-surface) 38%, transparent);
    }
  }
}

.label {
  color: var(--md-sys-color-on-surface-variant);
}

.value {
  // Right-aligned: the unit stays next to the number, and the digits keep their place as the value changes
  :deep(.input) {
    color: var(--md-sys-color-on-surface);
    font: inherit;
    font-variant-numeric: tabular-nums;
    text-align: right;

    // Edited and not committed yet (NumberInput marks the input with an `input` attribute until Enter / blur): the
    // text takes the M3 custom color "edit" (orange, as in Ver2); the frame keeps its focus color
    &[input] {
      color: var(--md-custom-color-edit);
    }
  }

  :deep(.unit) {
    color: var(--md-sys-color-on-surface-variant);
  }

  // Widths fit the longest value of each field, in em so they follow the font size
  &.coord {
    width: 6.25em; // -180.00000
  }

  &.angle {
    width: 5em; // -180.00°
  }

  &.zoom {
    width: 3.25em; // 22.00
  }
}
</style>
