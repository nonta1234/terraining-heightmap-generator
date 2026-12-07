/**
 * GLSL for the terrain preview (ADR 0008 "3D preview design notes", ADR 0015 §3 / §6).
 * Heights are an R32F texture read with texelFetch; bilinear interpolation is done in the shader
 * because iOS cannot filter float textures (findings/mobile-gpu-preview.md).
 */

import { THIN_CORE_PX, THIN_FADE_START_PX, THIN_FALLOFF_PX, THIN_MAX_WIDTH_PX } from '~/core/water/thin'

/** Number as a GLSL float literal */
const glsl = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v))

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
 * Estuary (§24): on fresh water h = DEM × s − mix(Δ_ocean, Δ_fresh, s), s = smoothstep(d_m / W_ocean).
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
/** Estuary distance d_m (m; ADR 0005 §19 / §24) */
uniform sampler2D uEstuary;
/** Water narrower than the grid (ADR 0005 §25): distance to the centerline point and its half width (m) */
uniform sampler2D uThinDist;
uniform sampler2D uThinHalf;
uniform bool uThinWater;
/** Water lines (ADR 0005 §26): distance to the nearest waterway segment (m) and the line width (m) */
uniform sampler2D uLineDist;
uniform bool uWaterLines;
uniform float uLineWidth;
/** Sample spacing (m) */
uniform float uSpacing;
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

/** 0 at the estuary boundary, 1 from d_m = W_ocean upstream (fresh water only); 1 without an ocean band */
float estuaryWeight(float dm) {
  return uWidthOcean > 0.0 ? smoothstep(0.0, 1.0, dm / uWidthOcean) : 1.0;
}

/**
 * Lowering of a channel through fresh water narrower than the grid (ADR 0005 §25): as deep as the fresh profile
 * at the half width, i.e. the depth the river centre would get on a fine enough grid. Weight k = 1 inside the
 * core (at least ${THIN_CORE_PX} px, or the half width) and falls off over ${THIN_FALLOFF_PX} px, so the channel never
 * breaks between samples; fades out for widths from ${THIN_FADE_START_PX} to ${THIN_MAX_WIDTH_PX} px, where the mask resolves the water
 */
float thinLower(ivec2 i, float tF) {
  if (!uThinWater) return 0.0;
  float dist = texelFetch(uThinDist, i, 0).r;
  if (dist >= 1e5) return 0.0;
  float hw = texelFetch(uThinHalf, i, 0).r;
  float core = max(${glsl(THIN_CORE_PX)} * uSpacing, hw);
  float k = 1.0 - smoothstep(core, core + ${glsl(THIN_FALLOFF_PX)} * uSpacing, dist);
  float fade = 1.0 - smoothstep(${glsl(THIN_FADE_START_PX)}, ${glsl(THIN_MAX_WIDTH_PX)}, 2.0 * hw / uSpacing);
  float p = uWidthFresh > 0.0 ? profile(2, hw / uWidthFresh) : 1.0;
  return tF * p * k * fade;
}

/**
 * Lowering of a channel along waterway lines (ADR 0005 §26): same weight and depth rule as thin water, with the
 * half width from the line width setting
 */
float lineLower(ivec2 i, float tF) {
  if (!uWaterLines) return 0.0;
  float dist = texelFetch(uLineDist, i, 0).r;
  if (dist >= 1e5) return 0.0;
  float hw = 0.5 * uLineWidth;
  float core = max(${glsl(THIN_CORE_PX)} * uSpacing, hw);
  float k = 1.0 - smoothstep(core, core + ${glsl(THIN_FALLOFF_PX)} * uSpacing, dist);
  float p = uWidthFresh > 0.0 ? profile(2, hw / uWidthFresh) : 1.0;
  return tF * p * k;
}

/** Height of one sample after the water stages */
float stagedSample(ivec2 i) {
  float h = texelFetch(uHeight, i, 0).r;
  if (!uWaterStage) return h;
  int m = maskAtSample(i);
  float d = texelFetch(uSdf, i, 0).r;
  // Stage 6 (simplified): target depths of both types at this sample (the other one is needed at estuaries).
  // Ocean T = −B with bathymetry (reaches the seabed at the band end), else the depth; plus the area correction C
  float c = uUseCorrection ? texelFetch(uCorrection, i, 0).r : 0.0;
  float tF = max(uDepthFresh + c, 0.0);
  if ((m & 3) != 0) {
    bool ocean = (m & 1) != 0;
    float tO = max((uUseBathymetry ? max(-texelFetch(uBathymetry, i, 0).r, 0.0) : uDepthOcean) + c, 0.0);
    // Stage 7: lowering of each type, Δ = T × P(|d| / W) on the union distance d
    float dO = tO * (uWidthOcean > 0.0 ? profile(0, -d / uWidthOcean) : 1.0);
    float dF = tF * (uWidthFresh > 0.0 ? profile(2, -d / uWidthFresh) : 1.0);
    if (ocean) return -dO; // ocean: from the sea level 0 m (user decision 2026-12-04)
    // Fresh water: carved down from the DEM at the same place (user decision 2026-12-04). Towards the estuary,
    // over the ocean water-side band width, both the base and the lowering move to the ocean ones
    // (smoothstep of d_m / W_ocean), so that rivers join the sea without a step and do not dig into the sea
    // (user decisions 2026-12-05). d_m is measured through water from the ocean / fresh water boundary
    float s = estuaryWeight(texelFetch(uEstuary, i, 0).r);
    return h * s - max(mix(dO, dF, s), max(thinLower(i, tF), lineLower(i, tF)));
  }
  if ((m & 4) != 0) return h;
  float land = h;
  if (uLandOffset != 0.0) {
    float so = uLandWidthOcean > 0.0 ? profile(1, texelFetch(uToOcean, i, 0).r / uLandWidthOcean) : 1.0;
    float sf = uLandWidthFresh > 0.0 ? profile(3, texelFetch(uToFresh, i, 0).r / uLandWidthFresh) : 1.0;
    land += uLandOffset * min(so, sf);
  }
  return land - max(thinLower(i, tF), lineLower(i, tF));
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

/** Water stages of every sample into a render target (parity check against app/core/water/stage.ts) */
export const stageReadbackFragmentShader = /* glsl */ `
${common}
${waterStage}
void main() {
  gl_FragColor = vec4(stagedSample(ivec2(gl_FragCoord.xy)), 0.0, 0.0, 1.0);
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
  float fw = fwidth(v);
  // A flat area exactly on a line value (the correction clamped at 100 m or 0 m) is not a line: no fill
  if (fw < 1e-5) return 0.0;
  float w = fw * widthPx;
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
 * fresh water surface at the proxy height before the water stages (ADR 0005 §21), pulled to 0 m towards the estuary
 * over the ocean band width like the carving base (user decision 2026-12-05).
 */
export const waterVertexShader = /* glsl */ `
${common}
uniform float uDisplace;
uniform float uExaggeration;
uniform float uUnitsPerMeter;
/** Side of the plane in scene units */
uniform float uSize;

/** Water stages on: fresh water surface follows the estuary base (DEM × s, ADR 0005 §24) */
uniform bool uWaterStage;
uniform sampler2D uEstuary;
uniform float uWidthOcean;

attribute float aType;
varying float vType;
/** Position on the area (0..1 inside); the mesh also covers the fetch padding, which is cut in the fragment shader */
varying vec2 vArea;
/** Grid coordinates (samples), for the correction shade */
varying vec2 vGrid;

/** Smallest d_m of the 4 surrounding samples (land samples hold NO_SHORE_M, so this picks the water ones) */
float estuaryAt(vec2 g) {
  vec2 c = clamp(g, vec2(0.0), vec2(uSide - 1.0));
  ivec2 i0 = ivec2(floor(c));
  ivec2 i1 = min(i0 + 1, ivec2(int(uSide) - 1));
  return min(min(texelFetch(uEstuary, i0, 0).r, texelFetch(uEstuary, ivec2(i1.x, i0.y), 0).r),
    min(texelFetch(uEstuary, ivec2(i0.x, i1.y), 0).r, texelFetch(uEstuary, i1, 0).r));
}

void main() {
  vec2 g = position.xy;
  float u = (g.x - uPadding) / (uInner - 1.0);
  float v = 1.0 - (g.y - uPadding) / (uInner - 1.0);
  // Sea surface at 0 m; fresh water surface at the DEM, pulled to 0 m towards the estuary like the carving base
  float surface = 0.0;
  if (aType > 1.5) {
    surface = heightAt(g);
    if (uWaterStage && uWidthOcean > 0.0) surface *= smoothstep(0.0, 1.0, estuaryAt(g) / uWidthOcean);
  }
  vec3 p = vec3((u - 0.5) * uSize, (v - 0.5) * uSize, surface * uExaggeration * uUnitsPerMeter * uDisplace);
  vType = aType;
  vArea = vec2(u, v);
  vGrid = g;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`

export const waterFragmentShader = /* glsl */ `
precision highp float;
uniform float uOpacity;
uniform float uSide;
/** Area depth correction (m) on the grid, and whether to shade the water by it (the correction editing screen) */
uniform sampler2D uCorrection;
uniform bool uCorrectionShade;
/** 1 in 3D, 0 in 2D */
uniform float uDisplace;
/** Water color (0..1, as written: no color space conversion, like the ramp) */
uniform vec3 uWaterColor;
varying float vType;
varying vec2 vArea;
varying vec2 vGrid;

/** Correction for a full shade (m): DEPTH_CORRECTION_LIMIT */
const float SHADE_FULL_M = 100.0;

void main() {
  // Only the area: the water polygons reach into the fetch padding around it, where the terrain is not drawn
  if (any(lessThan(vArea, vec2(0.0))) || any(greaterThan(vArea, vec2(1.0)))) discard;
  // Same color for ocean and fresh water (user decision 2026-12-04), set on the Settings tab (Display)
  vec3 color = uWaterColor;
  float alpha = uOpacity;
  // Correction editing: the blue gets darker with the correction (user decision 2026-12-07). More opaque too in 2D
  // only: in 3D the water stays see-through so that the carved bottom shows (user decision 2026-12-07)
  if (uCorrectionShade) {
    ivec2 i = ivec2(clamp(floor(vGrid + 0.5), vec2(0.0), vec2(uSide - 1.0)));
    float k = clamp(texelFetch(uCorrection, i, 0).r / SHADE_FULL_M, 0.0, 1.0);
    color = mix(color, vec3(0.02, 0.05, 0.16), k);
    if (uDisplace < 0.5) alpha = mix(uOpacity, 0.85, k);
  }
  gl_FragColor = vec4(color, alpha);
}
`
