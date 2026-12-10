/**
 * Pipeline stage 2: Blur / Sharpen (ADR 0019). Reference implementation on the CPU; the preview shaders in
 * app/core/preview/effectPasses.ts and wasm/pipeline_lib/src/blur.rs follow the same formulas.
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

/** One Gaussian pass along x (dx = 1) or y (dx = 0) */
export const gaussianPass = (input: Float32Array, side: number, alongX: boolean, sigma: number): Float32Array => {
  const out = new Float32Array(input.length)
  const taps = tapsFor(sigma)
  const inv = -0.5 / (sigma * sigma)
  const weights = new Float64Array(taps + 1)
  let wsum = 1
  for (let k = 1; k <= taps; k++) {
    weights[k] = Math.exp(k * k * inv)
    wsum += 2 * weights[k]!
  }
  const last = side - 1
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      let sum: number = input[y * side + x]!
      for (let k = 1; k <= taps; k++) {
        const a = alongX ? input[y * side + Math.min(x + k, last)]! : input[Math.min(y + k, last) * side + x]!
        const b = alongX ? input[y * side + Math.max(x - k, 0)]! : input[Math.max(y - k, 0) * side + x]!
        sum += weights[k]! * (a + b)
      }
      out[y * side + x] = sum / wsum
    }
  }
  return out
}

export const alphaBelow = (v: number, threshold: number, fade: number) => {
  if (v >= threshold) return 0
  if (v <= threshold - fade) return 1
  return (threshold - v) / fade
}

export const alphaAbove = (v: number, threshold: number, fade: number) => {
  if (v >= threshold + fade) return 1
  if (v <= threshold) return 0
  return (v - threshold) / fade
}

/** mode 0 (blur): mix(a, b, amount × α_below(a)); 1 (sharpen): a + amount × α_above(a) × (a − b) */
export const combine = (a: Float32Array, b: Float32Array, mode: 0 | 1, p: BlurSharpenParams): Float32Array => {
  const out = new Float32Array(a.length)
  const amount = p.amount / 100
  const fade = Math.max(p.fade, 0)
  for (let i = 0; i < a.length; i++) {
    const av = a[i]!
    const bv = b[i]!
    if (mode === 0) {
      const t = amount * alphaBelow(av, p.threshold, fade)
      out[i] = av * (1 - t) + bv * t
    } else {
      out[i] = av + amount * alphaAbove(av, p.threshold, fade) * (av - bv)
    }
  }
  return out
}

/** The whole stage: Blur, then Sharpen on the blurred result. Returns the input itself when nothing applies */
export const applyBlurSharpen = (input: Float32Array, side: number, spacing: number, blur: BlurSharpenParams, sharpen: BlurSharpenParams): Float32Array => {
  let current = input
  for (const [p, mode] of [[blur, 0], [sharpen, 1]] as const) {
    if (!p.enabled || p.amount <= 0) continue
    const sigma = sigmaPx(p.radius, spacing)
    if (sigma <= 0) continue
    const g = gaussianPass(gaussianPass(current, side, true, sigma), side, false, sigma)
    current = combine(current, g, mode, p)
  }
  return current
}
