/**
 * Pipeline stage 2: Blur / Sharpen (ADR 0019): parameters and shared helpers. The stage runs in the preview shaders
 * (app/core/preview/effectPasses.ts) and in wasm/pipeline_lib/src/blur.rs with the same formulas:
 * - Blur:    B = mix(H, G_blur(H), amount × α_below(H))
 * - Sharpen: S = B + amount × α_above(B) × (B − G_sharp(B))   (unsharp mask)
 * G is a separable Gaussian (horizontal pass, then vertical), σ = R / 3 with R the reach (m), taps on each side
 * ceil(3σ) up to MAX_TAPS, weights normalized, samples outside the grid clamped to the edge. Every pass is stored as
 * f32 (the GPU renders into R32F targets).
 */

/** Upper limit of the radius (m) of Blur and of Sharpen (user decision 2026-12-05: 200 m) */
export const EFFECT_MAX_RADIUS_M = 200
/** Maximum taps on each side of a pass (GLSL loops need a constant bound) */
export const MAX_TAPS = 256

export interface BlurSharpenParams {
  enabled: boolean
  /** % (Blur 0–100, Sharpen 0–200) */
  amount: number
  /** Reach of the kernel (m) */
  radius: number
  /** Elevation limit (m): Blur applies below it, Sharpen above it (Ver2 get_ul_alpha / get_ll_alpha) */
  threshold: number
  fade: number
}

/** σ in samples for a radius (m) */
export const sigmaPx = (radiusM: number, spacing: number) => Math.min(radiusM, EFFECT_MAX_RADIUS_M) / 3 / spacing

export const tapsFor = (sigma: number) => Math.min(Math.ceil(3 * sigma), MAX_TAPS)
