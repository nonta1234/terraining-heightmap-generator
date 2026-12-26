/**
 * Values of the forest that are tuned by eye, in one place: uniforms of the terrain shaders, so that the panel of
 * ?forest_dev=true (ForestDevPanel.vue) changes them while the view is drawn
 */
export const FOREST_TUNING = {
  /** LOD: size (px) below which a card is one impostor turned toward the camera instead of planes fixed on the ground */
  impostorPx: 80,
  /** LOD: size (px) below which fewer and larger cards stand (cardThinning.ts) */
  minPx: 36,
  /** Cards: luminance of their color from which bright greens are held down */
  knee: 0.18,
  /** Cards: share of the luminance above the knee that is left (1: not held down) */
  soft: 0.35,
  /** Cards: saturation of their color (1: as the pictures and tints make it) */
  sat: 1,
  /** Shade of the trees on the ground, the light around held off at their foot: how dark there (0: none) */
  shadow: 0.4,
  /** Shade: how much less of it inside a closed canopy (1: none there) */
  shadowInside: 0.1,
}

/**
 * The canopy drawn on the ground in 2D, which has no cards (3D has the cards alone at every distance, user 2026-12-25/26)
 */
export const CANOPY_2D = {
  /** Its light (factor) */
  light: 0.66,
  /** Strength of the grain of its crowns (canopyCrowns.ts) */
  crowns: 1,
  /** Strength of the light green of the lit tips of the crowns */
  tips: 0.6,
}

export type ForestTuning = typeof FOREST_TUNING
export type ForestTuningKey = keyof ForestTuning

/** Uniform of each value */
export const FOREST_UNIFORMS = {
  impostorPx: 'uCardImpostorPx',
  minPx: 'uCardMinPx',
  knee: 'uCardKnee',
  soft: 'uCardKneeSlope',
  sat: 'uCardSaturation',
  shadow: 'uTreeShadow',
  shadowInside: 'uTreeShadowInside',
} as const satisfies Record<ForestTuningKey, string>

/** Share at which the height above the trees counts in the distance their range is measured in (reachAway in shaders.ts) */
export const REACH_HEIGHT_SHARE = 0.5

/**
 * Share of the range of the models (before the cards are loaded) from which they end, each at a random point up to all
 * of it. The cards have no range: they stand over the whole area, fewer by their size on the screen (cardThinning.ts)
 */
export const MODEL_REACH_MIN_SHARE = 0.5
/** Most cells of the trees one by one, and of each shape of clump, listed for the cards (the rest is left out) */
export const CARD_CELLS_MOST = 300000
export const CLUMP_CELLS_MOST = 60000

/** Name and meaning of each value in the panel */
export const FOREST_TUNING_LABELS: Record<ForestTuningKey, [string, string]> = {
  impostorPx: ['Impostor px', 'Size on the screen below which a card is one impostor turned toward the camera'],
  minPx: ['Thin px', 'Size on the screen below which fewer and larger cards stand'],
  knee: ['Knee', 'Luminance of the color of the cards from which bright greens are held down'],
  soft: ['Above knee', 'Share of the luminance above the knee that is left (1: not held down)'],
  sat: ['Saturation', 'Saturation of the color of the cards (1: as the pictures make it)'],
  shadow: ['Shade', 'How dark the ground is at the foot of a tree, from the light around it (0: no shade)'],
  shadowInside: ['Shade inside', 'How much less shade there is inside a closed canopy (1: none there)'],
}

/** Ranges of the sliders of the panel: from, to, step */
export const FOREST_TUNING_RANGES: Record<ForestTuningKey, [number, number, number]> = {
  impostorPx: [0, 200, 1],
  minPx: [2, 64, 1],
  knee: [0.05, 0.5, 0.01],
  soft: [0, 1, 0.05],
  sat: [0, 1.5, 0.05],
  shadow: [0, 1, 0.05],
  shadowInside: [0, 1, 0.05],
}
