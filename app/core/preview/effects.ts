/**
 * Pipeline stage 2: Blur / Sharpen on the GPU (ADR 0015 §1 / §3, ADR 0019).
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

/** Upper limit of the radius (m) of Blur and of Sharpen (user decision 2026-12-05: 200 m) */
export const EFFECT_MAX_RADIUS_M = 200
/** Maximum taps on each side of a pass (GLSL loops need a constant bound) */
const MAX_TAPS = 256

/**
 * threshold / fade (m) limit the stage by elevation, as Ver2 (smthThres / smthFade, shrpThres / shrpFade):
 * Blur applies below the threshold (full at threshold − fade or lower, none at the threshold or higher),
 * Sharpen above it (none at the threshold or lower, full at threshold + fade or higher).
 * The defaults (−10000 / +10000 m) are impossible elevations, so the stage acts nowhere until a threshold is set
 * (user's design, confirmed 2026-12-05).
 */
export interface EffectParams {
  blur: { enabled: boolean, amount: number, radius: number, threshold: number, fade: number }
  sharpen: { enabled: boolean, amount: number, radius: number, threshold: number, fade: number }
}

export const EFFECT_DEFAULTS: EffectParams = {
  blur: { enabled: false, amount: 100, radius: 30, threshold: -10000, fade: 0 },
  sharpen: { enabled: false, amount: 100, radius: 30, threshold: 10000, fade: 0 },
}
/** Input ranges (m), as Ver2 */
export const EFFECT_THRESHOLD_LIMIT = 10000
export const EFFECT_FADE_LIMIT = 1000

const vertexShader = /* glsl */ `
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

export class EffectPipeline {
  private scene = new Scene()
  private camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private quad: Mesh
  private gaussian: ShaderMaterial
  private combine: ShaderMaterial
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
  public run(source: Texture, side: number, spacing: number, params: EffectParams): Texture {
    const blur = params.blur.enabled && params.blur.amount > 0 ? sigmaPx(params.blur.radius, spacing) : 0
    const sharpen = params.sharpen.enabled && params.sharpen.amount > 0 ? sigmaPx(params.sharpen.radius, spacing) : 0
    if (blur <= 0 && sharpen <= 0) return source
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
    this.renderer.setRenderTarget(previous)
    return current
  }

  private gauss(input: Texture, target: WebGLRenderTarget, dir: [number, number], sigma: number, side: number) {
    const u = this.gaussian.uniforms
    u.uInput!.value = input
    u.uSide!.value = side
    u.uDir!.value = dir
    u.uSigma!.value = sigma
    u.uTaps!.value = Math.min(Math.ceil(3 * sigma), MAX_TAPS)
    this.quad.material = this.gaussian
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.scene, this.camera)
  }

  private mix(a: Texture, b: Texture, p: EffectParams['blur'], mode: number, target: WebGLRenderTarget) {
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
    this.quad.geometry.dispose()
  }
}

/** σ in samples for a radius (reach, m) truncated at 3σ */
const sigmaPx = (radiusM: number, spacing: number) => Math.min(radiusM, EFFECT_MAX_RADIUS_M) / 3 / spacing
