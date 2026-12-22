/**
 * Values of the forest that are tuned by eye, in one place: uniforms of the terrain shaders, so that the panel of
 * ?forest_dev=true (ForestDevPanel.vue) changes them while the view is drawn
 */
export const FOREST_TUNING = {
  /** Cards: luminance of their color from which bright greens are held down */
  knee: 0.18,
  /** Cards: share of the luminance above the knee that is left (1: not held down) */
  soft: 0.35,
  /** Cards: most shift toward yellow, in units of REAL_TREE_TINT */
  warm: 0.1,
  /** Closed canopy beyond the cards: its light (factor) */
  far: 0.66,
  /** Closed canopy beyond the cards: strength of the grain of its crowns (canopyCrowns.ts) */
  crowns: 1,
  /** Closed canopy beyond the cards: strength of the light green of the lit tips of the crowns */
  tips: 0.6,
}

export type ForestTuning = typeof FOREST_TUNING
export type ForestTuningKey = keyof ForestTuning

/** Uniform of each value */
export const FOREST_UNIFORMS = {
  knee: 'uCardKnee',
  soft: 'uCardKneeSlope',
  warm: 'uCardWarmMost',
  far: 'uCanopyFarLight',
  crowns: 'uCanopyCrownGrain',
  tips: 'uCanopyTips',
} as const satisfies Record<ForestTuningKey, string>

/** Ranges of the sliders of the panel: from, to, step */
export const FOREST_TUNING_RANGES: Record<ForestTuningKey, [number, number, number]> = {
  knee: [0.05, 0.5, 0.01],
  soft: [0, 1, 0.05],
  warm: [0, 0.6, 0.05],
  far: [0.4, 1.2, 0.01],
  crowns: [0, 2, 0.05],
  tips: [0, 2, 0.05],
}
