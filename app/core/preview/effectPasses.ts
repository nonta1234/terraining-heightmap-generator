/**
 * Pipeline stages 2 (Blur / Sharpen, ADR 0019) and 3 (Noise, ADR 0020) on the GPU (ADR 0015 §1 / §3).
 * Same formulas as wasm/pipeline_lib (blur.rs, noise.rs); parameters and shared helpers in app/core/effects.
 * Separable Gaussian passes into R32F render targets; the result replaces the height texture for the later stages.
 * - Blur:    B = mix(H, G_blur(H), amount)
 * - Sharpen: S = B + amount × (B − G_sharp(B))   (unsharp mask)
 * Slope limits (ADR 0027, method: app/core/effects/slopeLimit.ts): Blur becomes a diffusion inside the gentle land,
 * Sharpen works on the steep land only.
 * Radius R (m) is the reach of the kernel, truncated at 3σ: σ = R / 3 (user decision 2026-12-05, max 200 m).
 * Samples outside the grid are clamped to the edge (the padding keeps the inner range exact).
 */
import {
  FloatType,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
  type Texture,
  type WebGLRenderer,
} from 'three'
import { createFloatTarget } from './textures'
import { WATER_TYPES } from './seaReach'
import { NOISE_LIMITS, SIMPLEX_SCALE } from '~/core/effects/noise'
import { MAX_TAPS, sigmaPx, tapsFor } from '~/core/effects/blurSharpen'
import { blurLimited, FINE_BLUR_M, FINE_REACH_M, sharpenLimited, SLOPE_FADE, spreadStages, WIDE_REACH_M } from '~/core/effects/slopeLimit'
import { sameSize } from '~/utils/areaShape'
import type { BlurSharpenParams, EffectParams, NoiseParams } from '~/types/effects'
import type { RasterSize, SampleGrid } from '~/types/grid'

/** What the passes need of the grid */
type PassGrid = Pick<SampleGrid, 'width' | 'height' | 'padding' | 'nx' | 'ny' | 'spacing'>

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
uniform vec2 uSide;
uniform vec2 uDir;
uniform float uSigma;
uniform int uTaps;
uniform int uStride;

float at(ivec2 p) {
  return texelFetch(uInput, clamp(p, ivec2(0), ivec2(uSide) - 1), 0).r;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 d = ivec2(uDir);
  float inv = -0.5 / (uSigma * uSigma);
  float sum = at(p);
  float wsum = 1.0;
  for (int k = 1; k <= ${MAX_TAPS}; k++) {
    if (k > uTaps) break;
    int o = k * uStride;
    float w = exp(float(o * o) * inv);
    sum += w * (at(p + d * o) + at(p - d * o));
    wsum += 2.0 * w;
  }
  gl_FragColor = vec4(sum / wsum, 0.0, 0.0, 1.0);
}
`

/** Elevation limit that lets every height through */
const NO_THRESHOLD = 1e9

/** α of Blur as Ver2 get_ul_alpha, from the uniforms uThreshold and uFade */
const ALPHA_BELOW = /* glsl */ `
float alphaBelow(float v) {
  if (v >= uThreshold) return 0.0;
  if (v <= uThreshold - uFade) return 1.0;
  return (uThreshold - v) / uFade;
}
`

/**
 * Flat share 0..1 of each sample (flat_shares in slope_limit.rs). For Blur also × α_below of the elevation limit and
 * 0 in the water, as in spread_flat; for Sharpen uThreshold is NO_THRESHOLD and there is no mask
 */
const flatShareShader = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uInput;
/** The heights blurred by FINE_BLUR_M */
uniform sampler2D uFine;
uniform sampler2D uMask;
uniform bool uHasMask;
uniform vec2 uSide;
uniform float uSpacing;
/** Slope limit (m per m) */
uniform float uLimit;
uniform float uThreshold;
uniform float uFade;
${ALPHA_BELOW}
float at(sampler2D s, ivec2 p) {
  return texelFetch(s, clamp(p, ivec2(0), ivec2(uSide) - 1), 0).r;
}

float slopeOver(sampler2D s, ivec2 p, float reachM) {
  float reach = max(reachM / uSpacing, 1.0);
  int n = int(floor(reach));
  float f = reach - float(n);
  ivec2 x = ivec2(1, 0);
  ivec2 y = ivec2(0, 1);
  vec2 d = vec2(
    mix(at(s, p + n * x), at(s, p + (n + 1) * x), f) - mix(at(s, p - n * x), at(s, p - (n + 1) * x), f),
    mix(at(s, p + n * y), at(s, p + (n + 1) * y), f) - mix(at(s, p - n * y), at(s, p - (n + 1) * y), f)
  );
  return length(d) / (2.0 * reach * uSpacing);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float w = 0.0;
  if (!uHasMask || (int(texelFetch(uMask, p, 0).r * 255.0 + 0.5) & ${WATER_TYPES}) == 0) {
    float slope = max(slopeOver(uInput, p, float(${WIDE_REACH_M})), slopeOver(uFine, p, float(${FINE_REACH_M})));
    w = (1.0 - smoothstep(uLimit, uLimit + float(${SLOPE_FADE}), slope)) * alphaBelow(texelFetch(uInput, p, 0).r);
  }
  gl_FragColor = vec4(w, 0.0, 0.0, 1.0);
}
`

/** One stage of Blur with a slope limit: stage in slope_limit.rs */
const flatStageShader = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uLast;
uniform sampler2D uBefore;
uniform sampler2D uShare;
uniform vec2 uSide;
uniform int uStride;
uniform float uMomentum;
uniform float uStep;

float flow(ivec2 p, float h, float w) {
  if (any(lessThan(p, ivec2(0))) || any(greaterThanEqual(p, ivec2(uSide)))) return 0.0;
  return min(w, texelFetch(uShare, p, 0).r) * (texelFetch(uLast, p, 0).r - h);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float h = texelFetch(uLast, p, 0).r;
  float w = texelFetch(uShare, p, 0).r;
  float v = h;
  if (w > 0.0) {
    float sum = flow(p - ivec2(uStride, 0), h, w) + flow(p + ivec2(uStride, 0), h, w)
      + flow(p - ivec2(0, uStride), h, w) + flow(p + ivec2(0, uStride), h, w);
    v = h + (uMomentum * (h - texelFetch(uBefore, p, 0).r) + uStep * sum);
  }
  gl_FragColor = vec4(v, 0.0, 0.0, 1.0);
}
`

/**
 * uMode 0 (blur): mix(a, b, amount × α_below(a)); 1 (sharpen):
 * a + amount × α_above(a) × (1 − flat share) × (a − b).
 * α as Ver2 get_ul_alpha / get_ll_alpha (the comparisons come first, so fade = 0 is a step)
 */
const combineShader = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uA;
uniform sampler2D uB;
/** Flat share, with a slope limit of Sharpen */
uniform sampler2D uShare;
uniform bool uHasShare;
uniform float uAmount;
uniform int uMode;
uniform float uThreshold;
uniform float uFade;

${ALPHA_BELOW}
float alphaAbove(float v) {
  if (v >= uThreshold + uFade) return 1.0;
  if (v <= uThreshold) return 0.0;
  return (v - uThreshold) / uFade;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float a = texelFetch(uA, p, 0).r;
  float b = texelFetch(uB, p, 0).r;
  float steep = uHasShare ? 1.0 - texelFetch(uShare, p, 0).r : 1.0;
  float v = uMode == 0 ? mix(a, b, uAmount * alphaBelow(a)) : a + uAmount * alphaAbove(a) * steep * (a - b);
  gl_FragColor = vec4(v, 0.0, 0.0, 1.0);
}
`

/**
 * Stage 3: Noise (ADR 0020), same formulas as wasm/pipeline_lib/src/noise.rs (fBm as in app/core/effects/noise.ts).
 * Added on land samples only (water mask 0), limited by elevation (above the threshold) and slope (steeper than
 * the slope threshold; slope from central differences of the stage input), and faded in from the shoreline over
 * Shore fade m (smoothstep on the signed distance of the water polygons).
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
uniform vec2 uSide;
uniform float uPadding;
uniform vec2 uInner;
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
  return texelFetch(uInput, clamp(p, ivec2(0), ivec2(uSide) - 1), 0).r;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float h = at(p);
  float a = 1.0;
  if (uHasMask && (int(texelFetch(uMask, p, 0).r * 255.0 + 0.5) & ${WATER_TYPES}) != 0) a = 0.0; // land only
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
    vec2 half_ = (uInner - 1.0) / 2.0;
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
  private flatShare: ShaderMaterial
  private flatStage: ShaderMaterial
  private combine: ShaderMaterial
  private noise: ShaderMaterial
  private add: ShaderMaterial
  private copy: ShaderMaterial
  private targets: WebGLRenderTarget[] = []
  private size: RasterSize = { width: 0, height: 0 }

  constructor(private renderer: WebGLRenderer) {
    this.gaussian = new ShaderMaterial({
      vertexShader,
      fragmentShader: gaussianShader,
      uniforms: { uInput: { value: null }, uSide: { value: new Vector2(1, 1) }, uDir: { value: [1, 0] }, uSigma: { value: 1 }, uTaps: { value: 1 }, uStride: { value: 1 } },
      depthTest: false,
      depthWrite: false,
    })
    this.flatShare = new ShaderMaterial({
      vertexShader,
      fragmentShader: flatShareShader,
      uniforms: { uInput: { value: null }, uFine: { value: null }, uMask: { value: null }, uHasMask: { value: false }, uSide: { value: new Vector2(1, 1) }, uSpacing: { value: 1 }, uLimit: { value: 0 }, uThreshold: { value: 0 }, uFade: { value: 0 } },
      depthTest: false,
      depthWrite: false,
    })
    this.flatStage = new ShaderMaterial({
      vertexShader,
      fragmentShader: flatStageShader,
      uniforms: { uLast: { value: null }, uBefore: { value: null }, uShare: { value: null }, uSide: { value: new Vector2(1, 1) }, uStride: { value: 1 }, uMomentum: { value: 0 }, uStep: { value: 0 } },
      depthTest: false,
      depthWrite: false,
    })
    this.combine = new ShaderMaterial({
      vertexShader,
      fragmentShader: combineShader,
      uniforms: { uA: { value: null }, uB: { value: null }, uShare: { value: null }, uHasShare: { value: false }, uAmount: { value: 0 }, uMode: { value: 0 }, uThreshold: { value: 0 }, uFade: { value: 0 } },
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
        uSide: { value: new Vector2(1, 1) },
        uPadding: { value: 0 },
        uInner: { value: new Vector2(1, 1) },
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
  public run(source: Texture, grid: PassGrid, params: EffectParams, water: { mask: Texture, sdf: Texture } | null, erosionDelta: Texture | null = null): Texture {
    const { spacing } = grid
    const blur = params.blur.enabled && params.blur.amount > 0 ? sigmaPx(params.blur.radius, spacing) : 0
    const sharpen = params.sharpen.enabled && params.sharpen.amount > 0 ? sigmaPx(params.sharpen.radius, spacing) : 0
    const noise = params.noise.enabled && params.noise.amplitude > 0
    if (blur <= 0 && sharpen <= 0 && !noise && !erosionDelta) return source
    if (!this.supported) throw new Error('This device cannot render float textures, so this stage cannot be previewed.')
    this.ensureTargets(grid)
    const [t0, t1, t2, t3] = this.targets as [WebGLRenderTarget, WebGLRenderTarget, WebGLRenderTarget, WebGLRenderTarget]
    const previous = this.renderer.getRenderTarget()
    let current: Texture = source
    if (blur > 0 && blurLimited(params.blur.slopeLimit)) {
      const spread = this.spreadFlat(source, water?.mask, grid, params.blur)
      this.mix(source, spread, { ...params.blur, threshold: NO_THRESHOLD, fade: 0 }, 0, t2)
      current = t2.texture
    } else if (blur > 0) {
      this.gauss(current, t0, [1, 0], blur, grid)
      this.gauss(t0.texture, t1, [0, 1], blur, grid)
      this.mix(current, t1.texture, params.blur, 0, t2)
      current = t2.texture
    }
    if (sharpen > 0) {
      const share = sharpenLimited(params.sharpen.slopeLimit) ? this.shareTarget(grid) : undefined
      if (share) this.flatShares(current, undefined, grid, { ...params.sharpen, threshold: NO_THRESHOLD, fade: 0, slopeLimit: params.sharpen.slopeLimit - SLOPE_FADE * 100 }, share)
      this.gauss(current, t0, [1, 0], sharpen, grid)
      this.gauss(t0.texture, t1, [0, 1], sharpen, grid)
      const out = current === t2.texture ? t3 : t2
      this.mix(current, t1.texture, params.sharpen, 1, out, share?.texture)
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

  /** Uses the first two targets; `out` may be the first one */
  private flatShares(source: Texture, mask: Texture | undefined, grid: PassGrid, p: BlurSharpenParams, out: WebGLRenderTarget) {
    const [t0, t1] = this.targets as [WebGLRenderTarget, WebGLRenderTarget]
    const sigma = sigmaPx(FINE_BLUR_M, grid.spacing)
    this.gauss(source, t0, [1, 0], sigma, grid)
    this.gauss(t0.texture, t1, [0, 1], sigma, grid)
    const s = this.flatShare.uniforms
    s.uInput!.value = source
    s.uFine!.value = t1.texture
    s.uMask!.value = mask ?? source
    s.uHasMask!.value = !!mask
    s.uSide!.value.set(grid.width, grid.height)
    s.uSpacing!.value = grid.spacing
    s.uLimit!.value = p.slopeLimit / 100
    s.uThreshold!.value = p.threshold
    s.uFade!.value = Math.max(p.fade, 0)
    this.pass(this.flatShare, out)
  }

  /** Blur with a slope limit, at full amount. Uses all four targets and ends in the last one */
  private spreadFlat(source: Texture, mask: Texture | undefined, grid: PassGrid, p: BlurSharpenParams): Texture {
    const [t0, t1, t2, t3] = this.targets as [WebGLRenderTarget, WebGLRenderTarget, WebGLRenderTarget, WebGLRenderTarget]
    this.flatShares(source, mask, grid, p, t0)
    const stages = spreadStages(p.radius, grid.spacing)
    const ring = [t1, t2, t3]
    const first = (3 - stages.length % 3) % 3
    const u = this.flatStage.uniforms
    u.uShare!.value = t0.texture
    u.uSide!.value.set(grid.width, grid.height)
    let last = source
    let before = source
    stages.forEach(({ stride, momentum, step }, i) => {
      const out = ring[(first + i) % 3]!
      u.uLast!.value = last
      u.uBefore!.value = before
      u.uStride!.value = stride
      u.uMomentum!.value = momentum
      u.uStep!.value = step
      this.pass(this.flatStage, out)
      before = last
      last = out.texture
    })
    return last
  }

  private pass(material: ShaderMaterial, target: WebGLRenderTarget) {
    this.quad.material = material
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.scene, this.camera)
  }

  private gauss(input: Texture, target: WebGLRenderTarget, dir: [number, number], sigma: number, size: RasterSize) {
    const u = this.gaussian.uniforms
    u.uInput!.value = input
    u.uSide!.value.set(size.width, size.height)
    u.uDir!.value = dir
    u.uSigma!.value = sigma
    const { taps, stride } = tapsFor(sigma)
    u.uTaps!.value = taps
    u.uStride!.value = stride
    this.quad.material = this.gaussian
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.scene, this.camera)
  }

  private mix(a: Texture, b: Texture, p: BlurSharpenParams, mode: number, target: WebGLRenderTarget, share?: Texture) {
    const u = this.combine.uniforms
    u.uA!.value = a
    u.uB!.value = b
    u.uShare!.value = share ?? a
    u.uHasShare!.value = !!share
    u.uAmount!.value = p.amount / 100
    u.uMode!.value = mode
    u.uThreshold!.value = p.threshold
    u.uFade!.value = Math.max(p.fade, 0)
    this.quad.material = this.combine
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.scene, this.camera)
  }

  private applyNoise(input: Texture, water: { mask: Texture, sdf: Texture } | null, grid: PassGrid, p: NoiseParams, target: WebGLRenderTarget) {
    const u = this.noise.uniforms
    u.uInput!.value = input
    u.uMask!.value = water?.mask ?? input
    u.uHasMask!.value = !!water
    u.uSdf!.value = water?.sdf ?? input
    u.uHasSdf!.value = !!water
    u.uShoreFade!.value = Math.max(p.shoreFade, 0)
    u.uSide!.value.set(grid.width, grid.height)
    u.uPadding!.value = grid.padding
    u.uInner!.value.set(grid.nx, grid.ny)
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

  /** Read a single-channel float texture (width × height) back to the CPU */
  public readback(texture: Texture, size: RasterSize): Float32Array {
    this.copy.uniforms.uA!.value = texture
    return this.renderAndRead(this.copy, size)
  }

  /** Render a material that writes vec4(v, 0, 0, 1) over the whole grid and read v back */
  public renderAndRead(material: ShaderMaterial, { width, height }: RasterSize): Float32Array {
    if (!this.supported) throw new Error('This device cannot read float textures back.')
    const target = new WebGLRenderTarget(width, height, {
      type: FloatType,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      depthBuffer: false,
      generateMipmaps: false,
    })
    try {
      this.renderInto(material, target)
      const rgba = new Float32Array(width * height * 4)
      this.renderer.readRenderTargetPixels(target, 0, 0, width, height, rgba)
      const out = new Float32Array(width * height)
      for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4]!
      return out
    } finally {
      target.dispose()
    }
  }

  /** Render a material over the whole of a target */
  public renderInto(material: ShaderMaterial, target: WebGLRenderTarget) {
    const previous = this.renderer.getRenderTarget()
    try {
      this.quad.material = material
      this.renderer.setRenderTarget(target)
      this.renderer.render(this.scene, this.camera)
    } finally {
      this.renderer.setRenderTarget(previous)
    }
  }

  /** Fifth target, made on first use only */
  private shareTarget({ width, height }: RasterSize): WebGLRenderTarget {
    return this.targets[4] ??= createFloatTarget({ width, height })
  }

  private ensureTargets({ width, height }: RasterSize) {
    if (sameSize(this.size, { width, height }) && this.targets.length >= 4) return
    for (const t of this.targets) t.dispose()
    this.targets = Array.from({ length: 4 }, () => createFloatTarget({ width, height }))
    this.size = { width, height }
  }

  public dispose() {
    for (const t of this.targets) t.dispose()
    this.targets = []
    this.gaussian.dispose()
    this.flatShare.dispose()
    this.flatStage.dispose()
    this.combine.dispose()
    this.noise.dispose()
    this.add.dispose()
    this.copy.dispose()
    this.quad.geometry.dispose()
  }
}

/** σ in samples for a radius (reach, m) truncated at 3σ */
