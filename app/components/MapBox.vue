<script setup lang="ts">
import { mountMap } from '~/composables/map/instance'

// The map of the Map tab (composables/map/): the area frame (blue frame, handle marks, dashed playable area) over
// transparent hit areas, and the bottom-right toolbar styled below
const device = useDevice()

onMounted(() => mountMap(device))
</script>

<template>
  <div id="map" :class="{ phone: device.isMobile }"></div>
  <slot />
</template>

<style lang="scss" scoped>
// The toolbar as a row along the bottom (M3 horizontal toolbar), the attribution after it; the rounded ends and dividers
// turn with it
@mixin toolbar-row {
  :deep(.mapboxgl-ctrl-bottom-right) {
    display: flex;
    align-items: center;
    gap: .5rem;
  }

  :deep(.mapboxgl-ctrl-group) {
    display: flex;
    align-items: center;
    padding: 4px 2px;
  }

  :deep(.mapboxgl-ctrl-bottom-right > .mapboxgl-ctrl-group:first-child) {
    padding: 4px 2px 4px 8px;
    border-radius: 9999px 0 0 9999px;
  }

  :deep(.mapboxgl-ctrl-group:has(+ .mapboxgl-ctrl-attrib)) {
    margin-bottom: 0;
    padding: 4px 8px 4px 2px;
    border-radius: 0 9999px 9999px 0;
  }

  :deep(.mapboxgl-ctrl-bottom-right > .mapboxgl-ctrl-group + .mapboxgl-ctrl-group) {
    margin-left: -.5rem;
  }

  :deep(.mapboxgl-ctrl-group:has(.mapboxgl-ctrl-zoom-in)),
  :deep(.mapboxgl-ctrl-group:has(button[aria-label="Reset grid direction"])),
  :deep(.mapboxgl-ctrl-group:has(.select-menu)) {
    &::before {
      width: 1px;
      height: 24px;
      margin: 0 4px 0 2px;
    }
  }

  // On a wider map the attribution is written out (mapbox-gl: over 640 px): under the row, or it would push it aside
  @container (min-width: 641px) {
    :deep(.mapboxgl-ctrl-bottom-right) {
      padding-bottom: 2rem;
    }

    :deep(.mapboxgl-ctrl-bottom-right > .mapboxgl-ctrl-attrib) {
      position: absolute;
      right: 0;
      bottom: 0;
      width: max-content;
      max-width: calc(100cqw - 1.5rem);
    }
  }

  // Room for its second line
  @container (min-width: 641px) and (max-width: 720px) {
    :deep(.mapboxgl-ctrl-bottom-right) {
      padding-bottom: 3.25rem;
    }
  }
}

#map {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 100%;

  :deep(.mapboxgl-ctrl) {
    margin-top: 0;
    margin-bottom: 0;
  }

  // The map controls as an M3 vertical toolbar (user decision 2026-12-07): one surface-container pill of standard
  // icon buttons (40px, icons on-surface-variant), dividers between the kinds (home | zoom and compass | grid direction
  // | style and hillshade). The control icons carry a fill attribute and the zoom / compass icons are background images:
  // CSS fill beats the attribute, and the images become masks
  :deep(.mapboxgl-ctrl-bottom-right) {
    margin: 0 .75rem .75rem 0;
  }

  // The pill: every control group on the same surface, rounded at both ends (the attribution below stays outside)
  :deep(.mapboxgl-ctrl-group) {
    margin: 0;
    padding: 2px 4px;
    border-radius: 0;
    background: var(--md-sys-color-surface-container);
    box-shadow: none;
  }

  :deep(.mapboxgl-ctrl-bottom-right > .mapboxgl-ctrl-group:first-child) {
    // 4px more at both ends of the pill (user decision 2026-12-07)
    padding-top: 8px;
    border-radius: 9999px 9999px 0 0;
  }

  :deep(.mapboxgl-ctrl-group:has(+ .mapboxgl-ctrl-attrib)) {
    margin-bottom: .75rem;
    padding-bottom: 8px;
    border-radius: 0 0 9999px 9999px;
    box-shadow: 0 2px 6px 2px rgb(0 0 0 / 15%);
  }

  // The " | " between the sources' attributions is text outside the links: it would inherit the app's light text color
  // and vanish on the attribution's white background, so it takes the links' color (mapbox-gl.css)
  :deep(.mapboxgl-ctrl-attrib) {
    color: rgb(0 0 0 / 75%);
  }

  // Phones: no zoom buttons, the map zooms by pinching (user decision 2026-12-08). By the device, not by the window: a small
  // window on a computer keeps them (user decision 2026-12-20)
  &.phone {
    :deep(.mapboxgl-ctrl-zoom-in),
    :deep(.mapboxgl-ctrl-zoom-out) {
      display: none !important;
    }
  }

  // M3 divider (outline-variant) before each kind after the first
  :deep(.mapboxgl-ctrl-group:has(.mapboxgl-ctrl-zoom-in)),
  :deep(.mapboxgl-ctrl-group:has(button[aria-label="Reset grid direction"])),
  :deep(.mapboxgl-ctrl-group:has(.select-menu)) {
    &::before {
      content: "";
      display: block;
      height: 1px;
      margin: 2px 6px 4px;
      background: var(--md-sys-color-outline-variant);
    }
  }

  :deep(.mapboxgl-ctrl-group) {
    // .native-icon: the icon over the phone's native style select (SelectMenu)
    button, .select-menu-box.has-icon, .native-icon {
      -webkit-appearance: none;
      -moz-appearance: none;
      appearance: none;
      outline: none;
      overflow: hidden;
      text-align: center;
      display: grid;
      place-items: center;
      width: 40px;
      height: 40px;
      margin: 0;
      padding: 0 !important;
      border: none;
      border-radius: 9999px;
      color: var(--md-sys-color-on-surface-variant);
      background: transparent;
      background-color: transparent !important;
      box-shadow: none;
      backdrop-filter: none;
      -webkit-backdrop-filter: none;

      // M3 state layer: on-surface 8% on hover
      &:hover {
        border: none;
        background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent) !important;
        box-shadow: none;
      }

      &:focus-visible {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: -2px;
      }

      svg {
        margin: 0;
        width: 20px;
        height: 20px;
        fill: currentColor;
      }

      // Hillshade switched off (HillshadeButton dims its icon with this fill): M3 disabled-like 38%
      svg[fill="#86888A"] {
        opacity: .38;
      }
    }

    .select-menu {
      width: 40px;
      height: 40px;
      margin: 0;
    }

    .select-menu-icon, .select-menu-icon:hover, .select-menu-icon:active, .select-menu-icon:focus {
      display: grid;
      place-items: center;
      color: inherit !important;

      svg {
        margin: 0;
      }
    }

    .mapboxgl-ctrl-icon {
      width: 20px;
      height: 20px;
      background: currentColor;
      mask: center / 29px 29px no-repeat;
    }

    .mapboxgl-ctrl-zoom-in .mapboxgl-ctrl-icon {
      mask-image: url("../assets/svg/zoomin.svg");
    }

    .mapboxgl-ctrl-zoom-out .mapboxgl-ctrl-icon {
      mask-image: url("../assets/svg/zoomout.svg");
    }

    .mapboxgl-ctrl-compass .mapboxgl-ctrl-icon {
      mask-image: url("../assets/svg/compass.svg");
    }
  }

  // The stage (MapViewport.vue) is lower than the toolbar with its margins; without the zoom buttons it is shorter
  &.phone {
    @container (max-height: 345px) {
      @include toolbar-row;
    }
  }

  &:not(.phone) {
    @container (max-height: 400px) and (min-width: 357px) {
      @include toolbar-row;
    }

    // Too narrow for the row as well: the column stays, with the attribution beside it
    @container (max-height: 400px) and (max-width: 356.98px) {
      :deep(.mapboxgl-ctrl-group:has(+ .mapboxgl-ctrl-attrib)) {
        margin-bottom: 0;
      }

      :deep(.mapboxgl-ctrl-bottom-right > .mapboxgl-ctrl-attrib) {
        position: absolute;
        right: calc(48px + .5rem);
        bottom: 0;
      }
    }
  }
}
</style>
