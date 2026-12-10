/**
 * Parameters of pipeline stages 2 (Blur / Sharpen, ADR 0019) and 3 (Noise, ADR 0020): types, defaults and input
 * ranges. Apart from the GPU passes (core/preview/effectPasses.ts) so that the settings, the project file and the panels
 * can use them without loading Three.js.
 */
import { NOISE_DEFAULTS, type NoiseParams } from '~/core/effects/noise'
import type { BlurSharpenParams } from '~/core/effects/blurSharpen'

/**
 * threshold / fade (m) limit the stage by elevation, as Ver2 (smthThres / smthFade, shrpThres / shrpFade):
 * Blur applies below the threshold (full at threshold − fade or lower, none at the threshold or higher),
 * Sharpen above it (none at the threshold or lower, full at threshold + fade or higher).
 * The defaults (−10000 / +10000 m) are impossible elevations, so the stage acts nowhere until a threshold is set
 * (user's design, confirmed 2026-12-05).
 */
export interface EffectParams {
  blur: BlurSharpenParams
  sharpen: BlurSharpenParams
  /** Stage 3 (ADR 0020) */
  noise: NoiseParams
}

export const EFFECT_DEFAULTS: EffectParams = {
  // Thresholds and fades: user decision 2026-12-07 (blur under 500 m, sharpen above 1000 m, 100 m fades)
  blur: { enabled: false, amount: 100, radius: 30, threshold: 500, fade: 100 },
  sharpen: { enabled: false, amount: 100, radius: 30, threshold: 1000, fade: 100 },
  noise: NOISE_DEFAULTS,
}
/** Input ranges (m), as Ver2 */
export const EFFECT_THRESHOLD_LIMIT = 10000
export const EFFECT_FADE_LIMIT = 1000
