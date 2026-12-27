/**
 * Parameters of pipeline stages 2 (Blur / Sharpen, ADR 0019) and 3 (Noise, ADR 0020): types, defaults and input
 * ranges. Apart from the GPU passes (core/preview/effectPasses.ts) so that the settings, the project file and the panels
 * can use them without loading Three.js.
 */
import { NOISE_DEFAULTS } from '~/core/effects/noise'
import { SLOPE_LIMIT_ALL } from '~/core/effects/slopeLimit'
import type { EffectParams } from '~/types/effects'

export const EFFECT_DEFAULTS: EffectParams = {
  // Thresholds and fades: user decision 2026-12-07 (blur under 500 m, sharpen above 1000 m, 100 m fades)
  blur: { enabled: false, amount: 100, radius: 30, threshold: 500, fade: 100, slopeLimit: SLOPE_LIMIT_ALL.blur },
  sharpen: { enabled: false, amount: 100, radius: 30, threshold: 1000, fade: 100, slopeLimit: SLOPE_LIMIT_ALL.sharpen },
  noise: NOISE_DEFAULTS,
}
/** Input ranges (m), as Ver2 */
export const EFFECT_THRESHOLD_LIMIT = 10000
export const EFFECT_FADE_LIMIT = 1000
/** Upper limit of Amount (%) */
export const EFFECT_AMOUNT_LIMIT = { blur: 100, sharpen: 200 } as const
