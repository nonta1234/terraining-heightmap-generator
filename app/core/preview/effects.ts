/**
 * Pipeline stages 2 (Blur / Sharpen, ADR 0019) and 3 (Noise, ADR 0020) on the GPU (ADR 0015 §1 / §3).
 * Same formulas as the CPU references app/core/effects/blurSharpen.ts and noise.ts.
 * Separable Gaussian passes into R32F render targets; the result replaces the height texture for the later stages.
 * - Blur:    B = mix(H, G_blur(H), amount)
 * - Sharpen: S = B + amount × (B − G_sharp(B))   (unsharp mask)
 * Radius R (m) is the reach of the kernel, truncated at 3σ: σ = R / 3 (user decision 2026-12-05, max 200 m).
 * Samples outside the proxy are clamped to the edge (the padding keeps the inner range exact).
 */
import {
  FloatType,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  PlaneGeometry,
  RedFormat,
  Scene,
  ShaderMaterial,
  WebGLRenderTarget,
  type Texture,
  type WebGLRenderer,
} from 'three'
import { NOISE_DEFAULTS, NOISE_LIMITS, SIMPLEX_SCALE, type NoiseParams } from '~/core/effects/noise'
import { MAX_TAPS, sigmaPx, tapsFor, type BlurSharpenParams } from '~/core/effects/blurSharpen'

export { EFFECT_MAX_RADIUS_M } from '~/core/effects/blurSharpen'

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

/** Full-screen quad vertex shader of the passes (also used by TerrainView's stage readback) */
export const vertexShader = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const gaussianShader = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uInput;
uniform float uSide;
uniform vec2 uDir;
uniform float uSigma;
uniform int uTaps;

float at(ivec2 p) {
  return texelFetch(uInput, clamp(p, ivec2(0), ivec2(int(uSide) - 1)), 0).r;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 d = ivec2(uDir);
  float inv = -0.5 / (uSigma * uSigma);
  float sum = at(p);
  float wsum = 1.0;
  for (int k = 1; k <= ${MAX_TAPS}; k++) {
    if (k > uTaps) break;
    float w = exp(float(k * k) * inv);
    sum += w * (at(p + d * k) + at(p - d * k));
    wsum += 2.0 * w;
  }
  gl_FragColor = vec4(sum / wsum, 0.0, 0.0, 1.0);
}
`

/**
 * uMode 0 (blur): mix(a, b, amount × α_below(a)); 1 (sharpen): a + amount × α_above(a) × (a − b).
 * α as Ver2 get_ul_alpha / get_ll_alpha (the comparisons come first, so fade = 0 is a step)
 */
const combineShader = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uA;
uniform sampler2D uB;
uniform float uAmount;
uniform int uMode;
uniform float uThreshold;
uniform float uFade;

float alphaBelow(float v) {
  if (v >= uThreshold) return 0.0;
  if (v <= uThreshold - uFade) return 1.0;
  return (uThreshold - v) / uFade;
}

float alphaAbove(float v) {
  if (v >= uThreshold + uFade) return 1.0;
  if (v <= uThreshold) return 0.0;
  return (v - uThreshold) / uFade;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float a = texelFetch(uA, p, 0).r;
  float b = texelFetch(uB, p, 0).r;
  float v = uMode == 0 ? mix(a, b, uAmount * alphaBelow(a)) : a + uAmount * alphaAbove(a) * (a - b);
  gl_FragColor = vec4(v, 0.0, 0.0, 1.0);
}
`

/**
 * Stage 3: Noise (ADR 0020), same formulas as app/core/effects/noise.ts.
 * Added on land samples only (water mask 0), limited by elevation (above the threshold) and slope (steeper than
 * the slope threshold; slope from central differences of the stage input), and faded in from the shoreline over
 * Shore fade m (shoreWeight in noise.ts; signed distance of the water polygons).
 */
const noiseShader = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uInput;
uniform sampler2D uMask;
uniform bool uHasMask;
uniform sampler2D uSdf;
uniform bool uHasSdf;
uniform float uShoreFade;
uniform float uSide;
uniform float uPadding;
uniform float uInner;
uniform float uSpacing;
uniform float uAmplitude;
uniform float uScale;
uniform int uOctaves;
uniform int uSeed;
uniform float uThreshold;
uniform float uFade;
uniform float uSlope;
uniform float uSlopeFade;

const float F2 = 0.36602540378443865;
const float G2 = 0.21132486540518713;
const float S = 0.7071067811865476;

uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

float corner(int ix, int iy, vec2 x, uint seed) {
  float t = 0.5 - dot(x, x);
  if (t <= 0.0) return 0.0;
  t *= t;
  uint h = pcg(uint(ix) ^ pcg(uint(iy) ^ pcg(seed))) & 7u;
  vec2 g = h == 0u ? vec2(1.0, 0.0) : h == 1u ? vec2(-1.0, 0.0) : h == 2u ? vec2(0.0, 1.0) : h == 3u ? vec2(0.0, -1.0)
    : h == 4u ? vec2(S, S) : h == 5u ? vec2(-S, S) : h == 6u ? vec2(S, -S) : vec2(-S, -S);
  return t * t * dot(g, x);
}

float simplex2(vec2 v, uint seed) {
  float sk = (v.x + v.y) * F2;
  float i = floor(v.x + sk);
  float j = floor(v.y + sk);
  float t = (i + j) * G2;
  vec2 x0 = vec2(v.x - i + t, v.y - j + t);
  int oi = x0.x > x0.y ? 1 : 0;
  int oj = 1 - oi;
  vec2 x1 = x0 - vec2(float(oi), float(oj)) + G2;
  vec2 x2 = x0 - 1.0 + 2.0 * G2;
  int ii = int(i);
  int jj = int(j);
  return ${SIMPLEX_SCALE.toFixed(4)} * (corner(ii, jj, x0, seed) + corner(ii + oi, jj + oj, x1, seed) + corner(ii + 1, jj + 1, x2, seed));
}

float fbm(vec2 m) {
  float sum = 0.0;
  float norm = 0.0;
  float amp = 1.0;
  float wavelength = uScale;
  for (int k = 0; k < ${NOISE_LIMITS.octaves}; k++) {
    if (k >= uOctaves) break;
    float fade = clamp((wavelength / uSpacing - 2.0) / 2.0, 0.0, 1.0);
    if (fade > 0.0) sum += amp * fade * simplex2(m / wavelength, uint(uSeed + k * 1013));
    norm += amp;
    amp *= 0.5;
    wavelength *= 0.5;
  }
  return norm > 0.0 ? sum / norm : 0.0;
}

float at(ivec2 p) {
  return texelFetch(uInput, clamp(p, ivec2(0), ivec2(int(uSide) - 1)), 0).r;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float h = at(p);
  float a = 1.0;
  if (uHasMask && int(texelFetch(uMask, p, 0).r * 255.0 + 0.5) != 0) a = 0.0; // land only
  if (uHasSdf && uShoreFade > 0.0) a *= smoothstep(0.0, uShoreFade, texelFetch(uSdf, p, 0).r);
  // Elevation: above the threshold (Ver2 get_ll_alpha)
  if (h >= uThreshold + uFade) a *= 1.0;
  else if (h <= uThreshold) a = 0.0;
  else a *= (h - uThreshold) / uFade;
  if (a > 0.0 && uSlope > 0.0) {
    float gx = (at(p + ivec2(1, 0)) - at(p - ivec2(1, 0))) / (2.0 * uSpacing);
    float gy = (at(p + ivec2(0, 1)) - at(p - ivec2(0, 1))) / (2.0 * uSpacing);
    float deg = degrees(atan(length(vec2(gx, gy))));
    if (deg >= uSlope + uSlopeFade) a *= 1.0;
    else if (deg <= uSlope) a = 0.0;
    else a *= (deg - uSlope) / uSlopeFade;
  }
  float v = h;
  if (a > 0.0) {
    float half_ = (uInner - 1.0) / 2.0;
    vec2 m = (vec2(p) - uPadding - half_) * uSpacing;
    v += uAmplitude * a * fbm(m);
  }
  gl_FragColor = vec4(v, 0.0, 0.0, 1.0);
}
`

/** out = a + b (stage 4: erosion delta on top of the stage input) */
const addShader = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uA;
uniform sampler2D uB;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  gl_FragColor = vec4(texelFetch(uA, p, 0).r + texelFetch(uB, p, 0).r, 0.0, 0.0, 1.0);
}
`

/** Copy into an RGBA32F target for reading back (RGBA / FLOAT is the readable format of float targets) */
const copyShader = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uA;
void main() {
  gl_FragColor = vec4(texelFetch(uA, ivec2(gl_FragCoord.xy), 0).r, 0.0, 0.0, 1.0);
}
`

export class EffectPipeline {
  private scene = new Scene()
  private camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private quad: Mesh
  private gaussian: ShaderMaterial
  private combine: ShaderMaterial
  private noise: ShaderMaterial
  private add: ShaderMaterial
  private copy: ShaderMaterial
  private targets: WebGLRenderTarget[] = []
  private side = 0

  constructor(private renderer: WebGLRenderer) {
    this.gaussian = new ShaderMaterial({
      vertexShader,
      fragmentShader: gaussianShader,
      uniforms: { uInput: { value: null }, uSide: { value: 1 }, uDir: { value: [1, 0] }, uSigma: { value: 1 }, uTaps: { value: 1 } },
      depthTest: false,
      depthWrite: false,
    })
    this.combine = new ShaderMaterial({
      vertexShader,
      fragmentShader: combineShader,
      uniforms: { uA: { value: null }, uB: { value: null }, uAmount: { value: 0 }, uMode: { value: 0 }, uThreshold: { value: 0 }, uFade: { value: 0 } },
      depthTest: false,
      depthWrite: false,
    })
    this.noise = new ShaderMaterial({
      vertexShader,
      fragmentShader: noiseShader,
      uniforms: {
        uInput: { value: null },
        uMask: { value: null },
        uHasMask: { value: false },
        uSdf: { value: null },
        uHasSdf: { value: false },
        uShoreFade: { value: 0 },
        uSide: { value: 1 },
        uPadding: { value: 0 },
        uInner: { value: 1 },
        uSpacing: { value: 1 },
        uAmplitude: { value: 0 },
        uScale: { value: 1 },
        uOctaves: { value: 1 },
        uSeed: { value: 0 },
        uThreshold: { value: 0 },
        uFade: { value: 0 },
        uSlope: { value: 0 },
        uSlopeFade: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
    })
    this.add = new ShaderMaterial({ vertexShader, fragmentShader: addShader, uniforms: { uA: { value: null }, uB: { value: null } }, depthTest: false, depthWrite: false })
    this.copy = new ShaderMaterial({ vertexShader, fragmentShader: copyShader, uniforms: { uA: { value: null } }, depthTest: false, depthWrite: false })
    this.quad = new Mesh(new PlaneGeometry(2, 2), this.gaussian)
    this.quad.frustumCulled = false
    this.scene.add(this.quad)
  }

  /** Whether float render targets are available (WebGL2 EXT_color_buffer_float) */
  public get supported() {
    return this.renderer.extensions.has('EXT_color_buffer_float')
  }

  /**
   * Run the stage. Returns the texture for the later stages: the source itself when nothing is enabled.
   * spacing: sample spacing (m) of the grid
   */
  public run(source: Texture, grid: { side: number, padding: number, n: number, spacing: number }, params: EffectParams, water: { mask: Texture, sdf: Texture } | null, erosionDelta: Texture | null = null): Texture {
    const { side, spacing } = grid
    const blur = params.blur.enabled && params.blur.amount > 0 ? sigmaPx(params.blur.radius, spacing) : 0
    const sharpen = params.sharpen.enabled && params.sharpen.amount > 0 ? sigmaPx(params.sharpen.radius, spacing) : 0
    const noise = params.noise.enabled && params.noise.amplitude > 0
    if (blur <= 0 && sharpen <= 0 && !noise && !erosionDelta) return source
    if (!this.supported) throw new Error('This device cannot render float textures, so Blur / Sharpen cannot be previewed.')
    this.ensureTargets(side)
    const [t0, t1, t2, t3] = this.targets as [WebGLRenderTarget, WebGLRenderTarget, WebGLRenderTarget, WebGLRenderTarget]
    const previous = this.renderer.getRenderTarget()
    let current: Texture = source
    if (blur > 0) {
      this.gauss(current, t0, [1, 0], blur, side)
      this.gauss(t0.texture, t1, [0, 1], blur, side)
      this.mix(current, t1.texture, params.blur, 0, t2)
      current = t2.texture
    }
    if (sharpen > 0) {
      this.gauss(current, t0, [1, 0], sharpen, side)
      this.gauss(t0.texture, t1, [0, 1], sharpen, side)
      const out = current === t2.texture ? t3 : t2
      this.mix(current, t1.texture, params.sharpen, 1, out)
      current = out.texture
    }
    if (noise) {
      const out = current === t2.texture ? t3 : t2
      this.applyNoise(current, water, grid, params.noise, out)
      current = out.texture
    }
    if (erosionDelta) {
      const out = current === t2.texture ? t3 : t2
      const u = this.add.uniforms
      u.uA!.value = current
      u.uB!.value = erosionDelta
      this.quad.material = this.add
      this.renderer.setRenderTarget(out)
      this.renderer.render(this.scene, this.camera)
      current = out.texture
    }
    this.renderer.setRenderTarget(previous)
    return current
  }

  private gauss(input: Texture, target: WebGLRenderTarget, dir: [number, number], sigma: number, side: number) {
    const u = this.gaussian.uniforms
    u.uInput!.value = input
    u.uSide!.value = side
    u.uDir!.value = dir
    u.uSigma!.value = sigma
    u.uTaps!.value = tapsFor(sigma)
    this.quad.material = this.gaussian
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.scene, this.camera)
  }

  private mix(a: Texture, b: Texture, p: BlurSharpenParams, mode: number, target: WebGLRenderTarget) {
    const u = this.combine.uniforms
    u.uA!.value = a
    u.uB!.value = b
    u.uAmount!.value = p.amount / 100
    u.uMode!.value = mode
    u.uThreshold!.value = p.threshold
    u.uFade!.value = Math.max(p.fade, 0)
    this.quad.material = this.combine
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.scene, this.camera)
  }

  private applyNoise(input: Texture, water: { mask: Texture, sdf: Texture } | null, grid: { side: number, padding: number, n: number, spacing: number }, p: NoiseParams, target: WebGLRenderTarget) {
    const u = this.noise.uniforms
    u.uInput!.value = input
    u.uMask!.value = water?.mask ?? input
    u.uHasMask!.value = !!water
    u.uSdf!.value = water?.sdf ?? input
    u.uHasSdf!.value = !!water
    u.uShoreFade!.value = Math.max(p.shoreFade, 0)
    u.uSide!.value = grid.side
    u.uPadding!.value = grid.padding
    u.uInner!.value = grid.n
    u.uSpacing!.value = grid.spacing
    u.uAmplitude!.value = p.amplitude
    u.uScale!.value = p.scale
    u.uOctaves!.value = p.octaves
    u.uSeed!.value = p.seed
    u.uThreshold!.value = p.threshold
    u.uFade!.value = Math.max(p.fade, 0)
    u.uSlope!.value = p.slope
    u.uSlopeFade!.value = Math.max(p.slopeFade, 0)
    this.quad.material = this.noise
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.scene, this.camera)
  }

  /** Read a single-channel float texture (side²) back to the CPU */
  public readback(texture: Texture, side: number): Float32Array {
    this.copy.uniforms.uA!.value = texture
    return this.renderAndRead(this.copy, side)
  }

  /** Render a material that writes vec4(v, 0, 0, 1) over the side² grid and read v back */
  public renderAndRead(material: ShaderMaterial, side: number): Float32Array {
    if (!this.supported) throw new Error('This device cannot read float textures back.')
    const target = new WebGLRenderTarget(side, side, {
      type: FloatType,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      depthBuffer: false,
      generateMipmaps: false,
    })
    const previous = this.renderer.getRenderTarget()
    try {
      this.quad.material = material
      this.renderer.setRenderTarget(target)
      this.renderer.render(this.scene, this.camera)
      const rgba = new Float32Array(side * side * 4)
      this.renderer.readRenderTargetPixels(target, 0, 0, side, side, rgba)
      const out = new Float32Array(side * side)
      for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4]!
      return out
    } finally {
      this.renderer.setRenderTarget(previous)
      target.dispose()
    }
  }

  private ensureTargets(side: number) {
    if (this.side === side && this.targets.length === 4) return
    for (const t of this.targets) t.dispose()
    this.targets = Array.from({ length: 4 }, () => new WebGLRenderTarget(side, side, {
      type: FloatType,
      format: RedFormat,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      depthBuffer: false,
      generateMipmaps: false,
    }))
    this.side = side
  }

  public dispose() {
    for (const t of this.targets) t.dispose()
    this.targets = []
    this.gaussian.dispose()
    this.combine.dispose()
    this.noise.dispose()
    this.add.dispose()
    this.copy.dispose()
    this.quad.geometry.dispose()
  }
}

/** σ in samples for a radius (reach, m) truncated at 3σ */
