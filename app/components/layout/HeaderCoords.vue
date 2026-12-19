<script setup lang="ts">
// Header fields next to the brand. Two roots, one per pair, so the header can wrap them separately on narrow windows.
// Map tab: the area center, the grid rotation and the map zoom, editable. Typed values apply on Enter / blur
// (NumberInput), as in the Ver2 info panel: the center and the rotation redraw the grid (the center also pans the map
// there), the zoom zooms the map. Dragging or zooming the map updates the fields. Longitude first, as in Ver2.
// Modify and Download (the preview viewport): the center and rotation the last Preview fetched, read-only, and in place
// of the zoom the highest and lowest final height of the area (padding excluded), with the water depths, the area
// correction and the land offset applied (user decision 2026-12-07).
// On both, a button copies a link to the area they show
import { AREA_MAX_LAT } from '~/utils/const'

const mapbox = useMapbox()
const area = useArea()
const mapView = useMapView()
const { viewport } = useTab()
const session = usePreviewSession()
const onMap = computed(() => viewport.value === 'map')

const onLngLatChange = () => {
  setGrid([area.lng, area.lat], true)
}

const onAngleChange = () => {
  setGrid([area.lng, area.lat], false)
}

const onZoomChange = () => {
  mapbox.value.map?.zoomTo(mapView.zoom)
}

const NONE = '—'
// The area in the viewport (a running Preview's once its terrain is shown)
const snap = computed(() => session.shownSnapshot.value)
const fetched = computed(() => ({
  lng: snap.value ? snap.value.lng.toFixed(5) : NONE,
  lat: snap.value ? snap.value.lat.toFixed(5) : NONE,
  angle: snap.value ? snap.value.angle.toFixed(2) : NONE,
}))
const range = computed(() => {
  const r = session.heightRange.value
  return r ? { max: r.max.toFixed(1), min: r.min.toFixed(1) } : { max: NONE, min: NONE }
})
</script>

<template>
  <template v-if="onMap">
  <div class="header-coords" role="group" aria-label="Area center">
    <label class="field">
      <span class="label">Lng</span>
      <NumberInput
        v-model="area.lng"
        class="value coord"
        :max="180"
        :min="-180"
        :step="0.00001"
        aria-label="Longitude"
        @change="onLngLatChange"
      />
    </label>
    <label class="field">
      <span class="label">Lat</span>
      <NumberInput
        v-model="area.lat"
        class="value coord"
        :max="AREA_MAX_LAT"
        :min="-AREA_MAX_LAT"
        :step="0.00001"
        aria-label="Latitude"
        @change="onLngLatChange"
      />
    </label>
  </div>
  <div class="header-coords" role="group" aria-label="Rotation and zoom">
    <label class="field">
      <span class="label">Rotation</span>
      <NumberInput
        v-model="area.angle"
        class="value angle"
        :max="180"
        :min="-180"
        :step="0.01"
        unit="°"
        aria-label="Rotation"
        @change="onAngleChange"
      />
    </label>
    <label class="field">
      <span class="label">Zoom</span>
      <NumberInput
        v-model="mapView.zoom"
        class="value zoom"
        :max="22"
        :min="0"
        :step="0.01"
        aria-label="Zoom"
        @change="onZoomChange"
      />
    </label>
    <CopyLinkButton :area="area" />
  </div>
  </template>

  <!-- Preview tabs: what the last Preview fetched, read-only -->
  <template v-else>
    <div class="header-coords" role="group" aria-label="Fetched area center">
      <div class="field readonly">
        <span class="label">Lng</span>
        <span class="value coord" aria-label="Longitude">{{ fetched.lng }}</span>
      </div>
      <div class="field readonly">
        <span class="label">Lat</span>
        <span class="value coord" aria-label="Latitude">{{ fetched.lat }}</span>
      </div>
    </div>
    <div class="header-coords" role="group" aria-label="Fetched rotation and height range">
      <div class="field readonly">
        <span class="label">Rotation</span>
        <span class="value angle" aria-label="Rotation">{{ fetched.angle }}<span v-if="snap" class="unit">°</span></span>
      </div>
      <div class="field readonly" title="Highest final height in the area (water depths, correction and land offset included)">
        <span class="label">Max</span>
        <span class="value height" aria-label="Highest height">{{ range.max }}<span v-if="session.heightRange.value" class="unit">m</span></span>
      </div>
      <div class="field readonly" title="Lowest final height in the area (water depths, correction and land offset included)">
        <span class="label">Min</span>
        <span class="value height" aria-label="Lowest height">{{ range.min }}<span v-if="session.heightRange.value" class="unit">m</span></span>
      </div>
      <CopyLinkButton :area="snap" />
    </div>
  </template>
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

  // Read-only values of the last Preview: same frame, no edit cursor
  &.readonly {
    cursor: default;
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

  // A quarter space between the number and the unit, in the inputs and the read-only values alike
  :deep(.unit) {
    margin-left: .25em;
    color: var(--md-sys-color-on-surface-variant);
  }

  // Read-only values (spans): the same look as the inputs, the unit a quarter space after the number
  &:is(span) {
    display: inline-block;
    color: var(--md-sys-color-on-surface);
    font-variant-numeric: tabular-nums;
    text-align: right;
    white-space: nowrap;
  }

  // Widths fit the longest value of each field, in em so they follow the font size
  &.coord {
    width: 6.25em; // -180.00000
  }

  &.angle {
    width: 5.25em; // -180.00 °
  }

  &.zoom {
    width: 3.25em; // 22.00
  }

  &.height {
    width: 5.5em; // -10000.0 m
  }
}
</style>
