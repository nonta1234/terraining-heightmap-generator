// Preview colors (ADR 0008), apart from TerrainView so that the settings can use them without loading Three.js

/** Color ramp stops: position 0..1 of the color range and #rrggbb */
export type ColorStops = readonly (readonly [number, string])[]

/** Water display defaults: deep water color and opacity, as on satellite images (user decision 2026-12-09) */
export const WATER_DEFAULT = { color: '#0b2545', opacity: 0.5 } as const

export const COLOR_PRESETS = {
  grayscale: [[0, '#000000'], [1, '#ffffff']],
  hypsometric: [[0, '#3f7f4f'], [0.25, '#a8c27a'], [0.5, '#e8d58c'], [0.75, '#a07a52'], [1, '#f4f1ec']],
} as const satisfies Record<string, ColorStops>
