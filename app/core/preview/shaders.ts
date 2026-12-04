/**
 * GLSL for the terrain preview (ADR 0008 "3D preview design notes", ADR 0015 §3 / §6).
 * Heights are an R32F texture read with texelFetch; bilinear interpolation is done in the shader
 * because iOS cannot filter float textures (findings/mobile-gpu-preview.md).
 */

const common = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uHeight;
/** Full side of the proxy (n + 2 * padding) */
uniform float uSide;
/** Padding (px) on each side */
uniform float uPadding;
/** Inner side n */
uniform float uInner;

/** Bilinear sample of a float texture at continuous sample index g; sample i is the texel i (not i + 0.5) */
float bilinear(sampler2D tex, vec2 g) {
  vec2 c = clamp(g, vec2(0.0), vec2(uSide - 1.0));
  vec2 f = floor(c);
  vec2 t = c - f;
  ivec2 i0 = ivec2(f);
  ivec2 i1 = min(i0 + 1, ivec2(int(uSide) - 1));
  float h00 = texelFetch(tex, i0, 0).r;
  float h10 = texelFetch(tex, ivec2(i1.x, i0.y), 0).r;
  float h01 = texelFetch(tex, ivec2(i0.x, i1.y), 0).r;
  float h11 = texelFetch(tex, i1, 0).r;
  return mix(mix(h00, h10, t.x), mix(h01, h11, t.x), t.y);
}

float heightAt(vec2 g) {
  return bilinear(uHeight, g);
}

/** Plane uv (v = 1 at the top edge) to sample index of the inner region */
vec2 uvToSample(vec2 uv) {
  return vec2(uPadding + uv.x * (uInner - 1.0), uPadding + (1.0 - uv.y) * (uInner - 1.0));
}
`

/**
 * Water stages for the test (ADR 0005 §22, ADR 0015 stages 6 and 7), evaluated at each sample and then
 * interpolated, like the game interpolates the output samples.
 * Stage 6 (simplified): target depth T = ocean / fresh water depth, or −B of the bathymetry for the ocean
 * (ADR 0005 §22, ADR 0006), plus the area correction C (ADR 0007), clamped to T ≥ 0.
 * Stage 7: water side h = base − T × P(|d| / W) (base: 0 m for the ocean, DEM for fresh water); land side h = DEM + F × min(P_ocean(toOcean / Wl), P_fresh(toFresh / Wl)).
 * P: profiles with free control points (ADR 0005 §14), sampled from a table.
 * Estuary blending (§19) is not included yet.
 */
const waterStage = /* glsl */ `
uniform sampler2D uWaterMask;
uniform sampler2D uSdf;
uniform sampler2D uToOcean;
uniform sampler2D uToFresh;
uniform bool uWaterStage;
/** Seabed B (m, ≤ 0) on the proxy grid (ADR 0006); used for the ocean target depth when uUseBathymetry */
uniform sampler2D uBathymetry;
uniform bool uUseBathymetry;
uniform float uDepthOcean;
uniform float uDepthFresh;
/** Band widths (m): water side and land side of each water type */
uniform float uWidthOcean;
uniform float uWidthFresh;
uniform float uLandWidthOcean;
uniform float uLandWidthFresh;
uniform float uLandOffset;
/** Area depth correction C (m, positive = deeper) on the proxy grid (ADR 0007) */
uniform sampler2D uCorrection;
uniform bool uUseCorrection;
/** Profile curves P(t) as a 256 x 4 R32F table: rows ocean water, ocean land, fresh water, fresh land */
uniform sampler2D uProfile;

int maskAtSample(ivec2 i) {
  return int(texelFetch(uWaterMask, i, 0).r * 255.0 + 0.5);
}

float profile(int row, float t) {
  float x = clamp(t, 0.0, 1.0) * 255.0;
  int k = min(int(floor(x)), 254);
  return mix(texelFetch(uProfile, ivec2(k, row), 0).r, texelFetch(uProfile, ivec2(k + 1, row), 0).r, x - float(k));
}

/** Height of one sample after the water stages */
float stagedSample(ivec2 i) {
  float h = texelFetch(uHeight, i, 0).r;
  if (!uWaterStage) return h;
  int m = maskAtSample(i);
  float d = texelFetch(uSdf, i, 0).r;
  if ((m & 3) != 0) {
    bool ocean = (m & 1) != 0;
    float w = ocean ? uWidthOcean : uWidthFresh;
    float t = w > 0.0 ? -d / w : 1.0;
    // Ocean: from the sea level 0 m, so the profile shows as drawn and land bleeding into the sea disappears
    // (user decision 2026-12-04). Fresh water: from the DEM for now (base for fresh water is on hold)
    float base = ocean ? 0.0 : h;
    // Stage 6 (simplified): ocean target depth T = −B with bathymetry (reaches the seabed at the band end), else the depth
    float target = ocean ? (uUseBathymetry ? max(-texelFetch(uBathymetry, i, 0).r, 0.0) : uDepthOcean) : uDepthFresh;
    if (uUseCorrection) target = max(target + texelFetch(uCorrection, i, 0).r, 0.0);
    return base - target * profile(ocean ? 0 : 2, t);
  }
  if ((m & 4) != 0 || uLandOffset == 0.0) return h;
  float so = uLandWidthOcean > 0.0 ? profile(1, texelFetch(uToOcean, i, 0).r / uLandWidthOcean) : 1.0;
  float sf = uLandWidthFresh > 0.0 ? profile(3, texelFetch(uToFresh, i, 0).r / uLandWidthFresh) : 1.0;
  return h + uLandOffset * min(so, sf);
}

/** Final height at continuous sample index g: stages per sample, then bilinear */
float finalHeightAt(vec2 g) {
  vec2 c = clamp(g, vec2(0.0), vec2(uSide - 1.0));
  vec2 f = floor(c);
  vec2 t = c - f;
  ivec2 i0 = ivec2(f);
  ivec2 i1 = min(i0 + 1, ivec2(int(uSide) - 1));
  float h00 = stagedSample(i0);
  float h10 = stagedSample(ivec2(i1.x, i0.y));
  float h01 = stagedSample(ivec2(i0.x, i1.y));
  float h11 = stagedSample(i1);
  return mix(mix(h00, h10, t.x), mix(h01, h11, t.x), t.y);
}
`

export const terrainVertexShader = /* glsl */ `
${common}
${waterStage}
/** 1 in 3D (displace the mesh), 0 in 2D */
uniform float uDisplace;
/** Vertical exaggeration */
uniform float uExaggeration;
/** World units per meter (the scene is in km) */
uniform float uUnitsPerMeter;

varying vec2 vUv;

void main() {
  vUv = uv;
  vec3 p = position;
  p.z += finalHeightAt(uvToSample(uv)) * uExaggeration * uUnitsPerMeter * uDisplace;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`

export const terrainFragmentShader = /* glsl */ `
${common}
${waterStage}
uniform sampler2D uRamp;
uniform float uMinHeight;
uniform float uMaxHeight;
/** Sample spacing (m) */
uniform float uSpacing;
uniform float uExaggeration;
uniform bool uShowWater;
uniform bool uShowDistance;
/** Interval of the distance lines (m) */
uniform float uDistanceStep;
/** Contour lines of the area depth correction C every 10 m inside water (check display) */
uniform bool uShowCorrection;

varying vec2 vUv;

int maskAt(vec2 g) {
  return maskAtSample(ivec2(clamp(floor(g + 0.5), vec2(0.0), vec2(uSide - 1.0))));
}

/** Anti-aliased line where v crosses a multiple of step */
float lineAt(float v, float step, float widthPx) {
  float w = fwidth(v) * widthPx;
  float d = abs(v - step * floor(v / step + 0.5));
  return 1.0 - smoothstep(0.0, max(w, 1e-6), d);
}

void main() {
  vec2 g = uvToSample(vUv);
  float h = finalHeightAt(g);

  // Hillshade from central differences at the proxy resolution. x = grid i (right), y = grid j (down)
  float dzdx = (finalHeightAt(g + vec2(1.0, 0.0)) - finalHeightAt(g - vec2(1.0, 0.0))) / (2.0 * uSpacing) * uExaggeration;
  float dzdy = (finalHeightAt(g + vec2(0.0, 1.0)) - finalHeightAt(g - vec2(0.0, 1.0))) / (2.0 * uSpacing) * uExaggeration;
  vec3 normal = normalize(vec3(-dzdx, -dzdy, 1.0));
  // Light from the upper left (north-west in the output orientation), altitude 45 deg
  vec3 light = normalize(vec3(-0.5, -0.5, 0.70710678));
  float shade = max(dot(normal, light), 0.0);

  float t = clamp((h - uMinHeight) / max(uMaxHeight - uMinHeight, 1e-6), 0.0, 1.0);
  vec3 color = texture(uRamp, vec2(t, 0.5)).rgb;
  vec3 rgb = color * 0.6 + vec3(shade) * 0.4;

  // Temporary water display for checking the mask and distance field (final water colors: ADR 0008, user decision)
  // Areas whose water tiles failed (unknown), sample-based
  if (uShowWater && (maskAt(g) & 4) != 0) rgb = mix(rgb, vec3(0.9, 0.2, 0.8), 0.5);
  if (uShowDistance) {
    float d = bilinear(uSdf, g); // ±1e6 when there is no water or no land (NO_SHORE_M)
    if (abs(d) <= 500.0) {
      rgb = mix(rgb, d < 0.0 ? vec3(0.1, 0.2, 0.9) : vec3(0.9, 0.5, 0.1), lineAt(d, uDistanceStep, 1.0) * 0.8);
    }
    rgb = mix(rgb, vec3(1.0, 0.1, 0.1), lineAt(d, 1e9, 1.5)); // shoreline (d = 0)
  }
  if (uShowCorrection && uUseCorrection && (maskAt(g) & 3) != 0) {
    float c = bilinear(uCorrection, g);
    vec3 lc = c > 0.5 ? vec3(1.0, 0.55, 0.1) : c < -0.5 ? vec3(0.1, 0.9, 0.9) : vec3(1.0);
    rgb = mix(rgb, lc, lineAt(c, 10.0, 1.2) * 0.9);
  }
  gl_FragColor = vec4(rgb, 1.0);
}
`

/**
 * Water surface: the water polygons drawn as a semi-transparent mesh (user decision 2026-12-04).
 * Vertex positions are grid coordinates. Sea surface at 0 m (ocean base, user decision 2026-12-04);
 * fresh water surface at the proxy height before the water stages (ADR 0005 §21, base for fresh water on hold).
 */
export const waterVertexShader = /* glsl */ `
${common}
uniform float uDisplace;
uniform float uExaggeration;
uniform float uUnitsPerMeter;
/** Side of the plane in scene units */
uniform float uSize;

attribute float aType;
varying float vType;

void main() {
  vec2 g = position.xy;
  float u = (g.x - uPadding) / (uInner - 1.0);
  float v = 1.0 - (g.y - uPadding) / (uInner - 1.0);
  // Sea surface at 0 m; fresh water surface from the proxy height (base for fresh water is on hold)
  float surface = aType < 1.5 ? 0.0 : heightAt(g);
  vec3 p = vec3((u - 0.5) * uSize, (v - 0.5) * uSize, surface * uExaggeration * uUnitsPerMeter * uDisplace);
  vType = aType;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`

export const waterFragmentShader = /* glsl */ `
precision highp float;
uniform float uOpacity;
varying float vType;

void main() {
  // Same color for ocean and fresh water (user decision 2026-12-04). Temporary color (final: ADR 0008, user decision)
  vec3 color = vec3(0.16, 0.38, 0.75);
  gl_FragColor = vec4(color, uOpacity);
}
`
