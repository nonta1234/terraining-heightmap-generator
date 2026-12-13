/**
 * GLSL for the terrain preview (ADR 0008 "3D preview design notes", ADR 0015 §3 / §6).
 * Heights are an R32F texture read with texelFetch; bilinear interpolation is done in the shader
 * because iOS cannot filter float textures (findings/mobile-gpu-preview.md).
 */

import { DEPTH_CORRECTION_LIMIT } from '~/core/water/depthCorrection'
import { THIN_CORE_PX, THIN_FADE_START_PX, THIN_FALLOFF_PX, THIN_MAX_WIDTH_PX } from '~/core/water/thin'

/** Number as a GLSL float literal */
const glsl = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v))

/** How far inside the correction's clamp range (m) the 0 m and limit contour lines are drawn */
const CONTOUR_EDGE_M = 0.5

const common = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uHeight;
/** Full side of the grid (n + 2 * padding) */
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
/** Seabed B (m, ≤ 0) on the sample grid (ADR 0006); used for the ocean target depth when uUseBathymetry */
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
/** Area depth correction C (m, positive = deeper) on the sample grid (ADR 0007) */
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

/** Water stages of every sample into a render target (read back for the final height range, TerrainView) */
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
/**
 * Land colors (the color mode): the ramp spans the lowest land height to the highest height, and anything lower
 * (the carved seabed and lake beds) takes the rock color. Off (grayscale): the ramp spans the lowest to the highest
 * height, like the output heightmap
 */
uniform bool uLandRamp;
/** Lowest land height (m) inside the area, outside the water */
uniform float uLandMin;
/** Realistic colors: a procedural ground (vegetation, rock, snow, sand) from the heights instead of the ramp */
uniform bool uRealistic;
/** Water data is loaded (uSdf and uToOcean hold fields, not the 1 x 1 placeholder) */
uniform bool uHasWater;
uniform float uExaggeration;
uniform bool uShowWater;
uniform bool uShowDistance;
/** Interval of the distance lines (m) */
uniform float uDistanceStep;
/** Contour lines of the area depth correction C every 10 m over the whole area, land, fresh water and ocean alike (check display) */
uniform bool uShowCorrection;
/** Interval (m) of the elevation contour lines of the final heights; 0 = none (view controls, display only) */
uniform float uContourStep;

varying vec2 vUv;

/** Rock below the lowest land in the color mode: the color just under it and the color it darkens to with depth */
const vec3 ROCK_SHALLOW = vec3(0.50, 0.48, 0.44);
const vec3 ROCK_DEEP = vec3(0.12, 0.12, 0.13);
/** Depth (m) over which the land color at 0 % turns into the rock color, so that the shore does not change abruptly */
const float ROCK_BLEND_M = 10.0;
/**
 * Elevation contour lines (user decision 2026-12-12): thin lines every step and thicker index lines every 100 m, brown
 * over the land colors and white over grayscale, where dark lines sink into the shading
 */
const vec3 CONTOUR_COLOR_LAND = vec3(0.42, 0.27, 0.14);
const float CONTOUR_ALPHA_LAND = 0.8;
const vec3 CONTOUR_COLOR_GRAY = vec3(1.0);
const float CONTOUR_ALPHA_GRAY = 0.55;
/** Line widths (lineAt widthPx) of the contours and of the index contours */
const float CONTOUR_WIDTH = 0.75;
const float CONTOUR_INDEX_WIDTH = 1.5;
/** Interval of the index contours (m); with a contour step of 100 m or more every line is a plain one */
const float CONTOUR_INDEX_M = 100.0;

/**
 * Realistic colors (display only). Absolute heights (m), the true slope (rise over run, without the exaggeration) and
 * the concavity pick the ground: mottled moss and grass, bright yellow-green along the hollows and valley floors,
 * brownish rock on steep slopes and ridges with patches of green left on it, alpine meadow and rock on high ground,
 * snow above a snow line, sand on low ground by the ocean, wet sediment under the water
 */
const vec3 REAL_GRASS_BRIGHT = vec3(0.61, 0.71, 0.29);
const vec3 REAL_MOSS = vec3(0.42, 0.54, 0.21);
const vec3 REAL_MOSS_DARK = vec3(0.25, 0.34, 0.14);
const vec3 REAL_MEADOW = vec3(0.55, 0.56, 0.34);
const vec3 REAL_ROCK_LIGHT = vec3(0.57, 0.52, 0.44);
const vec3 REAL_ROCK = vec3(0.43, 0.39, 0.33);
const vec3 REAL_ROCK_DARK = vec3(0.28, 0.25, 0.21);
const vec3 REAL_SNOW = vec3(0.94, 0.95, 0.97);
const vec3 REAL_SAND = vec3(0.80, 0.74, 0.57);
const vec3 REAL_SEDIMENT_SHALLOW = vec3(0.50, 0.46, 0.35);
const vec3 REAL_SEDIMENT_DEEP = vec3(0.14, 0.17, 0.19);
/** Heights (m) of the meadow, of the high rock and of the snow line */
const float REAL_MEADOW_START = 1700.0;
const float REAL_HIGH_ROCK = 2400.0;
const float REAL_SNOW_LINE = 2900.0;
/** Width (m) of the beach by the ocean and the height (m) it reaches */
const float REAL_BEACH_M = 40.0;
const float REAL_BEACH_TOP = 6.0;
/** Sample radius of the concavity */
const float REAL_CURVE_WIDE = 4.0;

/** Integer hash of a cell to 0..1 (no sin: stable on mobile GPUs at large coordinates) */
float hashCell(ivec2 c) {
  uvec2 q = uvec2(c) * uvec2(1597334673u, 3812015801u);
  uint n = (q.x ^ q.y) * 1597334673u;
  return float(n) * (1.0 / 4294967295.0);
}

/** Value noise 0..1 */
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  ivec2 c = ivec2(i);
  return mix(mix(hashCell(c), hashCell(c + ivec2(1, 0)), u.x), mix(hashCell(c + ivec2(0, 1)), hashCell(c + ivec2(1, 1)), u.x), u.y);
}

/**
 * Fractal noise around 0.5 over position p (m), from the wavelength base (m) down by 4 octaves. Octaves finer than
 * about two screen pixels (fw: m per pixel) fade out, so the texture does not shimmer when zoomed out
 */
float fbm(vec2 p, float fw, float base) {
  float sum = 0.0;
  float total = 0.0;
  float freq = 1.0 / base;
  float amp = 1.0;
  for (int k = 0; k < 4; k++) {
    float w = 1.0 - smoothstep(0.25, 0.5, fw * freq);
    // Shifted to positive cells: the padding has negative positions, and int to uint of a negative is undefined
    sum += amp * w * (valueNoise(p * freq + 4096.0 + float(k) * 17.31) - 0.5);
    total += amp;
    freq *= 2.0;
    amp *= 0.5;
  }
  return 0.5 + sum / total;
}

/**
 * Ground color of land at height h (m), slope s (rise over run), concavity k (mean height around minus the height,
 * over the distance: > 0 in hollows and valleys, < 0 on ridges), position p (m), fw (m per pixel)
 */
vec3 realisticLand(float h, float s, float k, vec2 p, float fw) {
  float coarse = fbm(p, fw, 1200.0);
  float mid = fbm(p, fw, 220.0);
  float fine = fbm(p, fw, 35.0);
  // Mottled moss: dark and mid greens in patches of several sizes
  vec3 c = mix(REAL_MOSS_DARK, REAL_MOSS, smoothstep(0.32, 0.68, mid + 0.6 * (fine - 0.5)));
  // Bright grass along the hollows and on flat ground, in speckles elsewhere
  float flatness = 1.0 - smoothstep(0.15, 0.5, s);
  // Hollows only tint the grass a little, so that they do not read as drawn lines (user decision 2026-12-14)
  float hollow = 0.15 * smoothstep(0.03, 0.25, k + 0.04 * (fine - 0.5));
  float bright = max(hollow, 0.55 * flatness * smoothstep(0.5, 0.7, mid)) + 0.5 * smoothstep(0.6, 0.8, fine);
  c = mix(c, REAL_GRASS_BRIGHT, clamp(bright, 0.0, 1.0) * (1.0 - smoothstep(0.5, 0.9, s)));
  c = mix(c, REAL_MEADOW, smoothstep(REAL_MEADOW_START, REAL_HIGH_ROCK - 200.0, h + (coarse - 0.5) * 400.0) * 0.7);
  // Rock: steep slopes and ridges, broken up by the noise so that green stays in patches
  vec3 rock = mix(REAL_ROCK_DARK, REAL_ROCK, smoothstep(0.3, 0.6, fine));
  rock = mix(rock, REAL_ROCK_LIGHT, smoothstep(0.55, 0.8, mid));
  // From about 24 deg, fully rock only at about 50 deg: a gradual onset, so gully walls do not turn into lines of rock
  float rockW = smoothstep(0.45, 1.2, s + 0.5 * max(-k, 0.0) + (mid - 0.5) * 0.5 + (fine - 0.5) * 0.35);
  rockW *= 1.0 - hollow;
  rockW = max(rockW, smoothstep(REAL_HIGH_ROCK - 200.0, REAL_HIGH_ROCK + 300.0, h + (coarse - 0.5) * 500.0));
  c = mix(c, rock, rockW * 0.9);
  // Snow above a ragged snow line; it does not hold on cliffs
  float line = REAL_SNOW_LINE + (coarse - 0.5) * 600.0;
  float snow = smoothstep(line - 150.0, line + 150.0, h) * (1.0 - smoothstep(0.8, 1.4, s));
  c = mix(c, REAL_SNOW, snow);
  return c * (0.9 + 0.2 * fine);
}

int maskAt(vec2 g) {
  return maskAtSample(ivec2(clamp(floor(g + 0.5), vec2(0.0), vec2(uSide - 1.0))));
}

/** Anti-aliased line where v crosses a multiple of step */
float lineAt(float v, float step, float widthPx) {
  float fw = fwidth(v);
  // A flat area exactly on a line value is not a line: no fill
  if (fw < 1e-5) return 0.0;
  float w = fw * widthPx;
  float d = abs(v - step * floor(v / step + 0.5));
  return 1.0 - smoothstep(0.0, max(w, 1e-6), d);
}

/**
 * Contour lines of the correction every 10 m. The correction is clamped to 0..${glsl(DEPTH_CORRECTION_LIMIT)} m, so it is
 * flat exactly on 0 m (and on the limit), and the bilinear value reaches that only in the cells whose four samples
 * all hold it: a line there would follow the cell edges in steps and vanish when zoomed in. Those two lines are drawn
 * ${glsl(CONTOUR_EDGE_M)} m inside instead, where the value still slopes, so they run smoothly at any zoom
 */
float correctionContour(float c, float widthPx) {
  float level = clamp(10.0 * floor(c / 10.0 + 0.5), ${glsl(CONTOUR_EDGE_M)}, ${glsl(DEPTH_CORRECTION_LIMIT - CONTOUR_EDGE_M)});
  float w = fwidth(c) * widthPx;
  return 1.0 - smoothstep(0.0, max(w, 1e-6), abs(c - level));
}

void main() {
  vec2 g = uvToSample(vUv);
  float h = finalHeightAt(g);

  // Hillshade from central differences at the grid resolution. x = grid i (right), y = grid j (down)
  float hxp = finalHeightAt(g + vec2(1.0, 0.0));
  float hxm = finalHeightAt(g - vec2(1.0, 0.0));
  float hyp = finalHeightAt(g + vec2(0.0, 1.0));
  float hym = finalHeightAt(g - vec2(0.0, 1.0));
  float dzdx = (hxp - hxm) / (2.0 * uSpacing) * uExaggeration;
  float dzdy = (hyp - hym) / (2.0 * uSpacing) * uExaggeration;
  vec3 normal = normalize(vec3(-dzdx, -dzdy, 1.0));
  // Light from the upper left (north-west in the output orientation), altitude 45 deg
  vec3 light = normalize(vec3(-0.5, -0.5, 0.70710678));
  float shade = max(dot(normal, light), 0.0);

  vec3 rgb;
  if (uRealistic) {
    vec2 pm = (g - uPadding) * uSpacing;
    float fw = max(fwidth(pm.x), fwidth(pm.y));
    // True slope for the ground types; the shading keeps the exaggerated normal like the other modes
    float slope = length(vec2(dzdx, dzdy)) / max(uExaggeration, 1e-6);
    // Concavity over the wide radius only (valley floors and ridges): the narrow gullies would show as streaks
    const float RW = REAL_CURVE_WIDE;
    float kWide = (0.25 * (finalHeightAt(g + vec2(RW, 0.0)) + finalHeightAt(g - vec2(RW, 0.0))
      + finalHeightAt(g + vec2(0.0, RW)) + finalHeightAt(g - vec2(0.0, RW))) - h) / (RW * uSpacing);
    vec3 ground = realisticLand(h, slope, kWide, pm, fw);
    float lit = 0.3 + 0.85 * shade;
    if (uHasWater) {
      // Sand on low ground by the ocean
      float toOcean = bilinear(uToOcean, g);
      float beach = (1.0 - smoothstep(0.5 * REAL_BEACH_M, REAL_BEACH_M, toOcean)) * (1.0 - smoothstep(0.5 * REAL_BEACH_TOP, REAL_BEACH_TOP, h)) * (1.0 - smoothstep(0.3, 0.6, slope));
      ground = mix(ground, REAL_SAND, beach);
      // Wet sediment under any water (d < 0 in the water)
      float wet = smoothstep(0.0, uSpacing, -bilinear(uSdf, g));
      ground = mix(ground, REAL_SEDIMENT_SHALLOW, wet);
    }
    // Below the lowest land: sediment darkening with depth, like the rock of the color mode
    float below = uLandMin - h;
    float depthT = clamp(below / max(uLandMin - uMinHeight, 1.0), 0.0, 1.0);
    vec3 bed = mix(REAL_SEDIMENT_SHALLOW, REAL_SEDIMENT_DEEP, pow(depthT, 0.7));
    rgb = mix(ground, bed, smoothstep(0.0, ROCK_BLEND_M, below)) * lit;
  } else if (uLandRamp) {
    float landT = clamp((h - uLandMin) / max(uMaxHeight - uLandMin, 1.0), 0.0, 1.0);
    vec3 land = texture(uRamp, vec2(landT, 0.5)).rgb * 0.6 + vec3(shade) * 0.4;
    // Rock: darker with depth, from the lowest land to the lowest height of the area (like the land colors up to
    // the highest), in one color without a pattern. The shading multiplies the color (instead of adding white like
    // on land) so that the relief of the seabed reads clearly
    float below = uLandMin - h;
    float depthT = clamp(below / max(uLandMin - uMinHeight, 1.0), 0.0, 1.0);
    vec3 rock = mix(ROCK_SHALLOW, ROCK_DEEP, pow(depthT, 0.7));
    rock *= 0.6 + 0.6 * shade;
    rgb = mix(land, rock, smoothstep(0.0, ROCK_BLEND_M, below));
  } else {
    float t = clamp((h - uMinHeight) / max(uMaxHeight - uMinHeight, 1e-6), 0.0, 1.0);
    rgb = texture(uRamp, vec2(t, 0.5)).rgb * 0.6 + vec3(shade) * 0.4;
  }

  // Elevation contours of the final heights, under the check overlays
  if (uContourStep > 0.0) {
    float line = lineAt(h, uContourStep, CONTOUR_WIDTH);
    if (uContourStep < CONTOUR_INDEX_M) line = max(line, lineAt(h, CONTOUR_INDEX_M, CONTOUR_INDEX_WIDTH));
    rgb = uLandRamp
      ? mix(rgb, CONTOUR_COLOR_LAND, line * CONTOUR_ALPHA_LAND)
      : mix(rgb, CONTOUR_COLOR_GRAY, line * CONTOUR_ALPHA_GRAY);
  }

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
  if (uShowCorrection && uUseCorrection) {
    float c = bilinear(uCorrection, g);
    // White: where the correction starts (0 m); orange: 10 m and deeper
    vec3 lc = c < 5.0 ? vec3(1.0) : vec3(1.0, 0.55, 0.1);
    rgb = mix(rgb, lc, correctionContour(c, 2.0) * 0.9);
  }
  gl_FragColor = vec4(rgb, 1.0);
}
`

/**
 * Water surface height (m) at continuous sample index g: the sea at 0 m (ocean base, user decision 2026-12-04); fresh
 * water at the preview DEM height before the water stages (ADR 0005 §21), pulled to 0 m towards the estuary over the ocean
 * band width like the carving base (user decision 2026-12-05)
 */
const waterSurface = /* glsl */ `
/** Smallest d_m of the 4 surrounding samples (land samples hold NO_SHORE_M, so this picks the water ones) */
float estuaryAt(vec2 g) {
  vec2 c = clamp(g, vec2(0.0), vec2(uSide - 1.0));
  ivec2 i0 = ivec2(floor(c));
  ivec2 i1 = min(i0 + 1, ivec2(int(uSide) - 1));
  return min(min(texelFetch(uEstuary, i0, 0).r, texelFetch(uEstuary, ivec2(i1.x, i0.y), 0).r),
    min(texelFetch(uEstuary, ivec2(i0.x, i1.y), 0).r, texelFetch(uEstuary, i1, 0).r));
}

float surfaceAt(vec2 g, bool fresh) {
  if (!fresh) return 0.0;
  float s = heightAt(g);
  if (uWaterStage && uWidthOcean > 0.0) s *= smoothstep(0.0, 1.0, estuaryAt(g) / uWidthOcean);
  return s;
}
`

/**
 * Water surface: the water polygons drawn as a semi-transparent mesh over the terrain (user decision 2026-12-04).
 * Vertex positions are grid coordinates; the surface height is surfaceAt
 */
export const waterVertexShader = /* glsl */ `
${common}
${waterStage}
${waterSurface}
uniform float uDisplace;
uniform float uExaggeration;
uniform float uUnitsPerMeter;
/** Side of the plane in scene units */
uniform float uSize;

attribute float aType;
/** Position on the area (0..1 inside); the mesh also covers the fetch padding, which is cut in the fragment shader */
varying vec2 vArea;
/** Grid coordinates (samples) */
varying vec2 vGrid;

void main() {
  vec2 g = position.xy;
  float u = (g.x - uPadding) / (uInner - 1.0);
  float v = 1.0 - (g.y - uPadding) / (uInner - 1.0);
  float surface = surfaceAt(g, aType > 1.5);
  vec3 p = vec3((u - 0.5) * uSize, (v - 0.5) * uSize, surface * uExaggeration * uUnitsPerMeter * uDisplace);
  vArea = vec2(u, v);
  vGrid = g;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`

/**
 * Water surface color, display only (nothing here reaches the output): the set color at the set opacity everywhere,
 * whatever the depth or the camera
 */
export const waterFragmentShader = /* glsl */ `
${common}
${waterStage}
uniform float uOpacity;
/** Correction editing: shade the water by the area depth correction */
uniform bool uCorrectionShade;
/** 1 in 3D, 0 in 2D */
uniform float uDisplace;
/** Water color (0..1, as written: no color space conversion, like the ramp) */
uniform vec3 uWaterColor;
varying vec2 vArea;
varying vec2 vGrid;

/** Correction for a full shade (m): DEPTH_CORRECTION_LIMIT */
const float SHADE_FULL_M = ${glsl(DEPTH_CORRECTION_LIMIT)};

void main() {
  // Only the area: the water polygons reach into the fetch padding around it, where the terrain is not drawn
  if (any(lessThan(vArea, vec2(0.0))) || any(greaterThan(vArea, vec2(1.0)))) discard;
  vec3 color = uWaterColor;
  float alpha = uOpacity;
  // Correction editing: the blue gets darker with the correction (user decision 2026-12-07). More opaque too in 2D
  // only: in 3D the water stays see-through so that the carved bottom shows (user decision 2026-12-07)
  if (uCorrectionShade) {
    float k = clamp(bilinear(uCorrection, vGrid) / SHADE_FULL_M, 0.0, 1.0);
    color = mix(color, vec3(0.02, 0.05, 0.16), k);
    if (uDisplace < 0.5) alpha = mix(alpha, 0.85, k);
  }
  gl_FragColor = vec4(color, alpha);
}
`

/**
 * Sides of the water along the area edges (3D only), so that the water looks filled down to the bottom instead of a
 * sheet floating over the carved terrain. Each wall vertex sits on the area edge: the bottom one at the final height
 * (the terrain's edge), the top one at the water surface where the edge sample is water, or at the bottom on land
 * (no wall)
 */
export const waterWallVertexShader = /* glsl */ `
${common}
${waterStage}
${waterSurface}
uniform float uExaggeration;
uniform float uUnitsPerMeter;
/** Side of the plane in scene units */
uniform float uSize;
/** Relief: 1 in 3D, eased to 0 while switching to 2D (flat) */
uniform float uDisplace;

/** 1 where the edge sample is water; height above the bottom of the wall in scene units (for the rim) */
varying float vWater;
varying float vFromTop;

void main() {
  vec2 g = position.xy;
  int m = maskAtSample(ivec2(clamp(floor(g + 0.5), vec2(0.0), vec2(uSide - 1.0))));
  bool water = (m & 3) != 0;
  float bottom = finalHeightAt(g);
  float top = water ? max(surfaceAt(g, (m & 1) == 0), bottom) : bottom;
  float h = mix(bottom, top, position.z);
  vWater = water ? 1.0 : 0.0;
  vFromTop = (top - h) * uExaggeration * uUnitsPerMeter * uDisplace;
  float u = (g.x - uPadding) / (uInner - 1.0);
  float v = 1.0 - (g.y - uPadding) / (uInner - 1.0);
  vec3 p = vec3((u - 0.5) * uSize, (v - 0.5) * uSize, h * uExaggeration * uUnitsPerMeter * uDisplace);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`

/**
 * Water seen from the side, in the set color. A view through the side crosses more water than a view down through
 * the surface, so the side is as opaque as WALL_LAYERS layers of the set opacity. A thin light rim marks the surface
 * along the top edge, so that the water reads as filled up to the brim even when it is clear
 */
export const waterWallFragmentShader = /* glsl */ `
precision highp float;
uniform float uOpacity;
uniform vec3 uWaterColor;
varying float vWater;
varying float vFromTop;

/** Layers of the set opacity seen through the side */
const float WALL_LAYERS = 1.5;
/** Width of the surface rim (screen pixels) and its color */
const float RIM_PX = 1.5;
const vec3 RIM = vec3(0.75, 0.85, 0.95);

void main() {
  if (vWater < 0.5) discard;
  float alpha = 1.0 - pow(1.0 - uOpacity, WALL_LAYERS);
  float rim = 1.0 - smoothstep(0.0, RIM_PX, vFromTop / max(fwidth(vFromTop), 1e-9));
  gl_FragColor = vec4(mix(uWaterColor, RIM, rim * 0.7), max(alpha, rim * 0.8));
}
`

/**
 * Cross-section of the ground along the area edges (3D only), like the side of a diorama: from the terrain's edge
 * (final height) down to a base below the lowest point of the color range, in one color. Display only
 */
export const strataVertexShader = /* glsl */ `
${common}
${waterStage}
uniform float uExaggeration;
uniform float uUnitsPerMeter;
/** Side of the plane in scene units */
uniform float uSize;
/** Relief: 1 in 3D, eased to 0 while switching to 2D (flat) */
uniform float uDisplace;
uniform float uMinHeight;
uniform float uMaxHeight;

attribute float aFace;
/** Face of the edge: 0 north, 1 east, 2 south, 3 west */
varying float vFace;

void main() {
  vec2 g = position.xy;
  float top = finalHeightAt(g);
  float base = uMinHeight - max(0.08 * (uMaxHeight - uMinHeight), 20.0);
  float h = mix(base, top, position.z);
  vFace = aFace;
  float u = (g.x - uPadding) / (uInner - 1.0);
  float v = 1.0 - (g.y - uPadding) / (uInner - 1.0);
  vec3 p = vec3((u - 0.5) * uSize, (v - 0.5) * uSize, h * uExaggeration * uUnitsPerMeter * uDisplace);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`

export const strataFragmentShader = /* glsl */ `
precision highp float;
varying float vFace;

/** Ground color of the cross-section */
const vec3 GROUND = vec3(0.54, 0.44, 0.31);

void main() {
  // Light from the north-west like the terrain: the north and west faces are lit, the east and south ones in shade
  gl_FragColor = vec4(GROUND * (vFace < 0.5 || vFace > 2.5 ? 0.9 : 0.65), 1.0);
}
`
