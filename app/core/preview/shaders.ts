/**
 * GLSL for the terrain preview (ADR 0008 "3D preview design notes", ADR 0015 §3 / §6).
 * Heights are an R32F texture read with texelFetch; bilinear interpolation is done in the shader
 * because iOS cannot filter float textures (findings/mobile-gpu-preview.md).
 */

import { DEPTH_CORRECTION_LIMIT } from '~/core/water/depthCorrection'
import { SEA_REACH, WATER_TYPES } from './seaReach'
import { CANOPY_CROWNS } from './canopyCrowns'
import { cardThinningGlsl } from './cardThinning'
import { COVER_LEVELS } from './coverThresholds'
import { REACH_HEIGHT_SHARE } from './forestTuning'
import { CHUNK } from './terrainMesh'
import { GROUND_MATERIALS } from '~/types/preview'
import { FRESH_BANK_MIN_PX } from '~/core/water/profile'
import { LINE_CORE_PX, LINE_FALLOFF_PX, LINE_MARGIN_PX, THIN_FADE_START_PX, THIN_FULL_WIDTH_PX, THIN_MAX_WIDTH_PX, THIN_SLOPE_PX } from '~/core/water/thin'

/** Color of the sky at the horizon and of the haze */
const SKY_HORIZON = 'vec3(0.66, 0.73, 0.82)'

/** Number as a GLSL float literal */
const glsl = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v))

/** How far inside the correction's clamp range (m) the 0 m and limit contour lines are drawn */
const CONTOUR_EDGE_M = 0.5

/** Side (m) of the cells of the trees, at most one in each; the cells double with the distance (trees) */
export const TREE_CELL_M = 12
/** Cells are counted from here */
export const TREE_CELL_ORIGIN = 4096

const common = /* glsl */ `
/** Height (m) of the sea: 0, or lower for an inland sea (core/water/seaLevel.ts) */
uniform float uSeaLevel;
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uHeight;
/** Full width and height of the grid (inner + 2 * padding) */
uniform vec2 uSide;
/** Padding (px) on each side */
uniform float uPadding;
/** Inner width and height */
uniform vec2 uInner;
/** Samples per cell of the finest 3D mesh (terrainMesh.ts) */
uniform vec2 uMeshCell;

/** Bilinear sample of a float texture at continuous sample index g; sample i is the texel i (not i + 0.5) */
float bilinear(sampler2D tex, vec2 g) {
  vec2 c = clamp(g, vec2(0.0), uSide - 1.0);
  vec2 f = floor(c);
  vec2 t = c - f;
  ivec2 i0 = ivec2(f);
  ivec2 i1 = min(i0 + 1, ivec2(uSide) - 1);
  float h00 = texelFetch(tex, i0, 0).r;
  float h10 = texelFetch(tex, ivec2(i1.x, i0.y), 0).r;
  float h01 = texelFetch(tex, ivec2(i0.x, i1.y), 0).r;
  float h11 = texelFetch(tex, i1, 0).r;
  return mix(mix(h00, h10, t.x), mix(h01, h11, t.x), t.y);
}

float heightAt(vec2 g) {
  return bilinear(uHeight, g);
}

/**
 * Sample index of vertex k (column, row) of the 3D mesh: on a sample (meshSample in meshLimits.ts). Between two of them it
 * would cut off the edge of a steep bank and lie below the water beside it
 */
vec2 meshSample(vec2 k) {
  return uPadding + floor(k * uMeshCell + 0.499);
}

/** Plane uv (v = 1 at the top edge) to sample index of the inner region */
vec2 uvToSample(vec2 uv) {
  return uPadding + vec2(uv.x, 1.0 - uv.y) * (uInner - 1.0);
}
`

/** Channels of the water lines (ADR 0005 §26) and of the thin water (§25), and how far their water goes; after uSpacing */
const channels = /* glsl */ `
/** r: distance to the nearest waterway segment (m); g, only with uThinWater: the edge of the thin water (m; thinEdge.ts) */
uniform sampler2D uLineDist;
uniform bool uWaterLines;
uniform float uLineWidth;
uniform bool uThinWater;

/** Half width (m) of the flat bottom of the channel of a water line */
float lineCore() {
  return max(${glsl(LINE_CORE_PX)} * uSpacing, 0.5 * uLineWidth);
}

/** Distance (m) beyond the flat bottom of the nearest channel at continuous sample index g: x of a water line, y of thin water; far away without them */
vec2 channelEdges(vec2 g) {
  if (!uWaterLines && !uThinWater) return vec2(1e9);
  // Up to a little beyond the reach of buildLineDistance, where it holds no distance
  vec2 far = vec2(${glsl(LINE_FALLOFF_PX + LINE_MARGIN_PX)}, ${glsl(THIN_SLOPE_PX + LINE_MARGIN_PX)}) * uSpacing;
  vec2 core = vec2(lineCore(), 0.0);
  vec2 c = clamp(g, vec2(0.0), uSide - 1.0);
  ivec2 i0 = ivec2(c);
  ivec2 i1 = min(i0 + 1, ivec2(uSide) - 1);
  vec2 t = fract(c);
  vec2 e = mix(
    mix(min(texelFetch(uLineDist, i0, 0).rg - core, far), min(texelFetch(uLineDist, ivec2(i1.x, i0.y), 0).rg - core, far), t.x),
    mix(min(texelFetch(uLineDist, ivec2(i0.x, i1.y), 0).rg - core, far), min(texelFetch(uLineDist, i1, 0).rg - core, far), t.x), t.y);
  return vec2(uWaterLines ? e.x : 1e9, uThinWater ? e.y : 1e9);
}

/** Cover 0..1 of the water in the channels at a distance of channelEdges, ending on their sides; grow widens it (samples) */
float channelCoverOf(float edge, float grow) {
  return 1.0 - smoothstep((0.25 + grow) * uSpacing, (0.75 + grow) * uSpacing, edge);
}

/** How far (samples) the water of a channel may go beyond channelCoverOf, up its sides to where they reach the surface */
const float CHANNEL_RISE = 1.25;

/** channelCoverOf the nearest channel at continuous sample index g */
float channelCover(vec2 g, float grow) {
  vec2 e = channelEdges(g);
  return channelCoverOf(min(e.x, e.y), grow);
}
`

/**
 * Water stages for the test (ADR 0005 §22, ADR 0015 stages 6 and 7), evaluated at each sample and then
 * interpolated, like the game interpolates the output samples.
 * Stage 6 (simplified): target depth T = ocean / fresh water depth, or −B of the bathymetry for the ocean where it is deeper
 * (ADR 0005 §22, ADR 0006), plus the area correction C (ADR 0007), clamped to T ≥ 0.
 * Stage 7: water side h = base − T × P(|d| / W) (base: the sea level for the ocean, DEM for fresh water); land side h = DEM + F × min(P_ocean(toOcean / Wl), P_fresh(toFresh / Wl)).
 * P: profiles with free control points (ADR 0005 §14), sampled from a table.
 * The fresh water band is at least FRESH_BANK_MIN_PX samples wide, then half of what is added lies on the land (§30).
 * Estuary (§24): on fresh water h = mix(sea level, DEM, s) − mix(Δ_ocean, Δ_fresh, s), s = smoothstep(d_m / W_ocean).
 */
const waterStage = /* glsl */ `
uniform sampler2D uWaterMask;
uniform sampler2D uSdf;
uniform sampler2D uToOcean;
uniform sampler2D uToFresh;
uniform bool uWaterStage;
/** There is sea on the grid: its surface lies at uSeaLevel, over its polygons and on over lower ground beside them */
uniform bool uHasOcean;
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
/** Estuary distance d_m (m; ADR 0005 §19 / §24) on water samples, channel estuary distance d_c (m; §28) on land samples */
uniform sampler2D uEstuary;
/** Water narrower than the grid (ADR 0005 §25): distance to the centerline point and its half width (m) */
uniform sampler2D uThinDist;
uniform sampler2D uThinHalf;
/** Sample spacing (m) */
uniform float uSpacing;
${channels}
/** Profile curves P(t) as a 256 x 4 R32F table: rows ocean water, ocean land, fresh water, fresh land */
uniform sampler2D uProfile;

int maskAtSample(ivec2 i) {
  return int(texelFetch(uWaterMask, i, 0).r * 255.0 + 0.5) & ${WATER_TYPES};
}

/** Whether ground below the sea level at continuous sample index g is under the sea: only what is connected to it (seaReach.ts) */
bool seaReaches(vec2 g) {
  ivec2 i = ivec2(clamp(floor(g + 0.5), vec2(0.0), uSide - 1.0));
  return uHasOcean && (int(texelFetch(uWaterMask, i, 0).r * 255.0 + 0.5) & ${SEA_REACH}) != 0;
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
 * Channel through fresh water narrower than the grid (ADR 0005 §25) at a sample: (weight k, fresh profile at the half
 * width, half width). The channel is as deep as the fresh profile at the half width, i.e. the depth the river centre
 * would get on a fine enough grid, and shallower in proportion where the water is narrower than ${THIN_FULL_WIDTH_PX} px. The weight k falls off
 * over ${THIN_SLOPE_PX} px around the bank (from the centerline on, where the water is narrower), wide enough not to break between samples or to show
 * their steps; fades out for widths from ${THIN_FADE_START_PX} to ${THIN_MAX_WIDTH_PX} px, where the mask resolves the water. k = 0 where there is none
 */
vec3 thinChannel(ivec2 i) {
  if (!uThinWater) return vec3(0.0);
  float dist = texelFetch(uThinDist, i, 0).r;
  if (dist >= 1e5) return vec3(0.0);
  float hw = texelFetch(uThinHalf, i, 0).r;
  float core = max(hw - ${glsl(THIN_SLOPE_PX / 2)} * uSpacing, 0.0);
  float k = 1.0 - smoothstep(core, core + ${glsl(THIN_SLOPE_PX)} * uSpacing, dist);
  float fade = 1.0 - smoothstep(${glsl(THIN_FADE_START_PX)}, ${glsl(THIN_MAX_WIDTH_PX)}, 2.0 * hw / uSpacing);
  float p = uWidthFresh > 0.0 ? profile(2, hw / uWidthFresh) : 1.0;
  return vec3(k * fade, p * min(2.0 * hw / (${glsl(THIN_FULL_WIDTH_PX)} * uSpacing), 1.0), hw);
}

/**
 * Channel along waterway lines (ADR 0005 §26), with the half width from the line width setting: k = 1 inside the core (at
 * least ${LINE_CORE_PX} px, or the half width), falling off over ${LINE_FALLOFF_PX} px
 */
vec3 lineChannel(ivec2 i) {
  if (!uWaterLines) return vec3(0.0);
  float dist = texelFetch(uLineDist, i, 0).r;
  if (dist >= 1e5) return vec3(0.0);
  float core = lineCore();
  float k = 1.0 - smoothstep(core, core + ${glsl(LINE_FALLOFF_PX)} * uSpacing, dist);
  float hw = 0.5 * uLineWidth;
  float p = uWidthFresh > 0.0 ? profile(2, hw / uWidthFresh) : 1.0;
  return vec3(k, p, hw);
}

/** How far (m) the fresh water bank reaches beyond the shoreline to either side of its band (ADR 0005 §30), 0 where the band is wide enough */
float bankSpread() {
  return uWidthFresh > 0.0 ? 0.5 * max(${glsl(FRESH_BANK_MIN_PX)} * uSpacing - uWidthFresh, 0.0) : 0.0;
}

/** Fresh profile at the distance d (m) from the shoreline into the water, negative on land */
float freshBank(float d) {
  float e = bankSpread();
  return uWidthFresh > 0.0 ? profile(2, (d + e) / (uWidthFresh + 2.0 * e)) : 1.0;
}

/**
 * Lowering of the land beside fresh water: the part of the bank beyond the shoreline (ADR 0005 §30). Towards the estuary
 * it goes with the water's own lowering, by the smallest d_m of the fresh water samples around; 0 without one
 */
float bankLowering(ivec2 i, float tF) {
  float d = texelFetch(uToFresh, i, 0).r;
  if (d >= bankSpread()) return 0.0;
  float dm = -1.0;
  for (int k = 0; k < 9; k++) {
    ivec2 n = clamp(i + ivec2(k % 3 - 1, k / 3 - 1), ivec2(0), ivec2(uSide) - 1);
    if ((maskAtSample(n) & 3) != 2) continue;
    float v = texelFetch(uEstuary, n, 0).r;
    dm = dm < 0.0 ? v : min(dm, v);
  }
  return dm < 0.0 ? 0.0 : tF * freshBank(-d) * estuaryWeight(dm);
}

/** Lowering of the channels in fresh water: Δ = T_f × P_f(half width / W_f) × k */
float channelsInWater(ivec2 i, float tF) {
  vec3 t = thinChannel(i);
  vec3 l = lineChannel(i);
  return max(tF * t.y * t.x, tF * l.y * l.x);
}

/**
 * Lowering of the channels on land (ADR 0005 §28), and how far their water surface comes down towards the sea (the
 * share of the height of the land given up). Towards the sea, through channels that reach it (channel estuary
 * distance d_c), the channel centre moves from DEM − Δ_f to the ocean profile at the half width, as fresh water
 * polygons do (§24): centre = mix(sea level, land, s) − mix(Δ_o, Δ_f, s), s = smoothstep(d_c / W_o). The walls follow with the weight
 * k and never rise above the ground: Δ = k × max(mix(land − sea level + Δ_o, Δ_f, s), 0)
 */
vec2 channelsOnLand(ivec2 i, float land, float tF, float c) {
  vec3 t = thinChannel(i);
  vec3 l = lineChannel(i);
  if (t.x <= 0.0 && l.x <= 0.0) return vec2(0.0);
  float s = estuaryWeight(texelFetch(uEstuary, i, 0).r); // d_c on land
  float tO = 0.0;
  if (s < 1.0) tO = max((uUseBathymetry ? max(uSeaLevel - texelFetch(uBathymetry, i, 0).r, uDepthOcean) : uDepthOcean) + c, 0.0);
  float pT = uWidthOcean > 0.0 ? profile(0, t.z / uWidthOcean) : 1.0;
  float pL = uWidthOcean > 0.0 ? profile(0, l.z / uWidthOcean) : 1.0;
  float dT = t.x * max(mix(land - uSeaLevel + tO * pT, tF * t.y, s), 0.0);
  float dL = l.x * max(mix(land - uSeaLevel + tO * pL, tF * l.y, s), 0.0);
  return dT >= dL ? vec2(dT, t.x * (1.0 - s)) : vec2(dL, l.x * (1.0 - s));
}

/**
 * Distance (m) from the bank of the thin water and the waterway line channels (their core), for the taper of the land
 * offset: like fresh water polygons, the channels stay at the DEM and only the land beside them is raised
 */
float channelBank(ivec2 i) {
  float b = 1e30;
  if (uThinWater) {
    float dist = texelFetch(uThinDist, i, 0).r;
    if (dist < 1e5) b = max(dist - max(${glsl(LINE_CORE_PX)} * uSpacing, texelFetch(uThinHalf, i, 0).r), 0.0);
  }
  if (uWaterLines) {
    float dist = texelFetch(uLineDist, i, 0).r;
    if (dist < 1e5) b = min(b, max(dist - lineCore(), 0.0));
  }
  return b;
}

/** Land after the land offset (ADR 0005 §22, §27) */
float landHeight(ivec2 i, float h) {
  float land = h;
  if (uLandOffset != 0.0) {
    float so = uLandWidthOcean > 0.0 ? profile(1, texelFetch(uToOcean, i, 0).r / uLandWidthOcean) : 1.0;
    float toFresh = min(texelFetch(uToFresh, i, 0).r, channelBank(i));
    // No band: the offset stops at the shore, as for the polygons (inside the channel core, toFresh = 0)
    float sf = uLandWidthFresh > 0.0 ? profile(3, toFresh / uLandWidthFresh) : (toFresh <= 0.0 ? 0.0 : 1.0);
    land += uLandOffset * min(so, sf);
  }
  return land;
}

/**
 * Lowering by the fresh water polygons and by the channels together: the deeper one, but in the thin water only the
 * channels. The polygon would dig pits there, at the few samples that happen to lie in it. Only this near the
 * centerline, to keep the banks of wider water that the thin water runs into
 */
float withChannels(ivec2 i, float polygon, float channels) {
  float both = max(polygon, channels);
  if (!uThinWater) return both;
  float dist = texelFetch(uThinDist, i, 0).r;
  if (dist >= 1e5) return both;
  float hw = texelFetch(uThinHalf, i, 0).r;
  float thin = 1.0 - smoothstep(${glsl(THIN_FADE_START_PX)}, ${glsl(THIN_MAX_WIDTH_PX)}, 2.0 * hw / uSpacing);
  thin *= 1.0 - smoothstep(hw + 0.25 * uSpacing, hw + 1.25 * uSpacing, dist);
  return mix(both, channels, thin);
}

/** Height of one sample after the water stages */
float stagedSample(ivec2 i) {
  float h = texelFetch(uHeight, i, 0).r;
  if (!uWaterStage) return h;
  int m = maskAtSample(i);
  float d = texelFetch(uSdf, i, 0).r;
  // Stage 6 (simplified): target depths of both types at this sample (the other one is needed at estuaries).
  // Ocean T = −B with bathymetry (reaches the seabed at the band end), at least the depth: the coarse seabed comes up to
  // 0 m near the shore; else the depth; plus the area correction C
  float c = uUseCorrection ? texelFetch(uCorrection, i, 0).r : 0.0;
  float tF = max(uDepthFresh + c, 0.0);
  if ((m & 3) != 0) {
    bool ocean = (m & 1) != 0;
    float tO = max((uUseBathymetry ? max(uSeaLevel - texelFetch(uBathymetry, i, 0).r, uDepthOcean) : uDepthOcean) + c, 0.0);
    // Stage 7: lowering of each type, Δ = T × P(|d| / W) on the union distance d
    float dO = tO * (uWidthOcean > 0.0 ? profile(0, -d / uWidthOcean) : 1.0);
    float dF = tF * freshBank(-d);
    if (ocean) return uSeaLevel - dO; // ocean: from the sea level (user decisions 2026-12-04, 2026-12-19)
    // Fresh water: carved down from the DEM at the same place (user decision 2026-12-04). Towards the estuary,
    // over the ocean water-side band width, both the base and the lowering move to the ocean ones
    // (smoothstep of d_m / W_ocean), so that rivers join the sea without a step and do not dig into the sea
    // (user decisions 2026-12-05). d_m is measured through water from the ocean / fresh water boundary
    float s = estuaryWeight(texelFetch(uEstuary, i, 0).r);
    // The channels move to the ocean profile with the polygon's own lowering (ADR 0005 §28)
    return mix(uSeaLevel, h, s) - mix(dO, withChannels(i, dF, channelsInWater(i, tF)), s);
  }
  if ((m & 4) != 0) return h;
  float land = landHeight(i, h);
  return land - withChannels(i, bankLowering(i, tF), channelsOnLand(i, land, tF, c).x);
}

/**
 * The ground that ends the fresh water surface at a land sample of this final height: where the bank was carved out of the
 * land (bankLowering), the ground before that, so that the surface stays level over the carved part. As lineSurfaceAt, without
 * a positive land offset
 */
float bankTop(ivec2 i, float final) {
  if (!uWaterStage || maskAtSample(i) != 0 || texelFetch(uToFresh, i, 0).r >= bankSpread()) return final;
  float h = texelFetch(uHeight, i, 0).r;
  return max(min(h, landHeight(i, h)), final);
}

#ifdef STAGED_HEIGHTS
/** stagedSample of every sample, drawn once when the heights or the water change (TerrainView) */
uniform sampler2D uStaged;
#endif

/** Final height at continuous sample index g: stages per sample, then bilinear */
float finalHeightAt(vec2 g) {
#ifdef STAGED_HEIGHTS
  return bilinear(uStaged, g);
#else
  vec2 c = clamp(g, vec2(0.0), uSide - 1.0);
  vec2 f = floor(c);
  vec2 t = c - f;
  ivec2 i0 = ivec2(f);
  ivec2 i1 = min(i0 + 1, ivec2(uSide) - 1);
  float h00 = stagedSample(i0);
  float h10 = stagedSample(ivec2(i1.x, i0.y));
  float h01 = stagedSample(ivec2(i0.x, i1.y));
  float h11 = stagedSample(i1);
  return mix(mix(h00, h10, t.x), mix(h01, h11, t.x), t.y);
#endif
}
`

/**
 * Height that decides where the water ends on the land: the mean around g, about a sample wide, so that the shore does not
 * show the steps of the samples
 */
const shoreHeight = /* glsl */ `
float shoreHeightAt(vec2 g) {
  const float R = 0.75;
  return 0.25 * (finalHeightAt(g + vec2(R, R)) + finalHeightAt(g + vec2(-R, R)) + finalHeightAt(g + vec2(R, -R)) + finalHeightAt(g - vec2(R, R)));
}

/** 0..1: the land is raised out of the water, so that the water of a channel ends at its steep sides */
float landRaised() {
  return smoothstep(0.0, 1.0, uLandOffset);
}

/**
 * Height of the ground that ends the fresh water beyond its mapped shoreline: smoothed (shoreHeightAt), but at least the
 * ground itself along thin water and water lines. The mean takes in the channel, deep beside land that is raised or level with the water,
 * and would put a second edge outside that of the water in the channel (LINE). On land that is not raised, the ground as it
 * would be without the channel, by the smooth distance to the shoreline: the samples would show their steps
 */
float freshShoreAt(vec2 g) {
  float h = shoreHeightAt(g);
  if (!uThinWater && !uWaterLines) return h;
  vec2 beyond = channelEdges(g) / uSpacing - vec2(${glsl(LINE_FALLOFF_PX)}, ${glsl(THIN_SLOPE_PX)});
  float along = 1.0 - smoothstep(0.0, ${glsl(LINE_MARGIN_PX)}, min(beyond.x, beyond.y));
  if (along <= 0.0) return h;
  float bank = heightAt(g) - uDepthFresh * freshBank(-bilinear(uSdf, g));
  return mix(h, max(h, mix(bank, finalHeightAt(g), landRaised())), along);
}
`

/** Height of the 3D mesh, which is coarser than the heights: between its vertices it may dip below the water where they do not */
const meshHeight = /* glsl */ `
/** Height of a mesh vertex. sea: ground below the sea level that the sea does not reach counts as level with it */
float meshVertexAt(vec2 g, bool sea) {
  float h = finalHeightAt(g);
  return sea && h < uSeaLevel && !seaReaches(g) ? uSeaLevel : h;
}
float meshHeightAt(vec2 g, bool sea) {
  vec2 i = floor((g - uPadding) / uMeshCell);
  // The vertices are up to half a sample off the even spacing
  i += step(meshSample(i + 1.0), g) - (1.0 - step(meshSample(i), g));
  vec2 from = meshSample(i);
  vec2 f = clamp((g - from) / max(meshSample(i + 1.0) - from, 1.0), 0.0, 1.0);
  // The two triangles of a cell meet on the diagonal from its lower left to its upper right corner
  vec2 near = f.x + f.y < 1.0 ? vec2(0.0) : vec2(1.0);
  vec2 t = abs(f - near);
  float h = meshVertexAt(meshSample(i + near), sea);
  float hx = meshVertexAt(meshSample(i + vec2(1.0 - near.x, near.y)), sea);
  float hy = meshVertexAt(meshSample(i + vec2(near.x, 1.0 - near.y)), sea);
  return h + (hx - h) * t.x + (hy - h) * t.y;
}
`

/** Water stages of every sample into a render target: the heights the preview shaders read, and the read-back for the final height range (TerrainView) */
export const stagedHeightsFragmentShader = /* glsl */ `
${common}
${waterStage}
void main() {
  gl_FragColor = vec4(stagedSample(ivec2(gl_FragCoord.xy)), 0.0, 0.0, 1.0);
}
`

/**
 * Water surface height (m) at continuous sample index g: the sea at uSeaLevel (ocean base, user decision 2026-12-04); fresh
 * water at the preview DEM height before the water stages (ADR 0005 §21), down to the water beside a bank the polygon reaches onto (waterLevel.ts), pulled to the sea level towards the estuary over the ocean
 * band width like the carving base (user decision 2026-12-05)
 */
/**
 * River mouths for the realistic colors: no sand under the water and no foam within this distance (m, at least 6 samples)
 * of fresh water, a thin water or a waterway line channel. After the water stages (their uniforms)
 */
const riverMouths = /* glsl */ `
const float REAL_MOUTH_M = 120.0;

/** 1 away from river mouths, 0 at them */
float awayFromMouths(vec2 g) {
  float r = max(REAL_MOUTH_M, 6.0 * uSpacing);
  float d = bilinear(uToFresh, g);
  ivec2 i = ivec2(clamp(floor(g + 0.5), vec2(0.0), uSide - 1.0));
  if (uThinWater) d = min(d, texelFetch(uThinDist, i, 0).r);
  if (uWaterLines) d = min(d, texelFetch(uLineDist, i, 0).r);
  return smoothstep(r, 2.0 * r, d);
}
`

const waterSurface = /* glsl */ `
/**
 * Smallest d_m of the 4 surrounding samples (d_c on land samples, ADR 0005 §28: thin water polygons over land samples
 * follow their channel; land samples away from channels hold NO_SHORE_M, so this picks the water ones)
 */
float estuaryAt(vec2 g) {
  vec2 c = clamp(g, vec2(0.0), uSide - 1.0);
  ivec2 i0 = ivec2(floor(c));
  ivec2 i1 = min(i0 + 1, ivec2(uSide) - 1);
  return min(min(texelFetch(uEstuary, i0, 0).r, texelFetch(uEstuary, ivec2(i1.x, i0.y), 0).r),
    min(texelFetch(uEstuary, ivec2(i0.x, i1.y), 0).r, texelFetch(uEstuary, i1, 0).r));
}

/** How far the fresh water surface lies below the DEM (m; waterLevel.ts) */
uniform sampler2D uLevelDrop;

float surfaceAt(vec2 g, bool fresh) {
  if (!fresh) return uSeaLevel;
  float s = heightAt(g) - bilinear(uLevelDrop, g);
  if (uWaterStage && uWidthOcean > 0.0) s = mix(uSeaLevel, s, smoothstep(0.0, 1.0, estuaryAt(g) / uWidthOcean));
  return s;
}

/**
 * Surface in a channel (water line, thin water) at a sample: the ground before the channel was cut, so that it follows the valley and fills
 * the channel, down to the water beside it on a steep bank (waterLevel.ts), as the other fresh water. Without a positive land
 * offset, which raises only the land: the surface stays level and ends below its edge.
 * Towards the sea, through channels that reach it, pulled to the sea level like the channel centre (ADR 0005 §28)
 */
float lineSurfaceAt(ivec2 i) {
  int m = maskAtSample(i);
  if ((m & 3) != 0) return surfaceAt(vec2(i), (m & 1) == 0);
  float ground = finalHeightAt(vec2(i));
  if ((m & 4) != 0 || !uWaterStage) return ground;
  float c = uUseCorrection ? texelFetch(uCorrection, i, 0).r : 0.0;
  float h = texelFetch(uHeight, i, 0).r;
  float land = landHeight(i, h);
  vec2 ch = channelsOnLand(i, land, max(uDepthFresh + c, 0.0), c);
  return mix(min(h, land) - texelFetch(uLevelDrop, i, 0).r, uSeaLevel, ch.y);
}

/** Whether the water stands over a land sample carved for the bank, and its level there: that of the highest fresh water beside it, up to the ground before the carving */
bool bankWaterAt(ivec2 i, out float level) {
  level = finalHeightAt(vec2(i));
  float ground = level;
  float top = bankTop(i, ground);
  if (top <= ground + 0.05) return false;
  for (int k = 0; k < 9; k++) {
    ivec2 n = clamp(i + ivec2(k % 3 - 1, k / 3 - 1), ivec2(0), ivec2(uSide) - 1);
    if ((maskAtSample(n) & 3) == 2) level = max(level, min(surfaceAt(vec2(n), true), top));
  }
  return level > ground + 0.05;
}
`

/** No water at the point of waterLevelFragmentShader */
export const NO_WATER = -1e9

/** After waterSurface */
const waterLevel = /* glsl */ `
/** Height of the water surface (m) at continuous sample index g, NO_WATER on land */
float waterLevelAt(vec2 g) {
  int m = maskAtSample(ivec2(clamp(floor(g + 0.5), vec2(0.0), uSide - 1.0)));
  bool fresh = (m & 3) == 2;
  float level = ${glsl(NO_WATER)};
  if (fresh || (m & 1) != 0 || (finalHeightAt(g) < uSeaLevel && seaReaches(g))) level = surfaceAt(g, fresh);
  else if (channelCover(g, CHANNEL_RISE) > 0.0) {
    float surface = lineSurfaceAt(ivec2(g + 0.5));
    if (surface > finalHeightAt(g) + (channelCover(g, 0.0) > 0.0 ? 0.0 : 0.05)) level = surface;
  }
  float bank;
  if (level == ${glsl(NO_WATER)} && bankWaterAt(ivec2(clamp(floor(g + 0.5), vec2(0.0), uSide - 1.0)), bank) && bank > finalHeightAt(g)) level = bank;
  return level;
}
`

/** waterLevelAt one point; read back for the point readout (TerrainView.readPoint) */
export const waterLevelFragmentShader = /* glsl */ `
${common}
${waterStage}
${waterSurface}
${waterLevel}
/** Continuous sample index */
uniform vec2 uPoint;
void main() {
  gl_FragColor = vec4(waterLevelAt(uPoint), 0.0, 0.0, 1.0);
}
`

/** Border of the playable area (playAreaLine.ts): a strip along each side, spread on the screen to its width */
export const playAreaVertexShader = /* glsl */ `
${common}
${waterStage}
${waterSurface}
${waterLevel}
uniform float uDisplace;
uniform float uExaggeration;
uniform float uUnitsPerMeter;
uniform bool uShowWater;
/** Width and height of the plane in scene units */
uniform vec2 uSize;
/** Size of the view and width of the line (CSS px) */
uniform vec2 uViewport;
uniform float uLinePx;
/** The whole side as a vector (samples), and where on it this vertex is (0..1) */
attribute vec3 aAlong;
varying float vAt;
/** Length (CSS px) the whole side would have at the scale here */
varying float vSidePx;

/** The line is brought this much closer to the camera (CSS px and m), so that neither the coarse mesh nor the trees beside it cut it up */
const float CLOSER_PX = 24.0;
const float CLOSER_M = 30.0;
/** The direction is taken over this length (CSS px), not from every bump */
const float SMOOTH_PX = 6.0;

vec2 planeOf(vec2 g) {
  vec2 uv = (g - uPadding) / (uInner - 1.0);
  return vec2(uv.x - 0.5, 0.5 - uv.y) * uSize;
}

/** Position seen from the camera, on the ground or on the water shown over it */
vec4 viewAt(vec2 g) {
  float h = finalHeightAt(g);
  if (uShowWater) h = max(h, waterLevelAt(g));
  return modelViewMatrix * vec4(planeOf(g), h * uExaggeration * uUnitsPerMeter * uDisplace, 1.0);
}

/** Direction on the screen (CSS px, not normalized) from a point into the clip space direction d; right also behind the camera */
vec2 onScreen(vec4 clip, vec4 d) {
  return (d.xy * clip.w - clip.xy * d.w) * 0.5 * uViewport;
}

void main() {
  vec2 g = position.xy;
  vec4 view = viewAt(g);
  vec4 clip = projectionMatrix * view;
  vec4 flatSide = projectionMatrix * modelViewMatrix * vec4(planeOf(g + aAlong.xy) - planeOf(g), 0.0, 0.0);
  float w2 = max(clip.w * clip.w, 1e-12);
  vSidePx = length(onScreen(clip, flatSide)) / w2;
  vAt = aAlong.z;

  float samples = length(aAlong.xy);
  vec2 dir = aAlong.xy / samples * clamp(SMOOTH_PX * samples / max(vSidePx, 1e-3), 1.0, 0.05 * samples + 1.0);
  vec2 s = onScreen(clip, projectionMatrix * (viewAt(g + dir) - viewAt(g - dir)));
  s = length(s) > 1e-9 ? normalize(s) : vec2(1.0, 0.0);
  // The ends reach over the corner by half the width
  float end = aAlong.z <= 0.0 ? -1.0 : aAlong.z >= 1.0 ? 1.0 : 0.0;
  vec2 px = (vec2(-s.y, s.x) * position.z + s * end) * 0.5 * uLinePx;

  float pxUnits = clip.w / (projectionMatrix[1][1] * 0.5 * uViewport.y);
  float away = max(length(view.xyz), 1e-9);
  float closer = min(CLOSER_PX * pxUnits + CLOSER_M * max(uExaggeration, 1.0) * uUnitsPerMeter, 0.5 * away);
  vec4 near = projectionMatrix * vec4(view.xyz * (1.0 - closer / away), 1.0);
  clip.xy += px * 2.0 / uViewport * clip.w;
  if (near.w > 0.0) clip.z = near.z / near.w * clip.w;
  gl_Position = clip;
}
`

export const playAreaFragmentShader = /* glsl */ `
precision highp float;
uniform vec3 uLineColor;
/** Length of a dash with its gap (CSS px), and the share of the dash */
uniform float uPeriodPx;
uniform float uDashShare;
varying float vAt;
varying float vSidePx;

void main() {
  // A power of two of dashes on a side: one in each corner, and those there stay when their number doubles
  float n = exp2(max(floor(log2(max(vSidePx, 1e-3) / uPeriodPx) + 0.5), 0.0));
  float d = abs(fract(vAt * n + 0.5) - 0.5);
  float alpha = clamp((0.5 * uDashShare - d) * vSidePx / n + 0.5, 0.0, 1.0);
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(uLineColor, alpha);
}
`

/**
 * Sun of the realistic colors: from the upper left like the hillshade (north-west in the output orientation), lower
 * than it (35 deg) so that the relief and the shadows read. x = grid i (right), y = grid j (down)
 */
const realisticSun = /* glsl */ `
const vec3 REAL_SUN_DIR = vec3(-0.5792, -0.5792, 0.5736);
`

/**
 * Aerial perspective of the realistic colors (3D only, display only): what lies farther from the camera than it is
 * high above the ground fades towards the color of the haze. Shared by the terrain, the water and the cross-section
 */
const realisticHaze = /* glsl */ `
uniform bool uRealistic;
/** The sky and the haze are on (view controls) */
uniform bool uSky;
/** Distance (m) from which the haze starts: 1.5 times the height of the camera, so that a view straight down and the near ground stay clear */
uniform float uHazeStart;
const vec3 REAL_HAZE = ${SKY_HORIZON};
/** Distance (m) over which the haze grows to 63 % of its most */
const float REAL_HAZE_M = 50000.0;
const float REAL_HAZE_MAX = 0.55;

/** Color c at distance d (m) from the camera, with the relief displace (0 in 2D: no haze) */
vec3 applyHaze(vec3 c, float d, float displace) {
  if (!uRealistic || !uSky || displace <= 0.0) return c;
  return mix(c, REAL_HAZE, REAL_HAZE_MAX * displace * (1.0 - exp(-max(d - uHazeStart, 0.0) / REAL_HAZE_M)));
}
`

/**
 * Heights that do not fit the 16-bit values of the output (user decision 2026-12-28), tinted while the Download tab is
 * open: red where they are cut off at the top, purple where they are written as 0. Half see-through, so that the relief
 * still reads
 */
const heightFit = /* glsl */ `
/** Lowest and highest height (m) that fit (encodeFit); far beyond any height where nothing is to be shown */
uniform vec2 uFitRange;
const vec3 FIT_UNDER = vec3(0.58, 0.24, 0.90);
const vec3 FIT_OVER = vec3(0.92, 0.24, 0.20);
const float FIT_TINT = 0.55;

/** Color c of what stands on the ground of height h (m), which changes by w from pixel to pixel */
vec3 tintUnfit(vec3 c, float h, float w) {
  w = max(w, 1e-3);
  c = mix(c, FIT_UNDER, FIT_TINT * clamp((uFitRange.x - h) / w, 0.0, 1.0));
  return mix(c, FIT_OVER, FIT_TINT * clamp((h - uFitRange.y) / w, 0.0, 1.0));
}
`

/**
 * Sky behind the 3D terrain (realistic colors, display only): one quad over the whole view, drawn first, its color from
 * the elevation of the view ray. The horizon has the color of the haze, so that the far terrain fades into it
 */
export const skyVertexShader = /* glsl */ `
uniform mat4 uProjectionInverse;
uniform mat4 uCameraWorld;
varying vec3 vDir;
void main() {
  vec4 v = uProjectionInverse * vec4(position.xy, 1.0, 1.0);
  vDir = mat3(uCameraWorld) * (v.xyz / v.w);
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

export const skyFragmentShader = /* glsl */ `
precision highp float;
precision highp int;
varying vec3 vDir;
const vec3 HORIZON = ${SKY_HORIZON};
const vec3 ZENITH = vec3(0.32, 0.50, 0.74);
/** Below the horizon (under the floating area): a little darker than the horizon */
const vec3 BELOW = vec3(0.50, 0.56, 0.63);
/**
 * Thin clouds (user decision 2026-12-19): streaks of noise on a far plane above, stretched along one direction, at most
 * CLOUD_MAX over the sky, fading out toward the horizon into the haze
 */
const vec3 CLOUD = vec3(0.93, 0.95, 0.97);
const float CLOUD_MAX = 0.35;
/** Share of the sky the clouds cover (noise level above which they show) and the softness of their edges */
const float CLOUD_LEVEL = 0.45;
const float CLOUD_SOFT = 0.22;

float hash(ivec2 c) {
  uvec2 q = uvec2(c) * uvec2(1597334673u, 3812015801u);
  uint n = (q.x ^ q.y) * 1597334673u;
  return float(n) * (1.0 / 4294967295.0);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  ivec2 c = ivec2(i);
  return mix(mix(hash(c), hash(c + ivec2(1, 0)), u.x), mix(hash(c + ivec2(0, 1)), hash(c + ivec2(1, 1)), u.x), u.y);
}

float clouds(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int k = 0; k < 5; k++) {
    sum += amp * noise(p + 512.0 + float(k) * 31.7);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p;
    amp *= 0.5;
  }
  return sum / 0.96875;
}

void main() {
  vec3 dir = normalize(vDir);
  float e = dir.y;
  vec3 c = e >= 0.0 ? mix(HORIZON, ZENITH, pow(clamp(e, 0.0, 1.0), 0.6)) : mix(HORIZON, BELOW, smoothstep(0.0, 0.4, -e));
  if (e > 0.0) {
    // On a plane above: farther toward the horizon, so the clouds get smaller there as they would
    vec2 p = dir.xz / (e + 0.25) * vec2(1.2, 3.0);
    float cover = smoothstep(CLOUD_LEVEL, CLOUD_LEVEL + CLOUD_SOFT, clouds(p));
    c = mix(c, CLOUD, CLOUD_MAX * cover * smoothstep(0.0, 0.03, e));
  }
  gl_FragColor = vec4(c, 1.0);
}
`

/**
 * Light of the realistic colors at every point of a grid no finer than the samples (TerrainView), drawn when the heights,
 * the water stages or the exaggeration change: r = sunlight not hidden by the terrain toward the sun (cast shadow, soft
 * edge), g = share of the sky seen over the horizon in 8 directions (ambient occlusion). Both with the exaggeration, as
 * shown. The steps grow with the distance, and the march ends once the ray is above the highest height of the area
 */
export const lightFragmentShader = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uHeight;
#ifdef STAGED_HEIGHTS
uniform sampler2D uStaged;
#endif
uniform vec2 uSide;
uniform float uSpacing;
uniform float uExaggeration;
uniform float uMaxHeight;
/** Size of the light texture */
uniform vec2 uLightSize;
${realisticSun}
/** Steps toward the sun and their growth, softness of the shadow edge (rise over run) */
const int SHADOW_STEPS = 48;
const float SHADOW_GROWTH = 1.08;
const float SHADOW_SOFT = 0.07;
/** Steps in each of the 8 directions of the sky and their growth */
const int SKY_STEPS = 10;
const float SKY_GROWTH = 1.5;

/** Final height of a sample (without float render targets: before the water stages) */
float sampleHeight(ivec2 i) {
#ifdef STAGED_HEIGHTS
  return texelFetch(uStaged, i, 0).r;
#else
  return texelFetch(uHeight, i, 0).r;
#endif
}

float nearestHeight(vec2 g) {
  return sampleHeight(ivec2(floor(g + 0.5)));
}

float bilinearHeight(vec2 g) {
  vec2 c = clamp(g, vec2(0.0), uSide - 1.0);
  vec2 f = floor(c);
  vec2 t = c - f;
  ivec2 i0 = ivec2(f);
  ivec2 i1 = min(i0 + 1, ivec2(uSide) - 1);
  return mix(mix(sampleHeight(i0), sampleHeight(ivec2(i1.x, i0.y)), t.x), mix(sampleHeight(ivec2(i0.x, i1.y)), sampleHeight(i1), t.x), t.y);
}

bool inside(vec2 g) {
  return all(greaterThanEqual(g, vec2(0.0))) && all(lessThanEqual(g, uSide - 1.0));
}

void main() {
  vec2 g = gl_FragCoord.xy * uSide / uLightSize - 0.5;
  float h0 = bilinearHeight(g);
  // Rise (m, as shown) per m of run up to the highest height: none of the farther steps can be higher
  float room = max(uMaxHeight - h0, 0.0) * uExaggeration / uSpacing;

  vec2 toSun = normalize(REAL_SUN_DIR.xy);
  float tanSun = REAL_SUN_DIR.z / length(REAL_SUN_DIR.xy);
  float occ = -1.0;
  float d = 0.0;
  float step = 1.0;
  for (int k = 0; k < SHADOW_STEPS; k++) {
    d += step;
    step *= SHADOW_GROWTH;
    vec2 q = g + toSun * d;
    if (!inside(q) || room / d < max(occ, tanSun - SHADOW_SOFT)) break;
    occ = max(occ, (bilinearHeight(q) - h0) * uExaggeration / (d * uSpacing));
  }
  float sun = 1.0 - smoothstep(tanSun - SHADOW_SOFT, tanSun + SHADOW_SOFT, occ);

  float sky = 0.0;
  for (int a = 0; a < 8; a++) {
    float angle = (float(a) + 0.5) * 0.78539816;
    vec2 dir = vec2(cos(angle), sin(angle));
    float m = 0.0;
    d = 0.0;
    step = 1.0;
    for (int k = 0; k < SKY_STEPS; k++) {
      d += step;
      step *= SKY_GROWTH;
      vec2 q = g + dir * d;
      if (!inside(q) || room / d <= m) break;
      m = max(m, (nearestHeight(q) - h0) * uExaggeration / (d * uSpacing));
    }
    // Sky above the horizon of this direction: 1 - sin of its elevation
    sky += 1.0 - m * inversesqrt(1.0 + m * m);
  }
  gl_FragColor = vec4(sun, sky / 8.0, 0.0, 1.0);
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
/** Height of the view (m) at the distance of the vertex: the scale of the rock texture */
varying float vViewMeters;
/** Height (m) of the mesh itself, which is coarser than the heights (3D only: the 2D quad has 4 vertices) */
varying float vMeshHeight;
/** Distance (m) of the vertex from the camera along the view (the haze) */
varying float vDepthM;

#ifdef CHUNKED
/** Column and row of the chunk; its vertices are 0 .. CHUNK (terrainMesh.ts) */
attribute vec2 aChunk;
#endif

void main() {
#ifdef CHUNKED
  // From whole numbers, so that chunks meet in exactly the same points
  vUv = (meshSample(aChunk * ${glsl(CHUNK)} + position.xy) - uPadding) / (uInner - 1.0);
  vUv.y = 1.0 - vUv.y;
  vec3 p = vec3((vUv - 0.5) * (uInner - 1.0) * uSpacing * uUnitsPerMeter, 0.0);
#else
  vUv = uv;
  vec3 p = position;
#endif
  vMeshHeight = finalHeightAt(uvToSample(vUv));
  p.z += vMeshHeight * uExaggeration * uUnitsPerMeter * uDisplace;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  vViewMeters = 2.0 * gl_Position.w / (projectionMatrix[1][1] * uUnitsPerMeter);
  vDepthM = gl_Position.w / uUnitsPerMeter;
}
`

/** Constants and noise of the realistic colors, shared by the terrain and the tree density */
/** Size (m) of the patches of light and color of a closed canopy, and their strength (canopyPatches) */
const CANOPY_CLUMP = 35
const CANOPY_PATCH_STRENGTH = 1

/** Hash and value noise, and the patches of light of a closed canopy, for the terrain and the cards */
const valueNoise = /* glsl */ `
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

/** Patches of light of a closed canopy at position p (m), about -0.8..0.8: smooth, as the cells of canopyDome read as cobbles from afar */
float canopyPatches(vec2 p) {
  const float size = ${glsl(CANOPY_CLUMP)};
  return valueNoise(p / size + 4107.0) + 0.6 * valueNoise(p / (0.45 * size) + 4311.0) - 0.8;
}
`

const realisticCommon = /* glsl */ `
/**
 * Realistic colors (display only), like the terrain in a transport game (user decision 2026-12-15): forest drawn as
 * single trees with clearings of grass, gray-brown rock breaking through in patches on steep slopes and ridges, bare gray
 * rock above the tree line, snow well above it, sand on low ground by the ocean, wet sediment under the water.
 * Picked from the absolute heights (m), the true slope (rise over run, without the exaggeration) and the concavity
 */
const vec3 REAL_GRASS = vec3(0.35, 0.42, 0.21);
const vec3 REAL_GRASS_DRY = vec3(0.46, 0.49, 0.28);
/**
 * The floor of a forest on grass: the ground in the shade of the crowns and under the undergrowth. A factor, so that the
 * color and the pattern of the grass (an image too) stay
 */
const vec3 REAL_FOREST_SHADE = vec3(0.6, 0.66, 0.62);
const vec3 REAL_TREE_DARK = vec3(0.09, 0.15, 0.10);
const vec3 REAL_TREE_LIGHT = vec3(0.23, 0.31, 0.18);
const vec3 REAL_CONIFER_DARK = vec3(0.07, 0.125, 0.09);
const vec3 REAL_CONIFER_LIGHT = vec3(0.21, 0.30, 0.19);
const vec3 REAL_ROCK_DARK = vec3(0.27, 0.25, 0.22);
const vec3 REAL_ROCK = vec3(0.43, 0.40, 0.35);
const vec3 REAL_ROCK_LIGHT = vec3(0.55, 0.52, 0.46);
const vec3 REAL_ROCK_HIGH = vec3(0.52, 0.51, 0.50);
const vec3 REAL_SNOW = vec3(0.94, 0.95, 0.97);
const vec3 REAL_SAND = vec3(0.80, 0.74, 0.57);
/** Sand by a warm sea (uSeaWarmth) */
const vec3 REAL_SAND_WARM = vec3(0.92, 0.88, 0.76);
const vec3 REAL_SEDIMENT_SHALLOW = vec3(0.50, 0.46, 0.35);
const vec3 REAL_SEDIMENT_DEEP = vec3(0.14, 0.17, 0.19);
/** Land cover (ESA WorldCover, fetch/landCover.ts): desert on bare or sparsely grown ground, dry scrub on shrubland */
const vec3 REAL_DESERT = vec3(0.74, 0.62, 0.45);
const vec3 REAL_DESERT_LIGHT = vec3(0.82, 0.73, 0.57);
const vec3 REAL_SCRUB = vec3(0.53, 0.50, 0.35);
/** Grass in a dry land: steppe */
const vec3 REAL_STEPPE = vec3(0.57, 0.54, 0.37);
/** Wetland: damp dark grass with patches of pale reed; the muddy floor of the mangroves */
const vec3 REAL_MARSH = vec3(0.27, 0.33, 0.21);
const vec3 REAL_REED = vec3(0.47, 0.45, 0.29);
const vec3 REAL_MANGROVE_FLOOR = vec3(0.24, 0.25, 0.18);
/**
 * Light on the ground: the sun (warm) where the terrain does not hide it, and the sky (bluish) as much of it as is seen
 * over the horizon. Open level ground gets about the light of before, in full sun
 */
const vec3 REAL_SUN = vec3(0.99, 0.89, 0.70);
const vec3 REAL_SKY = vec3(0.40, 0.45, 0.55);
/** How much the horizon darkens the sky light (ambient occlusion) */
const float REAL_SKY_OCCLUSION = 0.85;
/** Brightness from which the colors roll off softly instead of clipping */
const float REAL_SHOULDER = 0.8;
/** Height (m) of the tree line at the latitude of the area (treeLine.ts) */
uniform float uTreeLine;
/** 1 toward the tropics to 0 toward the poles (seaColor.ts) */
uniform float uSeaWarmth;
/** The snow line above the tree line (m) */
const float REAL_SNOW_ABOVE_TREES = 1000.0;
/** Share of the ground the trees take in a forest; below the noise level REAL_CLEARING there are none */
const float REAL_FOREST_DENSITY = 0.9;
const float REAL_CLEARING = 0.36;
/** Slope (rise over run, plus noise) from which the rock shows */
const float REAL_ROCK_SLOPE = 0.46;
/** Smallest tile of the rock texture (m), and its size as a share of the view height when zoomed out */
const float REAL_ROCK_TILE_M = 80.0;
const float REAL_ROCK_TILE_VIEW = 0.35;
/** Strength of the rock texture: weaker on the light side, so that the rock does not turn white in the sun */
const float REAL_ROCK_TEX_LIGHT = 0.4;
const float REAL_ROCK_TEX_DARK = 0.9;
/** Tree cell (m) */
const float REAL_TREE_M = ${glsl(TREE_CELL_M)};
/** Crown color at the yellow end of its range (factor - 1); the blue-green end is as far the other way */
const vec3 REAL_TREE_TINT = vec3(0.30, 0.08, -0.16);
/** Wavelengths (m) of the two noises that decide where grass, rock and forest lie, and the shift of the second one */
const float REAL_NOISE_COARSE_M = 1600.0;
const float REAL_NOISE_MID_M = 320.0;
const float REAL_NOISE_MID_SHIFT = 7000.0;
/** Beach by the ocean: width (m) and height (m) over which the sand fades out into the grass or the rock */
const float REAL_BEACH_M = 40.0;
const float REAL_BEACH_TOP = 6.0;
/** Rock and sand go on under the water and turn into the bottom color over this depth (m) or distance from the shore (m) */
const float REAL_BED_BLEND_M = 25.0;
const float REAL_BED_BLEND_SHORE_M = 150.0;
/** Mean rise of the land over that distance from which the coast is rock instead of sand (blended up to 4 times as much) */
const float REAL_ROCKY_COAST = 0.1;
/** Sample radius of the concavity */
const float REAL_CURVE_WIDE = 4.0;

/**
 * Land cover of the area, filtered between the samples: r = share of bare or sparsely grown ground, g = share of
 * shrubland or moss, b = share of both over a few km, a = share of snow and ice; below them, one grid height down,
 * r = share of herbaceous wetland, g = share of mangroves (TerrainView stackLandCover). 0 everywhere until it is
 * fetched (grass, as before)
 */
uniform sampler2D uLandCover;
/** How dry the whole area is 0..1 (treeLine.ts aridityWeight): its mountains are dry too, whatever grows on them */
uniform float uAridity;

/**
 * One of the two halves of the land cover texture at grid position g (px), filtered between the samples but never
 * across the halves: 0 = the top (landCoverAt), 1 = the bottom (wetAt)
 */
vec4 landCoverHalf(vec2 g, float lower) {
  vec2 q = clamp(g + 0.5, vec2(0.5), uSide - 0.5);
  return texture(uLandCover, vec2(q.x / uSide.x, (q.y + lower * uSide.y) / (2.0 * uSide.y)));
}

/** Share of herbaceous wetland (x) and of mangroves (y) at grid position g (px) */
vec2 wetAt(vec2 g) {
  return landCoverHalf(g, 1.0).rg;
}

/** Land cover at grid position g (px): x = desert, y = scrub, z = how dry the land around is 0..1, w = snow and ice */
vec4 landCoverAt(vec2 g) {
  vec4 c = landCoverHalf(g, 0.0);
  return vec4(c.rg, max(smoothstep(0.1, 0.5, c.b), uAridity), c.a);
}

/** A land cover share made ragged by the noise e (around 0) where it fades out; 0 and 1 stay as they are */
float raggedCover(float share, float e) {
  return smoothstep(0.15, 0.85, clamp(share + e * 4.0 * share * (1.0 - share), 0.0, 1.0));
}

/**
 * Share of the ground in forest 0..1 at grid position g (px), before the water, the slope and the rock: where the land
 * cover is known, its tree cover, ragged at the edges by the noise e (around 0); elsewhere (no map there, or not fetched)
 * the guess from the height and the noises
 */
float forestShare(vec2 g, float guess, float e) {
  vec2 t = landCoverHalf(g, 1.0).ba;
  float known = smoothstep(0.5, 1.0, t.y);
  if (known <= 0.0) return guess;
  return mix(guess, raggedCover(min(t.x / t.y, 1.0), e), known);
}

${valueNoise}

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
`

/**
 * Shade of the trees on the ground (user, 2026-12-26), where the cards are drawn: the light around (sky) that a tree
 * holds off at its foot, not a shadow cast away from the sun. How dark at the foot (0: none), and how much less of it
 * there is inside a closed canopy (1: none). After treeCells
 */
const treeShadowCommon = /* glsl */ `
uniform float uTreeShadow;
uniform float uTreeShadowInside;
/** How much the shade of the trees one by one is drawn at fw (m per pixel): where it is a few pixels wide */
float shadowEach(float fw) {
  return smoothstep(3.0, 6.0, 8.0 / fw);
}
/** How much of the shadows there is at position p (m): less inside a closed canopy */
float shadowInside(vec2 p) {
  return 1.0 - uTreeShadowInside * canopyClosed(texture(uTreeDensity, (p / uSpacing + uPadding + 0.5) / uSide).r);
}
`

/** The trees of the cells, whether drawn on the ground or as models (nearTrees.ts). Sizes are in cells. After realisticCommon */
const treeCells = /* glsl */ `
/** Tree density, share of conifers and the two large noises of the ground at each sample (treeDensityFragmentShader) */
uniform sampler2D uTreeDensity;
/** Where the models are drawn from, in m on the grid: x right, y down, z up; w = the distance at which they end, 0 without models */
uniform vec4 uTreeEye;
const float CROWN_MIN = 0.31;
const float CROWN_RANGE = 0.24;
const float CONIFER_MIN = 0.27;
const float CONIFER_RANGE = 0.15;
/** Height of the trees over the radius of their crown */
const float ROUND_HEIGHT = 1.75;
const float CONIFER_HEIGHT = 2.5;
/** Most that a tree stays below the full height of its width (share), by itself and by its stand */
const vec2 TREE_LOWER = vec2(0.27, 0.18);
/** Most that the color of a tree leaves the middle of its range, by itself and by its stand */
const vec2 TREE_TINT = vec2(0.7, 0.9);
/** Light that the crowns of a whole stand gain or lose at most */
const float STAND_LIGHT = 0.22;
/**
 * How much wider the crowns grow in a dense forest (share), so that they close into one canopy as seen from above;
 * conifers half as much. Each grows by the square root of it in height. Between these densities
 */
const float CANOPY_WIDEN = 0.45;
const vec2 CANOPY_DENSITY = vec2(0.45, 0.85);
/** The foot of a tree lies in its cell from this share of the side to 1 minus it */
const float FOOT_MARGIN = 0.15;
/** Cells are counted from here, so that those of the padding are positive too (hashCell) */
const float TREE_CELLS = ${glsl(TREE_CELL_ORIGIN)};

/** Sample nearest to position p (m) */
ivec2 sampleOf(vec2 p) {
  return ivec2(clamp(p / uSpacing + uPadding + 0.5, vec2(0.0), uSide - 1.0));
}

/**
 * Whether the tree of this chance stands with its foot at this position (m); conifers: their share there; stand: -1..1,
 * what the trees around have in common. From the noises of the ground, but not along with the clearings: those follow their sum.
 * wide: how much wider (and taller) the crown grows there, 1 and more (CANOPY_WIDEN, for a round crown)
 */
bool treeStands(vec2 foot, float chance, out float conifers, out float stand, out float wide) {
  ivec2 i = sampleOf(foot);
  vec4 t = texelFetch(uTreeDensity, i, 0);
  conifers = t.g;
  wide = 1.0 + CANOPY_WIDEN * smoothstep(CANOPY_DENSITY.x, CANOPY_DENSITY.y, t.r);
  stand = clamp(2.6 * (t.a - t.b), -1.0, 1.0);
  if (chance > t.r) return false;
#ifdef STAGED_HEIGHTS
  // Land that the sea covers: depends on the water stages, which the density does not know
  if (uHasOcean && texelFetch(uStaged, i, 0).r < uSeaLevel + 0.5 && seaReaches(vec2(i))) return false;
#endif
  return true;
}

/**
 * A closed canopy (drawTrees): where the trees are dense, the gaps between the crowns fill with lower crowns, in patches
 * of light and color of clumps of trees. Size (m) of a clump (canopyDome for the clumps, canopyPatches for the patches)
 */
const float CANOPY_CLUMP_M = ${glsl(CANOPY_CLUMP)};
/** Tree density over which the canopy closes */
const vec2 CANOPY_CLOSED = vec2(0.55, 0.85);
/** Light of all crowns (factor) */
const float CANOPY_LIGHT = 1.4;
/**
 * Color of the closed canopy, in units of REAL_TREE_TINT: spread by clump and by stand (STAND_COLOR_M), and the shift of
 * all of it toward yellow-green
 */
const vec3 CANOPY_COLOR = vec3(0.6, 0.7, 0.45);
const float STAND_COLOR_M = 180.0;
/**
 * The canopy on the ground in 2D (CANOPY_2D of forestTuning.ts): its light (factor); the strength of the patches of
 * clumps, and the most it shifts toward yellow (as cardTint)
 */
uniform float uCanopyFarLight;
#define CANOPY_FAR_LIGHT uCanopyFarLight
const float CANOPY_PATCHES = ${glsl(CANOPY_PATCH_STRENGTH)};
const float CANOPY_WARM_MOST = 0.4;
/** Color factor of the canopy on the ground, which measured bluer than the cards */
const vec3 CANOPY_FAR_TINT = vec3(1.06, 1.0, 0.9);
/** Crowns of the canopy on the ground in 2D (canopyCrowns.ts): their size (m) and strength */
const float CANOPY_CROWN_CELL_M = 11.0;
uniform float uCanopyCrownGrain;
#define CANOPY_CROWN_GRAIN uCanopyCrownGrain
/** Lit tips of those crowns: their strength, and their color factor (a lighter green) */
uniform float uCanopyTips;
#define CANOPY_TIPS uCanopyTips
const vec3 CANOPY_TIP_COLOR = vec3(1.2, 1.5, 1.0);

/** How closed the canopy is 0..1 at this tree density */
float canopyClosed(float density) {
  return smoothstep(CANOPY_CLOSED.x, CANOPY_CLOSED.y, density);
}

/**
 * Within the range of the models a closed canopy is clumps of crowns as models (canopyClumps.ts): they stand from the
 * first value of canopyClosed and are full grown at the second. From CLUMP_HIDES on, the trees one by one give way to them
 */
const vec2 CLUMP_CLOSED = vec2(0.5, 0.75);
const float CLUMP_HIDES = 0.6;

/** Whether the tree with its foot at this position (m) is part of a clump of crowns, near enough */
bool inClump(vec2 foot) {
  return canopyClosed(texelFetch(uTreeDensity, sampleOf(foot), 0).r) >= CLUMP_HIDES;
}

/**
 * The dome nearest to position p (m) among domes of about this size (m), jittered, warped and of different sizes so that
 * they do not show as a pattern: x = its light toward the sun (about -1..1, 0 for level ground), y = 0 in the crevice
 * between two to 1, z = a random number of the dome
 */
vec3 canopyDome(vec2 p, float size) {
  vec2 q = p / size + 4096.0 + 1.3 * (vec2(valueNoise(p / (size * 1.9) + 4107.0), valueNoise(p / (size * 1.9) + 4149.0)) - 0.5);
  ivec2 c = ivec2(floor(q));
  float f1 = 9.0;
  float f2 = 9.0;
  vec2 best = vec2(0.0);
  float id = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      ivec2 k = c + ivec2(x, y);
      float h = hashCell(k);
      vec2 d = q - (vec2(k) + 0.15 + 0.7 * vec2(fract(h * 61.7), fract(h * 823.3)));
      float dd = dot(d, d);
      if (dd < f1) {
        f2 = f1;
        f1 = dd;
        best = d;
        id = h;
      } else if (dd < f2) {
        f2 = dd;
      }
    }
  }
  vec2 g = best / (0.8 * (0.65 + 0.55 * fract(id * 311.7)));
  vec3 n = normalize(vec3(g, sqrt(max(1.0 - dot(g, g), 0.04))));
  return vec3(dot(n, REAL_SUN_DIR) - REAL_SUN_DIR.z, smoothstep(0.0, 0.3, sqrt(f2) - sqrt(f1)), id);
}

/** Hue of the patches of a closed canopy at position p (m), -1..1 */
float canopyHue(vec2 p) {
  return 2.0 * valueNoise(p / (1.3 * CANOPY_CLUMP_M) + 4513.0) - 1.0;
}

/** Light of a clump (canopyDome of CANOPY_CLUMP_M), around 0 */
float clumpLight(vec3 dome) {
  return 0.45 * dome.x - 0.3 * (1.0 - dome.y) + 0.15;
}

/**
 * Groves (stands of the forest) of the closed canopy: patches of about this size (m), each with trees of its own height, share of conifers,
 * color and light, so that a forest reads as a forest of stands and not as an even grain. Height: factor, from and range;
 * conifers: shift of the share (clumps only); color: in units of REAL_TREE_TINT; light: factor around 1
 */
const float GROVE_M = 260.0;
const vec2 GROVE_HEIGHT = vec2(0.6, 0.65);
const float GROVE_CONIFER = 0.6;
const float GROVE_COLOR = 0.8;
const float GROVE_LIGHT = 0.15;

/** A random number 0..1 of the grove at position p (m): cells of GROVE_M with warped edges (cheaper than canopyDome) */
float groveOf(vec2 p) {
  vec2 warp = vec2(valueNoise(p / (0.7 * GROVE_M) + 4211.0), valueNoise(p / (0.7 * GROVE_M) + 4253.0)) - 0.5;
  return hashCell(ivec2(floor(p / GROVE_M + 0.6 * warp + 4096.0)));
}

/** Color of a grove (groveOf), in units of REAL_TREE_TINT */
float groveColor(float grove) {
  return GROVE_COLOR * (2.0 * fract(grove * 7.9) - 1.0);
}

/** Light of a grove (groveOf), factor */
float groveLight(float grove) {
  return 1.0 + GROVE_LIGHT * (2.0 * fract(grove * 3.1) - 1.0);
}

/** Color of the closed canopy at position p (m), in units of REAL_TREE_TINT; hue: of the clump -1..1, 0 where it does not show */
float canopyTint(vec2 p, float hue) {
  return CANOPY_COLOR.x * hue + CANOPY_COLOR.y * (2.0 * valueNoise(p / STAND_COLOR_M + 4127.0) - 1.0) + CANOPY_COLOR.z;
}

/** Factor of the color of crowns with this tint (in units of REAL_TREE_TINT): never more than CANOPY_WARM_MOST toward yellow, never red */
vec3 crownTinted(float tint) {
  vec3 t = 1.0 + min(tint, CANOPY_WARM_MOST) * REAL_TREE_TINT;
  t.r = min(t.r, t.g);
  return t;
}

/** Most a card may shift toward warm colors, in units of REAL_TREE_TINT: farther, the leaves looked like autumn; more stood out as bright green (user, 2026-12-22) */
const float CARD_WARM_MOST = 0.1;

/** Color factor of a card for a shift in units of REAL_TREE_TINT: never redder than the leaves of the pictures */
vec3 cardTint(float shift) {
  vec3 t = 1.0 + min(shift, CARD_WARM_MOST) * REAL_TREE_TINT;
  t.r = min(t.r, t.g);
  return t;
}

/** Light of the cards of the groups of trees */
const float GROUP_LIGHT = 1.45;
/** Light of the cards of the trees one by one */
const float CARD_LIGHT = 1.1;

/** The widening of a crown for treeStands' wide (round) or for a conifer */
float widenedBy(float wide, bool conifer) {
  return conifer ? 0.5 + 0.5 * wide : wide;
}

/** A random number 0..1 of the tree, and others made from it */
struct Tree {
  float seed;
  float chance;
  float size;
  vec2 foot;
};

/** The models end between this share of the range and all of it (tuned by eye, forestTuning.ts) */
uniform float uModelReachMin;
#define MODEL_REACH_MIN uModelReachMin

Tree treeOf(ivec2 cell) {
  float r = hashCell(cell);
  return Tree(r, fract(r * 7919.1), fract(r * 97.3), vec2(cell) + FOOT_MARGIN + (1.0 - 2.0 * FOOT_MARGIN) * vec2(fract(r * 61.7), fract(r * 823.3)));
}

/**
 * Distance (m) from the camera that the range of the models and cards is measured in: the height counts for less, else
 * from high up the trees right below would already be in the fade and many show as the round trees of the ground
 */
const float REACH_HEIGHT_SHARE = ${glsl(REACH_HEIGHT_SHARE)};
float reachAway(vec3 d) {
  return length(vec3(d.xy, REACH_HEIGHT_SHARE * d.z));
}

/** Share of the model range (> 1: beyond it) at which the tree with its foot at this position (m) stands. Not all end at the same distance, so that no edge shows */
float modelReach(vec2 foot, float seed, out float away) {
  // Eased: the share of the trees left falls as 1 - smoothstep from MODEL_REACH_MIN to the range (the inverse of
  // smoothstep of a random number), not in a straight line, so that they thin out softly at both ends
  float u = fract(seed * 431.3);
  float most = uTreeEye.w * (MODEL_REACH_MIN + (1.0 - MODEL_REACH_MIN) * (0.5 - sin(asin(1.0 - 2.0 * u) / 3.0)));
  vec2 d = foot - uTreeEye.xy;
  float flat2 = dot(d, d);
  away = 1e9;
  if (flat2 >= most * most) return 2.0;
  float z = finalHeightAt(vec2(sampleOf(foot))) * uExaggeration - uTreeEye.z;
  away = sqrt(flat2 + REACH_HEIGHT_SHARE * REACH_HEIGHT_SHARE * z * z);
  return away / most;
}

float modelReach(vec2 foot, float seed) {
  float away;
  return modelReach(foot, seed, away);
}

/** Whether the tree with its foot at this position (m) is a model, by itself or in a clump (which grows from 3/4 of the range on) */
bool isModel(vec2 foot, float seed) {
  return modelReach(foot, seed) < 1.0 && !inClump(foot);
}
`

/**
 * What the trees need of every sample, into a render target that is drawn once when the heights or the water change
 * (TerrainView): r = tree density, g = share of conifers among the trees, b and a = the coarse and the mid noise of the
 * ground, which the terrain shader would otherwise work out at every pixel of every frame. It reads the density at the
 * foot of each tree, so that a tree is drawn whole or not at all
 */
export const treeDensityFragmentShader = /* glsl */ `
${common}
uniform sampler2D uSdf;
uniform sampler2D uToOcean;
uniform float uSpacing;
uniform bool uHasWater;
${channels}
${realisticCommon}
/**
 * Trees out of the forest (the plains, meadows): their density one by one, and the most that small groves add, of about
 * this size (m)
 */
const float OPEN_TREES = 0.05;
const float OPEN_GROVE = 0.25;
const float OPEN_GROVE_M = 160.0;
const float OPEN_GROVE_SHIFT = 3100.0;
/**
 * Share of the ground that trees take at position p (m): forest up to the tree line with clearings and a few trees out of it, thinner on rock, none on steep ground, by the water
 * and on the beach. From the heights before the water stages, which matter only where no tree stands anyway.
 * coarse, mid: the noises as in realisticLand, in full detail: the zoom does not matter here
 */
float treeDensity(vec2 p, float coarse, float mid) {
  vec2 g = p / uSpacing + uPadding;
  float cover = 1.0;
  float h = heightAt(g);
  float slope = length(vec2(heightAt(g + vec2(1.0, 0.0)) - heightAt(g - vec2(1.0, 0.0)), heightAt(g + vec2(0.0, 1.0)) - heightAt(g - vec2(0.0, 1.0)))) / (2.0 * uSpacing);
  // Mangroves: a dense forest down to the shore, on the beach too and without clearings
  vec2 wet = wetAt(g);
  float mangrove = smoothstep(0.2, 0.6, wet.y);
  if (uHasWater) {
    cover = smoothstep(uSpacing, 2.0 * uSpacing, bilinear(uSdf, g));
    if (cover <= 0.0) return 0.0;
    float toOcean = bilinear(uToOcean, g);
    float beachWidth = max(REAL_BEACH_M, 2.5 * uSpacing);
    float sand = (1.0 - smoothstep(0.1, 1.0, toOcean / beachWidth)) * (1.0 - smoothstep(0.15, 1.0, (h - uSeaLevel) / REAL_BEACH_TOP)) * (1.0 - smoothstep(0.2, 0.7, slope));
    float low = (1.0 - smoothstep(0.5, 2.0, h - uSeaLevel)) * (1.0 - smoothstep(beachWidth, 2.0 * beachWidth, toOcean));
    cover *= mix((1.0 - smoothstep(0.02, 0.3, sand)) * (1.0 - low), 1.0, mangrove);
  }
  cover *= (1.0 - smoothstep(0.9, 1.4, slope)) * (1.0 - channelCover(g, 1.5));
  if (cover <= 0.0) return 0.0;
  // The guess where the land cover is not known: no trees in the desert, few in the scrub and the marsh, none above the
  // tree line, and clearings
  vec4 lc = landCoverAt(g);
  float guess = (1.0 - smoothstep(0.15, 0.6, lc.x)) * (1.0 - 0.75 * smoothstep(0.1, 0.7, lc.y)) * (1.0 - 0.65 * lc.z) * (1.0 - smoothstep(0.1, 0.5, lc.w));
  guess *= 1.0 - 0.85 * smoothstep(0.15, 0.6, wet.x);
  float dense = REAL_FOREST_DENSITY * cover * guess;
  float alt = h - uTreeLine + (coarse - 0.5) * 700.0 + (mid - 0.5) * 300.0;
  guess *= (1.0 - smoothstep(-250.0, 80.0, alt)) * smoothstep(REAL_CLEARING, REAL_CLEARING + 0.16, mid * 0.5 + coarse * 0.5 + 0.25 * min(slope, 0.6) - 0.04);
  float fine = fbm(p, 0.0, 60.0);
  float rs = slope + (mid - 0.5) * 0.9 + (fine - 0.5) * 0.8;
  float rockW = smoothstep(REAL_ROCK_SLOPE, REAL_ROCK_SLOPE + 0.14, rs);
  float forest = REAL_FOREST_DENSITY * cover * (1.0 - 0.7 * rockW) * forestShare(g, guess, (mid - 0.5) * 0.6 + (fine - 0.5) * 0.4);
  // Trees out of the forest, wherever the forest could grow: a few one by one, and small groves
  float open = cover * (1.0 - 0.7 * rockW) * (dense / max(REAL_FOREST_DENSITY * cover, 1e-4)) * (1.0 - smoothstep(-250.0, 80.0, alt));
  float grove = smoothstep(0.62, 0.8, fbm(p + OPEN_GROVE_SHIFT, 0.0, OPEN_GROVE_M));
  forest = max(forest, open * (OPEN_TREES + OPEN_GROVE * grove));
  return mix(forest, dense, mangrove);
}

/** Share of conifers: few far below the tree line, nearly all of the trees toward it. A guess from the height and the latitude, not data */
float coniferShare(float h) {
  return mix(0.06, 0.94, smoothstep(-1300.0, -500.0, h - uTreeLine));
}

void main() {
  vec2 p = (floor(gl_FragCoord.xy) - uPadding) * uSpacing;
  float coarse = fbm(p, 0.0, REAL_NOISE_COARSE_M);
  float mid = fbm(p + REAL_NOISE_MID_SHIFT, 0.0, REAL_NOISE_MID_M);
  gl_FragColor = vec4(treeDensity(p, coarse, mid), coniferShare(texelFetch(uHeight, ivec2(gl_FragCoord.xy), 0).r), coarse, mid);
}
`

export const terrainFragmentShader = /* glsl */ `
${common}
${waterStage}
${waterSurface}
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
${realisticSun}
${realisticHaze}
${heightFit}
/** Sun and sky of the realistic colors (lightFragmentShader), over the whole grid */
uniform sampler2D uLight;
/**
 * Images of the ground, one layer each (ADR 0025). Layer 0: the rock, with its seamless pattern around 0.5 (brightness
 * only) in the alpha; a single 0.5 texel until it is loaded
 */
uniform highp sampler2DArray uGround;
/** Mean colors of the images of the user; a = 1 where the material has one, else 0 (its own colors, as by default) */
uniform vec4 uGroundMean[${GROUND_MATERIALS.length}];
/** Layer of uGround with the crowns of the canopy (canopyCrowns.ts); -1 until it is loaded */
uniform int uCanopyLayer;
/** The canopy drawn on the ground (drawTrees): in 2D, which has no cards; in 3D the cards alone (user, 2026-12-26) */
uniform bool uGroundCanopy;
/** 1 in 3D, 0 in 2D, in between while switching */
uniform float uDisplace;
/** World units per meter (the scene is in km) */
uniform float uUnitsPerMeter;
/** Pixel ratio drawn with over the full one: lower during slow moves (motionRatio.ts) */
uniform float uPixelShare;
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
varying float vViewMeters;
varying float vMeshHeight;
varying float vDepthM;

/** Rock below the lowest land in the color mode: the color just under it and the color it darkens to with depth */
const vec3 ROCK_SHALLOW = vec3(0.50, 0.48, 0.44);
const vec3 ROCK_DEEP = vec3(0.12, 0.12, 0.13);
/** Depth (m) over which the land color at 0 % turns into the rock color, so that the shore does not change abruptly */
const float ROCK_BLEND_M = 10.0;
/**
 * Elevation contour lines (user decision 2026-12-12): thin lines every step and thicker index lines every 100 m, brown
 * over the land colors and white over grayscale, where dark lines sink into the shading, and over the realistic colors
 * (user decision 2026-12-30). There they turn dark where the ground is bright (snow), judged by the colors as lit
 */
const vec3 CONTOUR_COLOR_LAND = vec3(0.42, 0.27, 0.14);
const float CONTOUR_ALPHA_LAND = 0.8;
const vec3 CONTOUR_COLOR_GRAY = vec3(1.0);
const float CONTOUR_ALPHA_GRAY = 0.55;
const vec3 CONTOUR_COLOR_SNOW = vec3(0.16, 0.20, 0.28);
/** Brightness of the ground from which on the lines turn dark, and where they are */
const vec2 CONTOUR_SNOW_FROM = vec2(0.55, 0.68);
/** Line widths (lineAt widthPx) of the contours and of the index contours */
const float CONTOUR_WIDTH = 0.75;
const float CONTOUR_INDEX_WIDTH = 1.5;
/** Interval of the index contours (m); with a contour step of 100 m or more every line is a plain one */
const float CONTOUR_INDEX_M = 100.0;

${realisticCommon}
${riverMouths}
/** How far (m, at least a sample) the sand goes on under the water from the shoreline */
/** Depth (m) at which the sand under the sea ends: by a cold and by a warm sea */
const vec2 REAL_SAND_UNDER = vec2(9.0, 24.0);
/** Sand wet by the waves: about how far from the sea (m), and its brightness */
const float REAL_WET_SAND_M = 7.0;
const float REAL_WET_SAND = 0.84;
/** Widest spacing (m) of the samples that still holds the finest waves of the mid noise (an eighth of it) */
const float BAKED_NOISE_SPACING = 20.0;

${treeCells}
${treeShadowCommon}
/** Where the cards are drawn: the shade of the trees far off, as the mean of it (near, treeShadowFragmentShader) */
uniform bool uTreeShadows;
/** Far off, where the shade of a tree is a few pixels: its mean for each tree density (share of a cell under a tree) */
const float SHADOW_MEAN_COVER = 0.35;

/** Darkening by the trees at position p (m) far off, where their shade is too small to draw; fw: m per pixel */
float treeShadowAt(vec2 p, float fw) {
  if (!uTreeShadows || uTreeShadow <= 0.0) return 0.0;
  float far = 1.0 - shadowEach(fw);
  if (far <= 0.0) return 0.0;
  float mean = 1.0 - exp(-SHADOW_MEAN_COVER * texture(uTreeDensity, (p / uSpacing + uPadding + 0.5) / uSide).r);
  return uTreeShadow * shadowInside(p) * mean * far;
}

/** How much the ground darkens in the shade of the canopy, at the edges of its patches */
const float SHADOW_DARK = 0.38;
/**
 * Open woods on the ground in 2D: the canopy in patches that cover as much of the ground as the trees there would (a share
 * of the tree density, up to CANOPY_CLOSED.y), of clusters (noise of this size, m) and of crowns (canopyCrowns)
 */
const float OPEN_CLUSTER_M = 40.0;
const float OPEN_COVER = 1.0;

/** Grain that keeps a size of a few screen pixels at any zoom */
float grain(vec2 p, float fw) {
  float l = max(log2(fw * 3.0 / 4.0), 0.0);
  float f = exp2(-floor(l)) / 4.0;
  return mix(valueNoise(p * f + 4096.0), valueNoise(p * f * 0.5 + 4096.0), l - floor(l));
}

const int GROUND_ROCK = ${GROUND_MATERIALS.indexOf('rock')};
const int GROUND_GRASS = ${GROUND_MATERIALS.indexOf('grass')};
const int GROUND_SAND = ${GROUND_MATERIALS.indexOf('sand')};
const int GROUND_DESERT = ${GROUND_MATERIALS.indexOf('desert')};
/** Size of the tiles of the images (m) */
const float GROUND_TILE_M = 120.0;
/**
 * View height (m) up to which an image shows in full, and from which on only its mean color is left. The rock goes over
 * to its pattern, which has more contrast than most images, sooner
 */
const vec2 GROUND_FADE_M = vec2(1500.0, 8000.0);
const vec2 GROUND_FADE_ROCK_M = vec2(800.0, 3000.0);

/** Rock texture on one plane (dx, dy: screen derivatives of p): two unrelated scales and angles hide the repeats */
float rockPlane(vec2 p, vec2 dx, vec2 dy, float tile) {
  mat2 r = mat2(0.8, 0.6, -0.6, 0.8) / (tile * 2.7);
  float a = textureGrad(uGround, vec3(p / tile, float(GROUND_ROCK)), dx / tile, dy / tile).a;
  float b = textureGrad(uGround, vec3(r * p + 0.37, float(GROUND_ROCK)), r * dx, r * dy).a;
  return 0.5 + 0.65 * (a - 0.5) + 0.6 * (b - 0.5);
}

/** Rock texture from the three axes with the weights w, so that it does not stretch on cliffs */
float rockTriplanar(vec3 q, vec3 dx, vec3 dy, vec3 w, float tile) {
  float sum = w.z * rockPlane(q.xy, dx.xy, dy.xy, tile);
  if (w.x > 0.01) sum += w.x * rockPlane(q.yz, dx.yz, dy.yz, tile);
  if (w.y > 0.01) sum += w.y * rockPlane(q.xz, dx.xz, dy.xz, tile);
  // Weights left out above count as the mean
  return sum + 0.5 * ((w.x > 0.01 ? 0.0 : w.x) + (w.y > 0.01 ? 0.0 : w.y));
}

/**
 * Rock pattern around 0.5 at position q (m, as shown: with the exaggeration), normal n. The tiles double with the
 * distance like the trees. 2D looks straight down: from the top only
 */
float rockPattern(vec3 q, vec3 dx, vec3 dy, vec3 n) {
  vec3 w = pow(abs(n), vec3(4.0));
  w.xy *= uDisplace;
  w /= w.x + w.y + w.z;
  float l = max(log2(vViewMeters * REAL_ROCK_TILE_VIEW / REAL_ROCK_TILE_M), 0.0);
  float l0 = floor(l);
  float tile = REAL_ROCK_TILE_M * exp2(l0);
  float t = smoothstep(0.3, 0.7, l - l0);
  if (t <= 0.0) return rockTriplanar(q, dx, dy, w, tile);
  if (t >= 1.0) return rockTriplanar(q, dx, dy, w, tile * 2.0);
  return mix(rockTriplanar(q, dx, dy, w, tile), rockTriplanar(q, dx, dy, w, tile * 2.0), t);
}

bool hasGroundImage(int layer) {
  return uGroundMean[layer].a > 0.5;
}

/** Share of the image 0..1, the rest being its mean color */
float groundNear(int layer) {
  vec2 range = log2(layer == GROUND_ROCK ? GROUND_FADE_ROCK_M : GROUND_FADE_M);
  return 1.0 - smoothstep(range.x, range.y, log2(max(vViewMeters, 1.0)));
}

/** Image on one plane less its mean color, from two scales and angles like rockPlane */
vec3 groundPlane(vec2 p, vec2 dx, vec2 dy, int layer) {
  float tile = GROUND_TILE_M;
  mat2 r = mat2(0.8, 0.6, -0.6, 0.8) / (tile * 2.7);
  vec3 mean = uGroundMean[layer].rgb;
  vec3 a = textureGrad(uGround, vec3(p / tile, float(layer)), dx / tile, dy / tile).rgb - mean;
  vec3 b = textureGrad(uGround, vec3(r * p + 0.37, float(layer)), r * dx, r * dy).rgb - mean;
  return 0.65 * a + 0.6 * b;
}

/**
 * Color of the image of a layer at position q (m, as shown), normal n: the image near the camera, its mean color from
 * afar. The rock from three sides like its pattern, the others from the top only. near: groundNear
 */
vec3 groundImage(vec3 q, vec3 dx, vec3 dy, vec3 n, int layer, float near) {
  vec3 mean = uGroundMean[layer].rgb;
  if (near <= 0.0) return mean;
  vec3 w = vec3(0.0, 0.0, 1.0);
  if (layer == GROUND_ROCK) {
    w = pow(abs(n), vec3(4.0));
    w.xy *= uDisplace;
    w /= w.x + w.y + w.z;
  }
  vec3 d = w.z * groundPlane(q.xy, dx.xy, dy.xy, layer);
  if (w.x > 0.01) d += w.x * groundPlane(q.yz, dx.yz, dy.yz, layer);
  if (w.y > 0.01) d += w.y * groundPlane(q.xz, dx.xz, dy.xz, layer);
  return max(mean + near * d, 0.0);
}

/**
 * Ground color of land at height h (m), slope s (rise over run), concavity k (mean height around minus the height,
 * over the distance: > 0 in hollows and valleys, < 0 on ridges), position p (m), fw (m per pixel), normal n (as shown),
 * treeCover: 0 where no trees may grow (by and under the water), else 1; bare: 1 under the water, where no grass grows either
 */
/** Long grass on the grass (user decision 2026-12-22): its light against the lawn, the strength of its tufts and waves */
const float GRASS_LONG_LIGHT = 0.85;
const vec2 GRASS_LONG_TUFTS = vec2(0.9, 0.25);
/** Long grass is a little greener than the lawn color (REAL_GRASS) */
const vec3 GRASS_LONG_TINT = vec3(0.9, 1.0, 0.8);
/** Direction of the wind that lays the grass over, on the grid */
const vec2 GRASS_WIND = vec2(0.8, 0.6);

/**
 * Factor of long grass at position p (m): tufts leaning with the wind with darker gaps (0.5 to 4 m, each fading out
 * before it is finer than the pixels), long waves across the wind, and patches of seed heads and dry tips
 */
vec3 longGrass(vec2 p, float fw) {
  vec2 q = vec2(dot(p, GRASS_WIND), dot(p, vec2(-GRASS_WIND.y, GRASS_WIND.x)));
  // Only the noises that show: far away none of the tufts
  float tufts = 0.0;
  float w = 1.0 - smoothstep(0.25, 0.5, fw / 4.0);
  if (w > 0.0) {
    tufts = 0.35 * (valueNoise(q / vec2(8.0, 4.0) + 6096.0) - 0.5) * w;
    w = 1.0 - smoothstep(0.25, 0.5, fw / 1.4);
    if (w > 0.0) {
      tufts += 0.4 * (valueNoise(q / vec2(2.6, 1.4) + 5096.0) - 0.5) * w;
      w = 1.0 - smoothstep(0.25, 0.5, fw / 0.5);
      if (w > 0.0) tufts += 0.45 * (valueNoise(q / vec2(0.9, 0.5) + 4096.0) - 0.5) * w;
    }
  }
  w = 1.0 - smoothstep(0.25, 0.5, fw / 25.0);
  float wave = w > 0.0 ? w * (valueNoise(q / vec2(18.0, 60.0) + 7096.0) - 0.5) : 0.0;
  float heads = w > 0.0 ? w * smoothstep(0.55, 0.8, valueNoise(p / 25.0 + 8096.0)) : 0.0;
  vec3 c = GRASS_LONG_TINT * (GRASS_LONG_LIGHT * (1.0 + GRASS_LONG_TUFTS.x * tufts + GRASS_LONG_TUFTS.y * wave));
  return c * mix(vec3(1.0), vec3(1.1, 1.02, 0.78), 0.6 * heads + 0.25 * clamp(2.0 * tufts, 0.0, 1.0));
}

vec3 realisticLand(float h, float s, float k, vec2 p, float fw, vec3 n, float treeCover, float bare) {
  // Derivatives outside the branches below (undefined inside them)
  vec3 q = vec3(p, h * uExaggeration);
  vec3 qdx = dFdx(q);
  vec3 qdy = dFdy(q);
  // From the texture, whose mipmaps fade the waves that are finer than the pixels, unless its samples are too far apart
  vec2 noises = texture(uTreeDensity, (p / uSpacing + uPadding + 0.5) / uSide).ba;
  if (uSpacing > BAKED_NOISE_SPACING) noises = vec2(fbm(p, fw, REAL_NOISE_COARSE_M), fbm(p + REAL_NOISE_MID_SHIFT, fw, REAL_NOISE_MID_M));
  float coarse = noises.x;
  float mid = noises.y;
  float fine = fbm(p, fw, 60.0);
  float grit = grain(p, fw);
  // Height above the tree line, ragged
  float alt = h - uTreeLine + (coarse - 0.5) * 700.0 + (mid - 0.5) * 300.0;
  vec3 c = mix(REAL_GRASS, REAL_GRASS_DRY, smoothstep(0.4, 0.7, mid) * 0.6 + 0.4 * smoothstep(-500.0, 100.0, alt));
  // The image takes the variation of the grass
  if (hasGroundImage(GROUND_GRASS)) c *= groundImage(q, qdx, qdy, n, GROUND_GRASS, groundNear(GROUND_GRASS)) / mix(REAL_GRASS, REAL_GRASS_DRY, 0.3);
  // Dry scrub and desert in place of the grass where the land cover says so, ragged where they meet it. Toward the tree
  // line the desert turns into the rock of the heights (WorldCover counts bare mountains as bare ground too)
  vec4 lc = landCoverAt(p / uSpacing + uPadding);
  c = mix(c, REAL_STEPPE, 0.85 * lc.z * (1.0 - smoothstep(-300.0, 0.0, alt)));
  float edge = (mid - 0.5) * 0.6 + (fine - 0.5) * 0.4;
  float scrubW = raggedCover(lc.y, edge);
  float desertW = raggedCover(lc.x, edge);
  vec3 scrub = mix(REAL_SCRUB, REAL_GRASS_DRY, 0.4 * smoothstep(0.3, 0.7, fine));
  vec3 desert = mix(REAL_DESERT, REAL_DESERT_LIGHT, smoothstep(0.3, 0.7, 0.6 * mid + 0.4 * fine));
  // The image takes the variation of the desert
  if (desertW > 0.0 && hasGroundImage(GROUND_DESERT)) desert *= groundImage(q, qdx, qdy, n, GROUND_DESERT, groundNear(GROUND_DESERT)) / mix(REAL_DESERT, REAL_DESERT_LIGHT, 0.5);
  desert = mix(desert, REAL_ROCK, 0.6 * smoothstep(-700.0, -100.0, alt));
  c = mix(c, scrub, scrubW);
  c = mix(c, desert, desertW);
  // Marsh and the floor of the mangroves
  vec2 wet = wetAt(p / uSpacing + uPadding);
  float marshW = raggedCover(wet.x, edge);
  float mangroveW = raggedCover(wet.y, edge);
  c = mix(c, mix(REAL_MARSH, REAL_REED, 0.6 * smoothstep(0.4, 0.75, 0.5 * fine + 0.5 * grit)), marshW);
  c = mix(c, REAL_MANGROVE_FLOOR, mangroveW);
  // Rock breaks through in patches with soft edges on steep ground, and takes over above the tree line
  float rs = s + 0.5 * max(-k, 0.0) + (mid - 0.5) * 0.9 + (fine - 0.5) * 0.8 + (grit - 0.5) * 0.15;
  float rockW = max(smoothstep(REAL_ROCK_SLOPE - 0.08, REAL_ROCK_SLOPE + 0.22, rs), smoothstep(0.0, 260.0, alt + (s - 0.4) * 500.0 + (fine - 0.5) * 300.0));
  rockW = max(rockW, bare);
  vec3 rock = mix(REAL_ROCK_DARK, REAL_ROCK, smoothstep(0.25, 0.6, 0.5 * fine + 0.25));
  rock = mix(rock, REAL_ROCK_LIGHT, smoothstep(0.4, 0.7, 0.6 * mid + 0.2) * 0.7);
  rock = mix(rock, REAL_ROCK_HIGH * 0.95, 0.75 * smoothstep(0.0, 500.0, alt));
  if (rockW > 0.0) {
    // Share of the pattern: it takes over where the image of the rock fades out
    float pattern = 1.0;
    if (hasGroundImage(GROUND_ROCK)) {
      float near = groundNear(GROUND_ROCK);
      pattern = 1.0 - near;
      // With some of the variation of the rock
      rock = groundImage(q, qdx, qdy, n, GROUND_ROCK, near) * mix(vec3(1.0), rock / REAL_ROCK, 0.6);
    }
    if (pattern > 0.0) {
      float e = 2.0 * rockPattern(q, qdx, qdy, n) - 1.0;
      rock *= mix(1.0, max(1.0 + e * (e > 0.0 ? REAL_ROCK_TEX_LIGHT : REAL_ROCK_TEX_DARK), 0.3), pattern);
    }
  }
  c = mix(c, rock, rockW);
  float line = uTreeLine + REAL_SNOW_ABOVE_TREES + (coarse - 0.5) * 600.0;
  c = mix(c, REAL_SNOW, smoothstep(line - 150.0, line + 150.0, h) * (1.0 - smoothstep(0.8, 1.4, s)));
  // Lasting snow and glaciers from the land cover, at any height; steep rock in them stays bare
  float glacier = raggedCover(lc.w, edge) * (1.0 - smoothstep(1.0, 1.6, s));
  c = mix(c, REAL_SNOW, glacier);
  // Forest where the land cover has it, else up to the tree line with clearings; thinner on rock (as treeDensity)
  float guess = smoothstep(REAL_CLEARING, REAL_CLEARING + 0.16, mid * 0.5 + coarse * 0.5 + 0.25 * min(s, 0.6) - 0.04) * (1.0 - smoothstep(-250.0, 80.0, alt));
  guess *= (1.0 - desertW) * (1.0 - 0.75 * scrubW) * (1.0 - 0.65 * lc.z) * (1.0 - glacier) * (1.0 - 0.85 * marshW);
  float forest = REAL_FOREST_DENSITY * forestShare(p / uSpacing + uPadding, guess, edge) * (1.0 - 0.7 * rockW) * (1.0 - smoothstep(0.9, 1.4, s)) * treeCover;
  // With the cards alone (3D) the ground stays as it is under them (user, 2026-12-26)
  if (!uGroundCanopy) forest = 0.0;
  // The floor under the trees, on grass only: rock, desert, scrub, marsh and snow keep their own ground. The trees
  // themselves are drawn over it later (drawTrees)
  float grassW = (1.0 - rockW) * (1.0 - desertW) * (1.0 - scrubW) * (1.0 - marshW) * (1.0 - mangroveW) * (1.0 - glacier);
  // Long grass, weaker under the trees and over an image of the user, which has a texture of its own
  float grassLong = grassW * (1.0 - 0.6 * forest) * (hasGroundImage(GROUND_GRASS) ? 0.5 : 1.0);
  if (grassLong > 0.0) c *= mix(vec3(1.0), longGrass(p, fw), grassLong);
  c *= mix(vec3(1.0), REAL_FOREST_SHADE, forest * grassW);
  return c * (0.92 + 0.16 * fine);
}

/**
 * Share of a dome of this size (m) that shows at fw (m per pixel): none under a few pixels, where it would flicker, and
 * none over a few dozen, where a flat dome on the ground would look painted
 */
float domeShows(float size, float fw) {
  float px = size / fw;
  return smoothstep(3.0, 8.0, px) * (1.0 - smoothstep(24.0, 48.0, px));
}

/**
 * Crowns of a closed canopy at position p (m): x = their light, about -1..1 around 0 (one standard deviation about 0.3),
 * y = their lit tips 0..1. Both even out with the distance through the mipmaps, to their mean: the tips are baked
 * (canopyCrowns.ts), as worked out here from the light they faded out with the distance, and the far canopy darkened
 * against the cards. dx, dy: screen derivatives of p. Turned against the grid, so that the repeats of the layer do not
 * line up with it
 */
vec2 canopyCrowns(vec2 p, vec2 dx, vec2 dy) {
  if (uCanopyLayer < 0) return vec2(0.0);
  const float tile = ${glsl(CANOPY_CROWNS)} * CANOPY_CROWN_CELL_M;
  mat2 r = mat2(0.8, 0.6, -0.6, 0.8) / tile;
  vec4 t = textureGrad(uGround, vec3(r * p, float(uCanopyLayer)), r * dx, r * dy);
  return vec2(2.0 * t.r - 1.0, t.b);
}

/**
 * The canopy over the ground color c at position p (m), drawn on the ground in 2D, which has no cards (uGroundCanopy):
 * patches of it for the open woods, grain of crowns and their lit tips. dx, dy: screen derivatives of p; fw: m per pixel.
 * The round crowns once drawn here did not fit with the cards (user, 2026-12-23)
 */
vec3 drawTrees(vec3 c, vec2 p, vec2 dx, vec2 dy, float fw) {
  if (!uGroundCanopy) return c;
  vec4 site = texture(uTreeDensity, (p / uSpacing + uPadding + 0.5) / uSide);
  float density = site.r;
  if (density <= 0.0) return c;
  float closed = canopyClosed(density);
  // Crowns with dark gaps. The mipmaps even them out with the distance
  vec2 crowned = canopyCrowns(p, dx, dy);
  float crowns = crowned.x;
  float canopy = closed;
  if (closed < 1.0) {
    // The patches: a threshold on the noise (about normal, spread 0.3) that leaves the share cover above it. Their edge
    // one pixel wide; when the clusters get finer than the pixels, just the share
    float cover = clamp(OPEN_COVER * density / CANOPY_CLOSED.y, 0.02, 0.98);
    float n = 1.4 * (valueNoise(p / OPEN_CLUSTER_M + 4517.0) - 0.5) + 0.6 * crowns;
    float edge = 0.18 * log((1.0 - cover) / cover);
    float w = max(fwidth(n), 0.02);
    float far = smoothstep(0.25, 0.75, fw / OPEN_CLUSTER_M);
    float patches = mix(smoothstep(edge - w, edge + w, n), cover, far);
    // Shade on the ground along their edges
    float shade = mix(smoothstep(edge - w - 0.12, edge - w, n), cover, far);
    c *= 1.0 - 0.5 * SHADOW_DARK * (1.0 - closed) * shade;
    canopy = max(closed, patches);
  }
  if (canopy <= 0.0) return c;
  // Patches of light of the clumps. Single domes of crowns are left out: from above they read as balls
  float lumps = smoothstep(3.0, 8.0, CANOPY_CLUMP_M / fw) * CANOPY_PATCHES * canopyPatches(p);
  float hue = canopyHue(p);
  float tint = canopy * canopyTint(p, hue * domeShows(CANOPY_CLUMP_M, fw));
  tint += canopy * groveColor(groveOf(p));
  vec3 under = mix(mix(REAL_TREE_DARK, REAL_CONIFER_DARK, 0.5), mix(REAL_TREE_LIGHT, REAL_CONIFER_LIGHT, 0.5), 0.5);
  // One octave of noise (fbm here costs about 2 ms), fading out before it is finer than the pixels
  float grain = mix(0.5, valueNoise(p / 30.0 + 4396.0), 1.0 - smoothstep(7.5, 15.0, fw));
  // Their lit tips a lighter green
  float tops = CANOPY_CROWN_GRAIN * crowns;
  float tips = CANOPY_TIPS * crowned.y;
  under *= (0.85 + 0.3 * grain) * max(1.0 + lumps, 0.3) * crownTinted(tint) * CANOPY_LIGHT * CANOPY_FAR_LIGHT * CANOPY_FAR_TINT * (1.0 + tops) * mix(vec3(1.0), CANOPY_TIP_COLOR, tips);
  return mix(c, under, canopy);
}

${shoreHeight}
#ifdef WATER_OVER_MESH
/** The camera's projection (set by Three.js) */
uniform mat4 projectionMatrix;
/** How far over the surface (m) ground just outside the mapped water may be to give way to it (see waterDepth) */
const float WATER_BANK_M = 10.0;

/**
 * Depth of the fragment in 3D. The mesh is coarser than the water: over a harbor or a river of a few samples it spans
 * from bank to bank above the surface and would hide it, while 2D shows it. There the depth moves along the view ray to
 * just below the water surface, so that the water polygons show in their exact shape and the ground stays where there are
 * none. Half a sample beyond the shoreline too, where water narrower than the samples is missing in the mask, and
 * on the slope of the bank as far as it is below the water: there down to the slope itself, which the shore strip runs into
 */
float waterDepth(vec2 g, float h) {
  if (!uShowWater || !uHasWater || uDisplace <= 0.0) return gl_FragCoord.z;
  float d = bilinear(uSdf, g);
  bool fresh = bilinear(uToOcean, g) > bilinear(uToFresh, g);
  float surface = uSeaLevel;
  bool line = false;
  // High ground is far from the sea level: no need to look around
  bool reached = h < uSeaLevel + 50.0 && seaReaches(g);
  float sea = reached ? shoreHeightAt(g) : h;
  if (reached && sea < uSeaLevel && !(fresh && d <= 1.5 * uSpacing)) {
    // Under the sea
    d = 0.0;
  } else {
    // A channel: give way down to its bottom
    line = channelCover(g, 1.0) > 0.0;
    if (d > 1.5 * uSpacing && !line) return gl_FragCoord.z;
    surface = d > 1.5 * uSpacing ? h : surfaceAt(g, fresh);
  }
  if (fresh && d > 0.0 && d < 1.5 * uSpacing) {
    // On the bank the strip ends at the smoothed ground (freshShoreAt): give way to it up to there, not up to the steps of
    // the samples. Its level is that of the nearest water
    vec2 away = vec2(bilinear(uSdf, g + vec2(1.0, 0.0)) - bilinear(uSdf, g - vec2(1.0, 0.0)), bilinear(uSdf, g + vec2(0.0, 1.0)) - bilinear(uSdf, g - vec2(0.0, 1.0)));
    float level = surfaceAt(g - away / max(length(away), 1e-6) * (d / uSpacing + 0.5), true);
    if (freshShoreAt(g) < level && h < level + WATER_BANK_M) {
      d = 0.0;
      surface = min(surface, level) - 0.5;
    }
  }
  // High up a steep bank only to the bottom of the channel: farther, what is behind the ground would show through it
  if (line && d > 0.0) surface = h > surface + WATER_BANK_M ? h : min(surface, h);
  else if (d > 0.5 * uSpacing ? h >= surface : d > 0.0 && h > surface + WATER_BANK_M) return gl_FragCoord.z;
  if (d > 0.0) surface = min(surface, h);
  if (vMeshHeight <= surface) return gl_FragCoord.z;
  // Along the ray the distance grows with the height below the camera (world y is up)
  float scale = uExaggeration * uUnitsPerMeter * uDisplace;
  float below = cameraPosition.y - vMeshHeight * scale;
  if (below <= 0.0) return gl_FragCoord.z;
  float w = (cameraPosition.y - surface * scale) / below / gl_FragCoord.w;
  float z = (projectionMatrix[3][2] - projectionMatrix[2][2] * w) / w;
  return clamp(0.5 * z + 0.5 + 1e-6, gl_FragCoord.z, 1.0);
}
#endif

int maskAt(vec2 g) {
  return maskAtSample(ivec2(clamp(floor(g + 0.5), vec2(0.0), uSide - 1.0)));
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

#ifdef WATER_OVER_MESH
/** The depth alone, in a pass of its own (materials.ts terrainDepth) */
void main() {
  vec2 g = uvToSample(vUv);
  gl_FragColor = vec4(0.0);
  gl_FragDepth = waterDepth(g, finalHeightAt(g));
}
#else
/**
 * Directions in which the land around is looked for at the sea (COAST_TAPS in materials.ts). A uniform, not a
 * constant: an unrolled loop of height reads slows the whole shader by a sixth, also where it does not run
 */
uniform int uCoastTaps;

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
    // Of a full pixel, so that the trees and the grain keep their size while the pixels are larger during a move
    float fw = max(fwidth(pm.x), fwidth(pm.y)) * uPixelShare;
    // Here, where all pixels of a block run the same code (the derivatives inside branches are not defined). Of a full pixel
    // as fw: else the textures come from coarser mipmaps while the pixels are larger during a move, and change when it ends
    vec2 pmdx = dFdx(pm) * uPixelShare;
    vec2 pmdy = dFdy(pm) * uPixelShare;
    // True slope for the ground types; the shading keeps the exaggerated normal like the other modes
    float slope = length(vec2(dzdx, dzdy)) / max(uExaggeration, 1e-6);
    // Concavity over the wide radius only (valley floors and ridges): the narrow gullies would show as streaks
    const float RW = REAL_CURVE_WIDE;
    float kWide = (0.25 * (finalHeightAt(g + vec2(RW, 0.0)) + finalHeightAt(g - vec2(RW, 0.0))
      + finalHeightAt(g + vec2(0.0, RW)) + finalHeightAt(g - vec2(0.0, RW))) - h) / (RW * uSpacing);
    // No trees in the water and over the last samples by the shore, where the ground already drops to the bottom, nor
    // on the land by the sea that lies below the sea level
    float treeCover = 1.0;
    float under = 0.0;
    float bySea = 0.0;
    float toOcean = 1e9;
    float shore = 1e9;
    float shown = h;
    float sand = 0.0;
    float flatness = 1.0;
    float offshore = REAL_BED_BLEND_SHORE_M;
    if (uHasWater) {
      shore = bilinear(uSdf, g);
      if (uHasOcean) toOcean = bilinear(uToOcean, g);
      // In 3D the coarse mesh may dip into the sea where the heights do not yet: the lower of the two, within reach
      // of a mesh cell from the sea
      float cell = max(max(uMeshCell.x, uMeshCell.y), 1.0) * uSpacing;
      bySea = 1.0 - smoothstep(cell, max(2.0 * cell, REAL_BEACH_M), toOcean);
      if (uDisplace > 0.5) shown = mix(h, min(h, vMeshHeight), bySea);
      // Under the water: from the shoreline on (shore < 0 in the water), and land by the sea below the sea level
      float inWater = 1.0 - smoothstep(0.0, 0.5 * uSpacing, shore);
      // and farther inland what the sea covers there
      float lowLand = max(bySea * (1.0 - smoothstep(-1.0, 1.0, shown - uSeaLevel)), seaReaches(g) ? 1.0 - smoothstep(-1.0, 0.0, shown - uSeaLevel) : 0.0);
      under = max(inWater, lowLand);
      // The channels of the water lines are under the water as well
      vec2 edges = channelEdges(g);
      float toChannel = min(edges.x, edges.y);
      // Thin water: not up to its whole edge (thinEdge.ts), beside which the ground may not be carved
      under = max(under, max(channelCoverOf(edges.x, 0.0), channelCoverOf(edges.y, -0.5)));
      treeCover = smoothstep(uSpacing, 2.0 * uSpacing, shore) * mix(1.0, smoothstep(0.5, 2.0, shown - uSeaLevel), bySea) * (1.0 - channelCoverOf(toChannel, 1.0));
      // Sand on low ground by the ocean, going on under the water; the flat bottom of fresh water is sediment. Steep
      // ground stays rock in both. At the sea the land around decides instead of the slope: the last samples drop to
      // the bottom even at a flat beach, and the bottom is flat even at the foot of a cliff. The land is looked for as
      // far as rock and sand reach out, so that neither ends with an edge
      offshore = max(REAL_BED_BLEND_SHORE_M, 4.0 * uSpacing);
      flatness = 1.0 - smoothstep(0.2, 0.7, slope);
      float atSea = bySea * max(under, 1.0 - smoothstep(uSpacing, 3.0 * uSpacing, toOcean));
      if (atSea > 0.0 && shore > -offshore) {
        float highest = 0.0;
        float total = 0.0;
        for (int k = 0; k < uCoastTaps; k++) {
          float a = float(k) * 6.2831853 / float(uCoastTaps);
          float land = max(finalHeightAt(g + vec2(cos(a), sin(a)) * offshore / uSpacing) - uSeaLevel, 0.0);
          highest = max(highest, land);
          total += land;
        }
        // Between the highest and the mean, so that single directions do not show as steps
        float coast = mix(highest, 2.0 * total / float(uCoastTaps), 0.5);
        flatness = mix(flatness, 1.0 - smoothstep(REAL_ROCKY_COAST, 4.0 * REAL_ROCKY_COAST, coast / offshore), atSea);
      }
      float beach = (1.0 - smoothstep(0.1, 1.0, toOcean / max(REAL_BEACH_M, 2.5 * uSpacing))) * (1.0 - smoothstep(0.15, 1.0, (h - uSeaLevel) / REAL_BEACH_TOP));
      sand = max(beach, max(inWater * bySea, lowLand)) * flatness;
      if (sand > 0.0) {
        // Ragged where it fades out; full sand and bare ground stay as they are
        sand = clamp(sand + 5.0 * (fbm(pm + 3000.0, fw, 70.0) - 0.5) * sand * (1.0 - sand), 0.0, 1.0);
        // Under the water the sand goes on down to a depth, under the clear shallows, and a little up the rivers
        float sandUnder = (1.0 - smoothstep(0.0, REAL_MOUTH_M, toOcean)) * (1.0 - smoothstep(0.5, mix(REAL_SAND_UNDER.x, REAL_SAND_UNDER.y, uSeaWarmth), uSeaLevel - shown));
        sand *= mix(1.0, sandUnder, under);
        // No beach in the marsh and the mangroves: their mud goes down to the water
        vec2 wet = wetAt(g);
        sand *= 1.0 - smoothstep(0.2, 0.6, max(wet.x, wet.y));
      }
      // The trees end before the sand, not half buried in it
      treeCover *= 1.0 - smoothstep(0.02, 0.3, sand);
    }
    vec3 ground = realisticLand(h, slope, kWide, pm, fw, normal, treeCover, under);
    vec2 light = texture(uLight, (g + 0.5) / uSide).rg;
    vec3 lit = REAL_SUN * (max(dot(normal, REAL_SUN_DIR), 0.0) * light.r)
      + REAL_SKY * (mix(1.0, light.g, REAL_SKY_OCCLUSION) * (0.55 + 0.45 * normal.z));
    lit *= 1.0 - treeShadowAt(pm, fw) * (1.0 - under);
    if (uHasWater) {
      vec3 sandColor = mix(REAL_SAND, REAL_SAND_WARM, uSeaWarmth);
      if (hasGroundImage(GROUND_SAND)) {
        vec3 q = vec3(pm, h * uExaggeration);
        sandColor = groundImage(q, dFdx(q), dFdy(q), normal, GROUND_SAND, groundNear(GROUND_SAND));
      }
      if (sand > 0.0 && toOcean < 2.0 * REAL_WET_SAND_M) {
        float wetTo = REAL_WET_SAND_M * mix(0.6, 1.4, fbm(pm + 1200.0, fw, 40.0));
        sandColor *= mix(1.0, REAL_WET_SAND, (1.0 - smoothstep(0.4 * wetTo, wetTo, toOcean)) * (1.0 - smoothstep(1.0, 3.0, h - uSeaLevel)));
      }
      ground = mix(ground, sandColor, sand);
      ground = mix(ground, REAL_SEDIMENT_SHALLOW, under * (1.0 - bySea) * flatness);
      if (under > 0.0) {
        // Into the bottom color with the depth, or with the distance from the shore where the bottom is not carved
        float depth = max(mix(heightAt(g), uSeaLevel, bySea) - shown, 0.0);
        ground = mix(ground, REAL_SEDIMENT_SHALLOW, under * max(smoothstep(0.0, REAL_BED_BLEND_M, depth), smoothstep(0.0, offshore, -shore)));
      }
    }
    // After the sand, which would cover the crowns at its edge. None far out on the water or far above the tree line
    if (shore > -40.0 - 8.0 * fw && h < uTreeLine + 800.0) ground = drawTrees(ground, pm, pmdx, pmdy, fw);
    // Below the lowest land: sediment darkening with depth, like the rock of the color mode
    float below = uLandMin - h;
    float depthT = clamp(below / max(uLandMin - uMinHeight, 1.0), 0.0, 1.0);
    vec3 bed = mix(REAL_SEDIMENT_SHALLOW, REAL_SEDIMENT_DEEP, pow(depthT, 0.7));
    rgb = mix(ground, bed, smoothstep(0.0, REAL_BED_BLEND_M, below)) * lit;
    // Soft shoulder: lit snow and sand keep their shape instead of clipping to white
    vec3 over = max(rgb - REAL_SHOULDER, 0.0);
    rgb = min(rgb, REAL_SHOULDER) + (1.0 - REAL_SHOULDER) * (1.0 - exp(-over / (1.0 - REAL_SHOULDER)));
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

  rgb = tintUnfit(rgb, h, fwidth(h));

  // Elevation contours of the final heights, under the check overlays
  if (uContourStep > 0.0) {
    float line = lineAt(h, uContourStep, CONTOUR_WIDTH);
    if (uContourStep < CONTOUR_INDEX_M) line = max(line, lineAt(h, CONTOUR_INDEX_M, CONTOUR_INDEX_WIDTH));
    rgb = uLandRamp && !uRealistic
      ? mix(rgb, CONTOUR_COLOR_LAND, line * CONTOUR_ALPHA_LAND)
      : mix(rgb, uRealistic ? mix(CONTOUR_COLOR_GRAY, CONTOUR_COLOR_SNOW, smoothstep(CONTOUR_SNOW_FROM.x, CONTOUR_SNOW_FROM.y, dot(rgb, vec3(0.299, 0.587, 0.114)))) : CONTOUR_COLOR_GRAY, line * CONTOUR_ALPHA_GRAY);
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
  gl_FragColor = vec4(applyHaze(rgb, vDepthM, uDisplace), 1.0);
}
#endif
`

/** Parts of the models of trees (aPart.z) */
export const NEAR_TREE_PART = { wood: 0, leaves: 1 }

/** Trees as models (nearTrees.ts): one instance for each cell in view, of no size where the cell has no tree of this kind */
export const nearTreeVertexShader = /* glsl */ `
${common}
uniform float uExaggeration;
uniform float uUnitsPerMeter;
${waterStage}
${realisticSun}
${realisticCommon}
${treeCells}
uniform sampler2D uLight;
uniform bool uConifer;
/** x: distance (m) from which the trees are lighter models, about (0: none); y: 1 for the lighter models */
uniform vec2 uModelLod;
/** The models are taller than the trees on the ground, which would look stretched from above: round ones, conifers */
const vec2 MODEL_TALLER = vec2(1.6, 1.35);
/** Conifers are slimmer */
const float MODEL_CONIFER_WIDTH = 0.8;
/** Toward the end of its range (from this share of it) a model turns into a tree of the ground: shape and light */
const float MODEL_FADE_FROM = 0.25;

/** Texture coordinates, part (NEAR_TREE_PART) and how much light gets there between the leaves 0..1 */
attribute vec4 aPart;
attribute vec2 aCell;

varying vec4 vPart;
varying vec3 vNormal;
/** Sun and sky on the ground at the foot, as for the terrain around */
varying vec3 vLit;
varying vec3 vDark;
varying vec3 vLight;
/** Light that this tree gains or loses */
varying float vOwn;
varying float vDepthM;
/** Height (m) of the ground at the foot */
varying float vGroundM;
/** 0 near, 1 where the trees of the ground take over */
varying float vFade;
/** Height in the tree 0..1 */
varying float vUp;

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  Tree tree = treeOf(ivec2(aCell));
  vec2 foot = (tree.foot - TREE_CELLS) * REAL_TREE_M;
  float conifers;
  float stand;
  float away;
  float reach = modelReach(foot, tree.seed, away);
  if (reach >= 1.0 || inClump(foot)) return;
  // Each tree turns lighter at a distance of its own, so that no line shows
  bool lighter = uModelLod.x > 0.0 && away >= uModelLod.x * (0.8 + 0.4 * fract(tree.seed * 719.3));
  float wide;
  if (lighter != (uModelLod.y > 0.5) || !treeStands(foot, tree.chance, conifers, stand, wide)) return;
  float fade = smoothstep(MODEL_FADE_FROM, 1.0, reach);
  vFade = fade;
  if ((fract(tree.seed * 331.7) < conifers) != uConifer) return;

  // Size, light and color as the trees of the ground once had
  wide = widenedBy(wide, uConifer);
  float r = REAL_TREE_M * (uConifer ? CONIFER_MIN + CONIFER_RANGE * tree.size : CROWN_MIN + CROWN_RANGE * tree.size) * wide;
  float tall = (1.0 - TREE_LOWER.x * fract(tree.seed * 1543.7) - TREE_LOWER.y * (0.5 + 0.5 * stand)) / sqrt(wide);
  float top = r * tall * (uConifer ? CONIFER_HEIGHT * mix(MODEL_TALLER.y, 1.0, fade) : ROUND_HEIGHT * mix(MODEL_TALLER.x, 1.0, fade));
  if (uConifer) r *= mix(MODEL_CONIFER_WIDTH, 1.0, fade);
  vOwn = 0.22 * (fract(tree.seed * 61.7) - 0.5) + STAND_LIGHT * stand;
  // The light and color of a closed canopy as on the ground (drawTrees), of the clump at the foot
  float closed = canopyClosed(texelFetch(uTreeDensity, sampleOf(foot), 0).r);
  float shift = 0.0;
  float lift = CANOPY_LIGHT;
  if (closed > 0.0) {
    vec3 clump = canopyDome(foot, CANOPY_CLUMP_M);
    float grove = groveOf(foot);
    shift = closed * (canopyTint(foot, 2.0 * clump.z - 1.0) + groveColor(grove));
    lift *= max(1.0 + closed * clumpLight(clump), 0.3) * mix(1.0, groveLight(grove), closed);
  }
  vec3 tint = (1.0 + (TREE_TINT.x * (2.0 * fract(tree.seed * 2741.3) - 1.0) + TREE_TINT.y * stand + shift) * REAL_TREE_TINT) * lift;
  vDark = (uConifer ? REAL_CONIFER_DARK : REAL_TREE_DARK) * tint;
  vLight = (uConifer ? REAL_CONIFER_LIGHT : REAL_TREE_LIGHT) * tint;

  // Each turned, a little out of round and not quite upright
  float a = 6.2832 * fract(tree.seed * 3137.1);
  mat2 turn = mat2(cos(a), sin(a), -sin(a), cos(a));
  vec3 p = vec3(turn * position.xy * r * (1.0 + 0.15 * (vec2(fract(tree.seed * 911.0), fract(tree.seed * 677.9)) - 0.5)), position.z * top);
  p.xy += (vec2(fract(tree.seed * 517.3), fract(tree.seed * 1291.9)) - 0.5) * 0.12 * max(p.z, 0.0);
  vNormal = vec3(turn * normal.xy, normal.z);
  vUp = clamp(position.z, 0.0, 1.0);
  vPart = aPart;

  vec2 g = foot / uSpacing + uPadding;
  vec2 slope = vec2(finalHeightAt(g + vec2(1.0, 0.0)) - finalHeightAt(g - vec2(1.0, 0.0)), finalHeightAt(g + vec2(0.0, 1.0)) - finalHeightAt(g - vec2(0.0, 1.0)));
  vec3 ground = normalize(vec3(-slope / (2.0 * uSpacing) * uExaggeration, 1.0));
  vec2 light = textureLod(uLight, (g + 0.5) / uSide, 0.0).rg;
  vLit = REAL_SUN * (max(dot(ground, REAL_SUN_DIR), 0.0) * light.r)
    + REAL_SKY * (mix(1.0, light.g, REAL_SKY_OCCLUSION) * (0.55 + 0.45 * ground.z));

  // x right, y down, z up on the grid; in the scene y is up
  vGroundM = finalHeightAt(g);
  vec3 world = vec3(foot - 0.5 * (uInner - 1.0) * uSpacing + p.xy, vGroundM * uExaggeration + p.z);
  gl_Position = projectionMatrix * viewMatrix * vec4(world.xzy * uUnitsPerMeter, 1.0);
  vDepthM = gl_Position.w / uUnitsPerMeter;
}
`

export const nearTreeFragmentShader = /* glsl */ `
precision highp float;
${realisticSun}
${realisticHaze}
${heightFit}
uniform float uDisplace;
/** Leaves or twigs: brightness, times the alpha, and shape */
uniform sampler2D uCards;

varying vec4 vPart;
varying vec3 vNormal;
varying vec3 vLit;
varying vec3 vDark;
varying vec3 vLight;
varying float vOwn;
varying float vDepthM;
varying float vGroundM;
varying float vFade;
varying float vUp;

/** Light of the leaves where the trees of the ground take over: they are darker */
const float MODEL_FADE_LIGHT = 0.65;
const vec3 BARK = vec3(0.36, 0.31, 0.25);

void main() {
  float sun = 0.5 + 0.5 * dot(normalize(vNormal), REAL_SUN_DIR);
  float cover = 1.0;
  vec3 c;
  // In the smaller sizes of the texture the gaps fill the leaves up with their emptiness: the crown would thin out far away
  vec2 texel = fwidth(vPart.xy) * vec2(textureSize(uCards, 0));
  vec4 card = texture(uCards, vPart.xy);
  float shape = card.a * (1.0 + 0.2 * max(log2(max(texel.x, texel.y)), 0.0));
  float edge = max(fwidth(shape), 1e-3);
  if (vPart.z < 0.5) {
    c = BARK * (0.35 + 0.75 * sun) * (0.4 + 0.6 * vPart.w);
  } else {
    // An edge one pixel wide at any distance
    cover = clamp((shape - 0.45) / edge + 0.5, 0.0, 1.0);
    if (cover < 0.05) discard;
    float light = sun * mix(0.3, 1.1, vPart.w) * (0.2 + 1.25 * card.r / max(card.a, 0.1));
    // Toward the distance: darker, and darker toward the foot
    light *= mix(1.0, MODEL_FADE_LIGHT * (0.45 + 0.55 * smoothstep(0.0, 0.85, vUp)), vFade);
    c = mix(vDark, vLight, clamp(light + 0.5 * vOwn, 0.0, 1.25));
  }
  gl_FragColor = vec4(applyHaze(tintUnfit(c * vLit, vGroundM, 0.0), vDepthM, uDisplace), cover);
}
`

/**
 * Trees as cards (treeCards.ts): pictures of trees made with EZ-Tree, taken from TREE_CARD_FRAMES x TREE_CARD_FRAMES
 * directions over the half sphere, each card turned toward the camera and showing the picture from the nearest
 * direction. Lit by the normals of the pictures. One card for each tree where the canopy is open, one for a group of
 * trees on each clump cell (canopyClumps.ts) where it is closed
 */
export const TREE_CARD_FRAMES = 8

const treeCardPlace = /* glsl */ `
uniform sampler2D uLight;
/**
 * The 4 pictures: x: half the size of the card, y: height of its center over the foot, in the crown radius (trees) or
 * in m (groups); zw: the center away from the foot (m, groups)
 */
uniform vec4 uCardBake[4];
varying vec2 vUv;
/** The three frames of the picture nearest to the direction of the camera, and their weights; kind (which picture), turn of the tree */
varying vec2 vFrameA;
varying vec2 vFrameB;
varying vec2 vFrameC;
varying vec3 vFrameWeights;
varying float vKind;
varying float vTurn;
varying vec3 vSun;
varying vec3 vSky;
varying vec3 vTint;
varying float vDepthM;
/** How much a plane of a card shows: less as it turns edge on, and the upright ones give way to the level one from above */
varying float vFacing;
/** Position (m on the grid) of the point of the card, and how much the patches of light of the canopy show on it (groups) */
varying vec2 vWorld;
varying float vPatches;
/** 1 on the level plane */
varying float vLevel;
const float CARD_FRAMES = ${glsl(TREE_CARD_FRAMES)};
/** Up share of the direction to the camera (sine of its height angle) over which the level plane of a card takes over */
const vec2 CARD_ABOVE = vec2(0.6, 0.8);
/** Up share of the direction to the camera over which the level plane comes in: whole before the upright planes fade */
const vec2 CARD_LEVEL = vec2(0.15, 0.45);
/** Size (px) below which a card is an impostor (forestTuning.ts) */
uniform float uCardImpostorPx;
/** The picture on the level plane: the one taken nearest to straight above */
const vec2 CARD_TOP_FRAME = vec2(floor(0.5 * CARD_FRAMES));
/** The direction (in the frame of the tree, z up) from which the picture of this frame was taken */
vec3 frameDirection(vec2 f) {
  vec2 u = f / (CARD_FRAMES - 1.0) * 2.0 - 1.0;
  vec2 p = 0.5 * vec2(u.x + u.y, u.x - u.y);
  return normalize(vec3(p, 1.0 - abs(p.x) - abs(p.y)));
}

/**
 * The card of a tree or group at foot (m on the grid) on the ground (height, m), R its half size and up the height of
 * its center (m), offset the center away from the foot (m, before the turn a)
 */
/** Height of the upright planes over their width, in their half size R (cards grown only wider far off: cardThinning.ts) */
float cardTall = 1.0;
/** Size (px) of a card on the screen below which it reads one of its pictures, not three blended */
const float CARD_ONE_FRAME_PX = 160.0;
void placeCard(vec2 foot, float ground, float R, float up, vec2 offset, float a, int kind, vec3 tint) {
  mat2 turn = mat2(cos(a), sin(a), -sin(a), cos(a));
  vec3 center = vec3(foot + turn * offset, ground + up);
  vec3 toEye = uTreeEye.xyz - center;
  float far = length(toEye);
  vec3 d = toEye / far;
  // Fixed on the ground, the trees never turn with the camera (user, 2026-12-23): from the side two upright planes square
  // to each other, each with the pictures taken square to it from the side of the camera (at the camera's height above
  // the ground) and fading out as it turns edge on; from above one level plane with the picture from above
  int plane = int(position.z + 0.5);
  float above = smoothstep(CARD_ABOVE.x, CARD_ABOVE.y, d.z);
  vec2 dt = transpose(turn) * d.xy;
  // Small on the screen: one card turned toward the camera with the pictures from its direction (an octahedral impostor,
  // user 2026-12-26), its turning too small to show; not all at the same size, so that no edge shows
  float px = 2.0 * R * uCardPxPerM / far;
  float spread = 0.85 + 0.3 * fract(a * 7.31);
  bool impostor = px < uCardImpostorPx * spread;
  // Not large on the screen: one picture read instead of three, the nearest (a switch between them does not show)
  bool oneFrame = impostor || px < CARD_ONE_FRAME_PX * spread;
  if (impostor && plane == 1) return;
  vec2 normal = impostor ? dt / max(length(dt), 1e-4) : plane == 1 ? vec2(1.0, 0.0) : vec2(0.0, -1.0);
  float side = dot(normal, dt);
  if (side < 0.0) normal = -normal;
  // The level plane whole from a little above on, so that a card does not thin out while its upright planes fade (user,
  // 2026-12-25)
  vFacing = plane == 2 ? smoothstep(CARD_LEVEL.x, CARD_LEVEL.y, d.z) : (1.0 - above) * (impostor ? 1.0 : smoothstep(0.15, 0.45, abs(side) / max(length(dt), 1e-4)));
  if (vFacing <= 0.0) return;
  vLevel = plane == 2 ? 1.0 : 0.0;
  // The direction in the frame of the tree on the grid of pictures (hemi-octahedral), and the three pictures around it,
  // blended so that a tree does not change at once as the camera moves
  vec3 l = normalize(vec3(normal * length(dt), max(d.z, 0.0)));
  vec2 p = l.xy / (abs(l.x) + abs(l.y) + l.z);
  vec2 at = clamp((vec2(p.x + p.y, p.x - p.y) * 0.5 + 0.5) * (CARD_FRAMES - 1.0), 0.0, CARD_FRAMES - 1.0);
  vec2 f0 = min(floor(at), CARD_FRAMES - 2.0);
  vec2 q = at - f0;
  bool upper = q.x + q.y > 1.0;
  vFrameA = upper ? f0 + 1.0 : f0;
  vFrameB = f0 + vec2(1.0, 0.0);
  vFrameC = f0 + vec2(0.0, 1.0);
  vFrameWeights = upper ? vec3(q.x + q.y - 1.0, 1.0 - q.y, 1.0 - q.x) : vec3(1.0 - q.x - q.y, q.x, q.y);
  if (oneFrame) {
    vec3 fw = vFrameWeights;
    vFrameA = fw.x >= fw.y && fw.x >= fw.z ? vFrameA : fw.y >= fw.z ? vFrameB : vFrameC;
    vFrameWeights = vec3(1.0, 0.0, 0.0);
  }
  vec3 x = vec3(turn * vec2(normal.y, -normal.x), 0.0);
  // The impostor square to the direction of the camera, as its pictures were taken
  vec3 y = impostor ? normalize(cross(x, d)) : vec3(0.0, 0.0, 1.0);
  if (plane == 2) {
    // One picture near the top of the grid, so that from above the tree does not change either; its axes as in the camera
    // of the picture (y up), laid level
    vFrameA = vFrameB = vFrameC = CARD_TOP_FRAME;
    vFrameWeights = vec3(1.0, 0.0, 0.0);
    vec3 fd = frameDirection(CARD_TOP_FRAME);
    vec3 zb = vec3(fd.x, fd.z, fd.y);
    vec3 xb = normalize(cross(vec3(0.0, 1.0, 0.0), zb));
    vec3 yb = cross(zb, xb);
    x = vec3(normalize(turn * xb.xz), 0.0);
    y = vec3(normalize(turn * yb.xz), 0.0);
  }
  vec3 world = center + (position.x * x + position.y * y * (plane == 2 ? 1.0 : cardTall)) * R;
  vUv = position.xy * 0.5 + 0.5;
  vKind = float(kind);
  vTurn = a;
  vTint = tint;
  vec2 g = foot / uSpacing + uPadding;
  vec2 light = textureLod(uLight, (g + 0.5) / uSide, 0.0).rg;
  vSun = REAL_SUN * light.r;
  vSky = REAL_SKY * mix(1.0, light.g, REAL_SKY_OCCLUSION);
  // x right, y down, z up on the grid; in the scene y is up
  vec3 w = vec3(world.xy - 0.5 * (uInner - 1.0) * uSpacing, world.z);
  gl_Position = projectionMatrix * viewMatrix * vec4(w.xzy * uUnitsPerMeter, 1.0);
  vDepthM = gl_Position.w / uUnitsPerMeter;
  vWorld = world.xy;
}
`

const treeCardHead = /* glsl */ `
${common}
uniform float uExaggeration;
uniform float uUnitsPerMeter;
/** 1 in 3D, toward 0 while turning into 2D or out of it: the ground under the cards sinks with the terrain */
uniform float uDisplace;
${waterStage}
${realisticSun}
${realisticCommon}
${treeCells}
${cardThinningGlsl}
${treeCardPlace}
`

/** Cards of the trees one by one, where the canopy is open: as the models were, from the same cells */
export const treeCardVertexShader = /* glsl */ `
${treeCardHead}
/** Height (m) of the ground at the foot */
varying float vGroundM;
/** Size of the trees on the cards, in their crown radius on the ground */
const float CARD_SIZE = 1.4;
attribute vec2 aCell;

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  Tree tree = treeOf(ivec2(aCell));
  vec2 foot = (tree.foot - TREE_CELLS) * REAL_TREE_M;
  if (inClump(foot)) return;
  // No range: over the whole area, fewer and larger where they are small on the screen (cardThinning.ts), by their true
  // distance
  float away = length(vec3(foot - uTreeEye.xy, finalHeightAt(vec2(sampleOf(foot))) * uExaggeration * uDisplace - uTreeEye.z));
  float grownWide;
  float grownTall;
  float shows = cardThinned(ivec2(aCell) - ivec2(TREE_CELLS), 8, away, SINGLE_CARD_M, grownWide, grownTall);
  grownWide = min(grownWide, SINGLE_WIDE_MOST);
  grownTall = min(grownTall, SINGLE_TALL_MOST);
  if (shows <= 0.0) return;
  float conifers;
  float stand;
  float wide;
  if (!treeStands(foot, tree.chance, conifers, stand, wide)) return;
  bool conifer = fract(tree.seed * 331.7) < conifers;
  // Pictures 0, 1 conifers, 2, 3 broadleaf trees
  int kind = (conifer ? 0 : 2) + (fract(tree.seed * 977.1) < 0.5 ? 0 : 1);
  float r = REAL_TREE_M * (conifer ? CONIFER_MIN + CONIFER_RANGE * tree.size : CROWN_MIN + CROWN_RANGE * tree.size) * widenedBy(wide, conifer) * CARD_SIZE;
  // Light and color as the models had
  float closed = canopyClosed(texelFetch(uTreeDensity, sampleOf(foot), 0).r);
  float shift = 0.0;
  float lift = CANOPY_LIGHT;
  if (closed > 0.0) {
    vec3 clump = canopyDome(foot, CANOPY_CLUMP_M);
    float grove = groveOf(foot);
    shift = closed * (canopyTint(foot, 2.0 * clump.z - 1.0) + groveColor(grove));
    lift *= max(1.0 + closed * clumpLight(clump), 0.3) * mix(1.0, groveLight(grove), closed);
  }
  vec3 tint = cardTint(TREE_TINT.x * (2.0 * fract(tree.seed * 2741.3) - 1.0) + TREE_TINT.y * stand + shift) * lift * CARD_LIGHT;
  vec4 bake = uCardBake[kind];
  vGroundM = finalHeightAt(foot / uSpacing + uPadding);
  float ground = vGroundM * uExaggeration * uDisplace;
  vPatches = 0.0;
  cardTall = grownTall / grownWide;
  placeCard(foot, ground, bake.x * r * grownWide, bake.y * r * grownTall, vec2(0.0), 6.2832 * fract(tree.seed * 3137.1), kind, tint);
  vFacing *= shows;
  // A plane that shows nothing (edge on, seen from above or below, or faded out): not drawn, instead of read and thrown away
  if (vFacing < 0.02) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`

/** Cards of groups of trees where the canopy is closed: one on each clump cell, growing as the clumps did */
export const treeGroupVertexShader = /* glsl */ `
${treeCardHead}
/** Height (m) of the ground at the foot */
varying float vGroundM;
/** Size (px) of a group on the screen from which its patches of light are drawn for each pixel */
const float GROUP_PATCHES_PX = 240.0;
/** The clump radius (m) at which a group is as large as in its picture, and the size and light of the groups */
const float GROUP_RADIUS_M = 15.0;
const float GROUP_SIZE = 1.5;
/** Clump cell: x, y (m on the grid), random number, radius (m) */
attribute vec4 aClump;

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vec2 foot = aClump.xy;
  float seed = aClump.z;
  vec4 t = texelFetch(uTreeDensity, sampleOf(foot), 0);
  float closed = canopyClosed(t.r);
  if (closed < CLUMP_CLOSED.x || uTreeEye.w <= 0.0) return;
  vGroundM = finalHeightAt(foot / uSpacing + uPadding);
  float ground = vGroundM * uExaggeration * uDisplace;
  vec3 d = vec3(foot, ground) - uTreeEye.xyz;
  float grow = smoothstep(CLUMP_CLOSED.x, CLUMP_CLOSED.y, closed);
  if (grow <= 0.0) return;
  float grownWide;
  float grownTall;
  float shows = cardThinned(ivec2(floor(foot / CLUMP_CELL_M)), 4, length(d), GROUP_CARD_M, grownWide, grownTall);
  if (shows <= 0.0) return;
  // Pictures 0, 1 conifers, 2 mixed, 3 broadleaf trees, by the share of conifers
  float c = t.g + 0.35 * (fract(seed * 977.1) - 0.5);
  int kind = c > 0.62 ? (fract(seed * 571.3) < 0.5 ? 0 : 1) : c > 0.3 ? 2 : 3;
  float s = aClump.w / GROUP_RADIUS_M * mix(0.7, 1.0, grow) * GROUP_SIZE;
  // Light and color in patches as the canopy beyond them (drawTrees), so that the forest keeps its shades at any distance
  float grove = groveOf(foot);
  float shift = closed * (canopyTint(foot, canopyHue(foot)) + groveColor(grove));
  float lift = CANOPY_LIGHT * mix(1.0, groveLight(grove), closed);
  vec3 tint = cardTint(TREE_TINT.x * (2.0 * fract(seed * 2741.3) - 1.0) + shift) * lift * GROUP_LIGHT;
  vec4 bake = uCardBake[kind];
  // The patches of light for each pixel (treeCardFragmentShader) where the group is large on the screen; smaller, one
  // light for the whole card, from its foot
  float sizePx = 2.0 * bake.x * s * grownWide * uCardPxPerM / max(length(d), 1.0);
  float perPixel = smoothstep(0.5 * GROUP_PATCHES_PX, GROUP_PATCHES_PX, sizePx);
  tint *= mix(max(1.0 + closed * ${glsl(CANOPY_PATCH_STRENGTH)} * canopyPatches(foot), 0.3), 1.0, perPixel);
  vPatches = closed * perPixel;
  cardTall = grownTall / grownWide;
  placeCard(foot, ground, bake.x * s * grownWide, bake.y * s * grownTall, bake.zw * s * grownWide, 6.2832 * fract(seed * 3137.1), kind, tint);
  vFacing *= shows;
  // A plane that shows nothing (edge on, seen from above or below, or faded out): not drawn, instead of read and thrown away
  if (vFacing < 0.02) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`

/**
 * Shade of the trees one by one on the ground (user, 2026-12-26): for each card of a tree, a patch laid on the ground
 * around its foot, darkening what is drawn under it (multiplied), so that only the pixels of the shade cost. Drawn after
 * the terrain, which hides it behind the cards and the relief; far off, the terrain darkens by the mean of it instead
 * (treeShadowAt)
 */
export const treeShadowVertexShader = /* glsl */ `
${treeCardHead}
${treeShadowCommon}
/** Size of the trees on the cards, in their crown radius on the ground (treeCardVertexShader) */
const float CARD_SIZE = 1.4;
/** Radius of the shade, in the half size of the card: conifers (x) and broadleaf trees (y) */
const vec2 SHADE_RADIUS = vec2(0.4, 0.6);
/** How far over the ground the patch lies (m), so that the terrain between its corners does not cover it */
const float SHADOW_LIFT = 0.3;
attribute vec2 aCell;
/** m from the foot, and the radius of the shade (m) */
varying vec2 vShadowAt;
varying float vRadius;
varying float vSeed;
/** How dark: as much as the card shows, less inside a closed canopy */
varying float vShadow;

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vShadow = 0.0;
  if (uTreeShadow <= 0.0) return;
  Tree tree = treeOf(ivec2(aCell));
  vec2 foot = (tree.foot - TREE_CELLS) * REAL_TREE_M;
  // Left out as the card (treeCardVertexShader), and where the shade would be only a few pixels
  float away = length(vec3(foot - uTreeEye.xy, finalHeightAt(vec2(sampleOf(foot))) * uExaggeration * uDisplace - uTreeEye.z));
  if (8.0 * uCardPxPerM / max(away, 1.0) < 3.0) return;
  float grownWide;
  float grownTall;
  float shows = cardThinned(ivec2(aCell) - ivec2(TREE_CELLS), 8, away, SINGLE_CARD_M, grownWide, grownTall);
  if (shows <= 0.0) return;
  float conifers;
  float stand;
  float wide;
  if (!treeStands(foot, tree.chance, conifers, stand, wide)) return;
  bool conifer = fract(tree.seed * 331.7) < conifers;
  int kind = (conifer ? 0 : 2) + (fract(tree.seed * 977.1) < 0.5 ? 0 : 1);
  float R = uCardBake[kind].x * REAL_TREE_M * (conifer ? CONIFER_MIN + CONIFER_RANGE * tree.size : CROWN_MIN + CROWN_RANGE * tree.size) * widenedBy(wide, conifer) * CARD_SIZE;
  float radius = R * min(grownWide, SINGLE_WIDE_MOST) * (conifer ? SHADE_RADIUS.x : SHADE_RADIUS.y);
  // The patch: a square around the foot, with room for the lobes of the outline
  vec2 at = (vec2(2.0 * position.x - 1.0, position.y)) * 1.3 * radius;
  vec2 world = foot + at;
  float ground = finalHeightAt(world / uSpacing + uPadding) * uExaggeration * uDisplace + SHADOW_LIFT;
  vec3 w = vec3(world - 0.5 * (uInner - 1.0) * uSpacing, ground);
  gl_Position = projectionMatrix * viewMatrix * vec4(w.xzy * uUnitsPerMeter, 1.0);
  vShadowAt = at;
  vRadius = radius;
  vSeed = tree.seed;
  vShadow = uTreeShadow * shows * shadowInside(foot);
}
`

export const treeShadowFragmentShader = /* glsl */ `
precision highp float;
${valueNoise}
uniform float uPixelShare;
varying vec2 vShadowAt;
varying float vRadius;
varying float vSeed;
varying float vShadow;

void main() {
  if (vShadow <= 0.0) discard;
  // m per pixel (of a full pixel, as the terrain), and how much the shade one by one shows there (shadowEach)
  float fw = max(fwidth(vShadowAt.x), fwidth(vShadowAt.y)) * uPixelShare;
  float each = smoothstep(3.0, 6.0, 8.0 / fw);
  vec2 sd = vec2(17.0 * vSeed + 4096.0);
  vec2 e = vShadowAt / vRadius;
  float r = length(e);
  if (r > 1.3) discard;
  // Darkest at the foot, fading out to an outline in lobes (noise around the circle, without a seam), a little uneven
  vec2 around = e / max(r, 1e-4);
  float edge = 0.75 + 0.5 * (0.6 * valueNoise(around * 1.8 + sd) + 0.4 * valueNoise(around * 4.0 + sd + 31.0));
  float shade = 1.0 - smoothstep(0.0, edge, r);
  shade *= shade * (0.8 + 0.2 * valueNoise(e * 3.0 + sd + 91.0));
  shade *= vShadow * each;
  if (shade <= 0.002) discard;
  // Multiplied with what is drawn (treeCards.ts)
  gl_FragColor = vec4(vec3(1.0 - shade), 1.0);
}
`

export const treeCardFragmentShader = /* glsl */ `
precision highp float;
${realisticSun}
${realisticHaze}
${heightFit}
uniform float uDisplace;
/** The pictures, 2 x 2, each TREE_CARD_FRAMES x TREE_CARD_FRAMES frames: color (alpha premultiplied), normal and light (alpha) */
uniform sampler2D uCardColor;
uniform sampler2D uCardNormal;
/** Pixel ratio drawn with over the full one (motionRatio.ts) */
uniform float uPixelShare;
/** Height (m) of the ground at the foot */
varying float vGroundM;
varying vec2 vUv;
varying vec2 vFrameA;
varying vec2 vFrameB;
varying vec2 vFrameC;
varying vec3 vFrameWeights;
varying float vKind;
varying float vTurn;
varying vec3 vSun;
varying vec3 vSky;
varying vec3 vTint;
varying float vDepthM;
varying float vFacing;
varying vec2 vWorld;
varying float vPatches;
varying float vLevel;
/** On the level planes of the groups, the dense pictures from above (assets groups-top-*.webp), 2 x 2 kinds */
uniform sampler2D uTopColor;
uniform sampler2D uTopNormal;
uniform float uDenseTop;
/** Samples inside the padding and their spacing (m): the cards end at the edges of the area */
uniform vec2 uInner;
uniform float uSpacing;
/** Alpha of the edge in each mipmap level, for each of the 2 x 2 kinds: of the pictures, of the dense ones (coverThresholds.ts) */
const float COVER_LEVELS = ${glsl(COVER_LEVELS)};
uniform float uCoverAt[${4 * COVER_LEVELS}];
uniform float uTopCoverAt[${4 * COVER_LEVELS}];
const float CARD_FRAMES = ${glsl(TREE_CARD_FRAMES)};
/**
 * Share of the rest toward 1 by which the edge of the leaves is raised far away (from mipmap level 1 to 4), and the width
 * of the edge in the change of the alpha over a pixel: picked by eye (user, 2026-12-26)
 */
const float CARD_FAR_THIN = 0.15;
const float CARD_EDGE_SOFT = 2.5;
/** Color luminance of a card above which it is held down, and the share of the rest that is left (user, 2026-12-22) */
/** Tuned by eye (forestTuning.ts) */
uniform float uCardKnee;
uniform float uCardKneeSlope;
uniform float uCardSaturation;
#define CARD_KNEE uCardKnee
#define CARD_KNEE_SLOPE uCardKneeSlope
${valueNoise}

void main() {
  // Not past the edges of the area, where the cards there would stick out over them (2D) or over the sides (3D)
  if (any(lessThan(vWorld, vec2(0.0))) || any(greaterThan(vWorld, (uInner - 1.0) * uSpacing))) discard;
  float k = floor(vKind + 0.5);
  vec2 at = vec2(mod(k, 2.0), floor(k / 2.0)) * CARD_FRAMES + vec2(vUv.x, 1.0 - vUv.y);
  vec2 atA = (at + vFrameA) / (2.0 * CARD_FRAMES);
  vec2 atB = (at + vFrameB) / (2.0 * CARD_FRAMES);
  vec2 atC = (at + vFrameC) / (2.0 * CARD_FRAMES);
  vec3 w = vFrameWeights;
  // Of a full pixel: else the pictures come from coarser mipmaps while the pixels are larger during a move, the trees thin
  // out and the view turns lighter until it ends
  vec2 gx = dFdx(at) / (2.0 * CARD_FRAMES) * uPixelShare;
  vec2 gy = dFdy(at) / (2.0 * CARD_FRAMES) * uPixelShare;
  bool dense = vLevel > 0.5 && uDenseTop > 0.5;
  vec2 atTop = (vec2(mod(k, 2.0), floor(k / 2.0)) + vec2(vUv.x, 1.0 - vUv.y)) * 0.5;
  vec2 tx = dFdx(atTop) * uPixelShare;
  vec2 ty = dFdy(atTop) * uPixelShare;
  // One picture where only one is weighed (the impostors, the level planes)
  bool one = dense || w.x >= 1.0;
  vec4 color = dense ? textureGrad(uTopColor, atTop, tx, ty) : textureGrad(uCardColor, atA, gx, gy);
  if (!one) color = w.x * color + w.y * textureGrad(uCardColor, atB, gx, gy) + w.z * textureGrad(uCardColor, atC, gx, gy);
  // A sharp edge at every distance, smooth over a pixel (alpha to coverage). The mipmaps mix the leaves with the gaps:
  // the edge is at the alpha that keeps the cover of the full picture in the mipmap read (coverThresholds.ts; as the
  // GPU picks it, the finer one along the longer axis of the pixel with an anisotropy of 4). A tree fading out is worn
  // away from its edges, the edge raised toward 1. Not the alpha itself to the coverage: its fixed dither repeats on
  // every card over another and showed as a moire
  vec2 texels = dense ? vec2(textureSize(uTopColor, 0)) : vec2(textureSize(uCardColor, 0));
  vec2 lx = (dense ? tx : gx) * texels;
  vec2 ly = (dense ? ty : gy) * texels;
  float most = max(dot(lx, lx), dot(ly, ly));
  float least = max(min(dot(lx, lx), dot(ly, ly)), 1e-8);
  float level = clamp(0.5 * log2(most + 1e-8) - min(0.5 * log2(most / least), 2.0), 0.0, COVER_LEVELS - 1.001);
  int at0 = int(k) * int(COVER_LEVELS) + int(level);
  float edge = dense ? mix(uTopCoverAt[at0], uTopCoverAt[at0 + 1], fract(level)) : mix(uCoverAt[at0], uCoverAt[at0 + 1], fract(level));
  // Far away the edge a little higher, so that the ground shows a little between the trees as it did (user, 2026-12-26)
  edge += CARD_FAR_THIN * smoothstep(1.0, 4.0, level) * (1.0 - edge);
  edge = mix(1.02, edge, vFacing);
  float cover = clamp((color.a - edge) / max(CARD_EDGE_SOFT * fwidth(color.a), 1e-3) + 0.5, 0.0, 1.0);
  if (cover < 0.05) discard;
  vec4 nt = dense ? textureGrad(uTopNormal, atTop, tx, ty) : textureGrad(uCardNormal, atA, gx, gy);
  if (!one) nt = w.x * nt + w.y * textureGrad(uCardNormal, atB, gx, gy) + w.z * textureGrad(uCardNormal, atC, gx, gy);
  // The normal from the axes of the pictures (y up) to the grid, turned with the tree
  vec3 n = vec3(nt.x, nt.z, nt.y) * 2.0 - 1.0;
  float c = cos(vTurn);
  float s = sin(vTurn);
  n.xy = mat2(c, s, -s, c) * n.xy;
  n = normalize(n);
  vec3 albedo = pow(color.rgb / max(color.a, 0.01), vec3(2.2)) * vTint;
  // Bright greens held down: above CARD_KNEE (luminance) only CARD_KNEE_SLOPE of the rest is left
  float bright = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
  if (bright > CARD_KNEE) albedo *= (CARD_KNEE + CARD_KNEE_SLOPE * (bright - CARD_KNEE)) / bright;
  // Saturation, around the luminance
  albedo = max(mix(vec3(dot(albedo, vec3(0.2126, 0.7152, 0.0722))), albedo, uCardSaturation), 0.0);
  // As the canopy on the ground in 2D (drawTrees)
  if (vPatches > 0.0) albedo *= max(1.0 + vPatches * ${glsl(CANOPY_PATCH_STRENGTH)} * canopyPatches(vWorld), 0.3);
  vec3 lit = albedo * (vSun * max(dot(n, REAL_SUN_DIR), 0.0) + vSky * nt.a);
  gl_FragColor = vec4(applyHaze(tintUnfit(lit, vGroundM, 0.0), vDepthM, uDisplace), cover);
}
`

/** Parts of the clumps of crowns (aCrown of canopyClumps.ts): the ring on the ground has this height */
export const CLUMP_GROUND_RING = -2

/**
 * Clumps of crowns as models (canopyClumps.ts) where the canopy is closed: one instance for each clump cell in view, of
 * no size where the canopy is not closed. Each crown is a dome, or a cone where conifers grow, standing on the ground
 */
export const canopyClumpVertexShader = /* glsl */ `
${common}
uniform float uExaggeration;
uniform float uUnitsPerMeter;
${waterStage}
${realisticSun}
${realisticCommon}
${treeCells}
uniform sampler2D uLight;
/** x: distance (m) from which the clumps are lighter models, about (0: none); y: 1 for the lighter models */
uniform vec2 uModelLod;
/** Height of a clump, in its radius */
const float CLUMP_HEIGHT = 0.7;
/** Conifers are cones of this share of the crown radius; the round crowns are no higher than this share of their top */
const vec2 CLUMP_CROWN = vec2(0.85, 0.55);
/**
 * Light of the clumps (factor), so that they have the mean light of the canopy of the ground on the same pixels (measured
 * by drawing a view also without models: 0.95 to 1.02 times in the Alps, 0.81 to 0.93 in the Black Forest, where
 * the ground shows more meadow at the edges); color of each crown of its own, in units of REAL_TREE_TINT
 */
const float CLUMP_LIGHT = 1.0;
const float CLUMP_OWN_TINT = 0.3;
/**
 * Crowns are ragged, not smooth domes: each corner moves out or in by this share of the radius (x) and up or down by this
 * share of it (y), and its normal tilts by up to z, so that a crown shows as tufts and not as one lump
 */
const vec3 CLUMP_RAGGED = vec3(0.35, 0.3, 0.7);

// position: on a unit dome, x and y around, z the sine of the latitude (CLUMP_GROUND_RING: on the ground)
/** The crown in the clump of radius 1: center, radius, top (share of the clump height) */
attribute vec4 aCrown;
/** A random number of the crown */
attribute float aBlob;
/** The clump: foot (m on the grid), random number, radius (m) */
attribute vec4 aClump;

varying vec3 vNormal;
varying vec3 vDark;
varying vec3 vLight;
/** Sun and sky on the ground at the foot, as for the terrain around */
varying vec3 vLit;
/**
 * How high in its crown 0..1 and in the clump 0..1 the place is: less light gets there. Worked out in the fragment
 * shader, so that the full and the lighter clumps with fewer rings are as light
 */
varying vec2 vUp;
varying float vDepthM;
/** Height (m) of the ground at the foot */
varying float vGroundM;
/** Position (m): on the grid, height over the ground */
varying vec3 vSpot;

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vec2 foot = aClump.xy;
  vec4 t = texelFetch(uTreeDensity, sampleOf(foot), 0);
  float closed = canopyClosed(t.r);
  if (closed < CLUMP_CLOSED.x || uTreeEye.w <= 0.0) return;
  vec2 d = foot - uTreeEye.xy;
  float z = finalHeightAt(vec2(sampleOf(foot))) * uExaggeration - uTreeEye.z;
  float away = reachAway(vec3(d, z));
  // Toward the end of the range the clumps sink into the trees of the ground (isModel)
  float grow = smoothstep(CLUMP_CLOSED.x, CLUMP_CLOSED.y, closed) * (1.0 - smoothstep(MODEL_REACH_MIN, 1.0, away / uTreeEye.w));
  if (grow <= 0.0) return;
  // Each clump turns lighter at a distance of its own, so that no line shows
  bool lighter = uModelLod.x > 0.0 && away >= uModelLod.x * (0.8 + 0.4 * fract(aClump.z * 719.3));
  if (lighter != (uModelLod.y > 0.5)) return;

  float size = aClump.w;
  float high = size * CLUMP_HEIGHT * (1.0 + 0.3 * fract(aClump.z * 91.7)) * grow;
  float a = 6.2832 * fract(aClump.z * 3137.1);
  mat2 turn = mat2(cos(a), sin(a), -sin(a), cos(a));
  vec2 crownAt = foot + turn * aCrown.xy * size;
  // Each grove of its own height and share of conifers
  float grove = groveOf(crownAt);
  high *= GROVE_HEIGHT.x + GROVE_HEIGHT.y * fract(grove * 13.7);
  bool cone = fract(aBlob * 7.13 + aClump.z * 3.17) < clamp(t.g + GROVE_CONIFER * (2.0 * fract(grove * 29.3) - 1.0), 0.0, 1.0);
  float r = aCrown.z * size;
  float top = aCrown.w * high;
  bool ground = position.z < ${glsl(CLUMP_GROUND_RING + 0.5)};
  vec3 local;
  vec3 n;
  float up;
  if (cone) {
    // From a fifth of its height up, with a skirt down to the ground
    float k = ground ? 0.0 : clamp((position.z + 0.35) / 1.35, 0.0, 1.0);
    float rr = r * CLUMP_CROWN.x;
    vec2 u = normalize(position.xy + 1e-5);
    local = ground ? vec3(u * rr * 0.9, -1.0) : vec3(u * rr * (1.0 - k), top * (0.2 + 0.8 * k));
    n = normalize(vec3(u * top * 0.8, rr));
    up = 0.45 + 0.55 * k;
  } else {
    float rz = min(r, top * CLUMP_CROWN.y);
    local = ground ? vec3(position.xy * r * 0.9, -1.0) : vec3(position.xy * r, top - rz + position.z * rz);
    n = ground ? vec3(position.xy, 0.0) : normalize(vec3(position.xy / r, position.z / rz));
    up = ground ? 0.0 : (position.z + 0.5) / 1.5;
  }
  if (!ground) {
    vec4 h = fract(sin(dot(position, vec3(12.99, 78.23, 37.72)) + aBlob * 91.7 + aClump.z * 13.1 + vec4(0.0, 1.7, 3.1, 4.3)) * 43758.55);
    local.xy *= 1.0 + CLUMP_RAGGED.x * (2.0 * h.x - 1.0);
    local.z += CLUMP_RAGGED.y * r * (2.0 * h.y - 1.0) * up;
    n = normalize(n + CLUMP_RAGGED.z * vec3(2.0 * h.zw - 1.0, 0.0));
  }
  vNormal = vec3(turn * n.xy, n.z);
  vUp = vec2(up, clamp(local.z / max(high, 1.0), 0.0, 1.0));
  vec2 p = foot + turn * (aCrown.xy * size + local.xy);
  vSpot = vec3(p, local.z);

  // Light and color as the trees one by one (nearTreeVertexShader) and the canopy of the ground beyond (drawTrees): by
  // the clump of trees (canopyDome) at the crown, so that its pattern goes on past the end of the range; a little of each crown's own
  vec3 dome = canopyDome(crownAt, CANOPY_CLUMP_M);
  float shift = closed * (canopyTint(crownAt, 2.0 * dome.z - 1.0) + groveColor(grove)) + CLUMP_OWN_TINT * (aBlob - 0.5);
  float lift = CANOPY_LIGHT * CLUMP_LIGHT * max(1.0 + closed * clumpLight(dome), 0.3) * mix(1.0, groveLight(grove), closed);
  vec3 tint = (1.0 + (TREE_TINT.x * (2.0 * fract(aBlob * 53.1) - 1.0) + shift) * REAL_TREE_TINT) * lift;
  vDark = (cone ? REAL_CONIFER_DARK : REAL_TREE_DARK) * tint;
  vLight = (cone ? REAL_CONIFER_LIGHT : REAL_TREE_LIGHT) * tint;

  vec2 g = foot / uSpacing + uPadding;
  vec2 slope = vec2(finalHeightAt(g + vec2(1.0, 0.0)) - finalHeightAt(g - vec2(1.0, 0.0)), finalHeightAt(g + vec2(0.0, 1.0)) - finalHeightAt(g - vec2(0.0, 1.0)));
  vec3 groundNormal = normalize(vec3(-slope / (2.0 * uSpacing) * uExaggeration, 1.0));
  vec2 light = textureLod(uLight, (g + 0.5) / uSide, 0.0).rg;
  vLit = REAL_SUN * (max(dot(groundNormal, REAL_SUN_DIR), 0.0) * light.r)
    + REAL_SKY * (mix(1.0, light.g, REAL_SKY_OCCLUSION) * (0.55 + 0.45 * groundNormal.z));

  vGroundM = finalHeightAt(g);
  // Each point of a crown on the ground under it; x right, y down, z up on the grid; in the scene y is up
  vec3 world = vec3(p - 0.5 * (uInner - 1.0) * uSpacing, finalHeightAt(p / uSpacing + uPadding) * uExaggeration + local.z);
  gl_Position = projectionMatrix * viewMatrix * vec4(world.xzy * uUnitsPerMeter, 1.0);
  vDepthM = gl_Position.w / uUnitsPerMeter;
}
`

export const canopyClumpFragmentShader = /* glsl */ `
precision highp float;
${realisticSun}
${realisticHaze}
${heightFit}
uniform float uDisplace;

varying vec3 vNormal;
varying vec3 vDark;
varying vec3 vLight;
varying vec3 vLit;
varying vec2 vUp;
varying float vDepthM;
varying float vGroundM;
varying vec3 vSpot;

/** Sizes (m) of the tufts of leaves, coarse and fine */
const vec2 LEAF_M = vec2(2.0, 0.8);
/**
 * Tufts: their contrast, and below which noise value they are gaps into the dark of the crown. Where they are finer than
 * the pixels they give way to their mean light
 */
const vec2 CLUMP_TUFTS = vec2(1.3, 0.35);
const float CLUMP_TUFTS_MEAN = 0.92;

float hash3(vec3 p) {
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  vec2 e = vec2(1.0, 0.0);
  return mix(mix(mix(hash3(i), hash3(i + e.xyy), f.x), mix(hash3(i + e.yxy), hash3(i + e.xxy), f.x), f.y),
    mix(mix(hash3(i + e.yyx), hash3(i + e.xyx), f.x), mix(hash3(i + e.yxx), hash3(i + e.xxx), f.x), f.y), f.z);
}

void main() {
  // Tufts of leaves in light and shade, fading out before they are finer than the pixels
  float fw = length(fwidth(vSpot));
  float leaf = 0.6 * noise3(vSpot / LEAF_M.x) + 0.4 * noise3(vSpot / LEAF_M.y + 17.0);
  float tufts = (1.0 + CLUMP_TUFTS.x * (leaf - 0.5)) * mix(0.35, 1.0, smoothstep(CLUMP_TUFTS.y - 0.1, CLUMP_TUFTS.y + 0.1, leaf));
  tufts = mix(CLUMP_TUFTS_MEAN, tufts, 1.0 - smoothstep(0.8, 2.5, fw));
  // Less light low in a crown and low in the clump
  float shade = mix(0.45, 1.05, smoothstep(0.0, 0.93, vUp.x)) * mix(0.7, 1.0, vUp.y);
  float sun = clamp(0.45 + 0.65 * dot(normalize(vNormal), REAL_SUN_DIR), 0.0, 1.2);
  vec3 c = mix(vDark, vLight, sun * shade * tufts);
  gl_FragColor = vec4(applyHaze(tintUnfit(c * vLit, vGroundM, 0.0), vDepthM, uDisplace), 1.0);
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
/** Width and height of the plane in scene units */
uniform vec2 uSize;

#ifndef LINE
attribute float aType;
#endif
/** Position on the area (0..1 inside); the mesh also covers the fetch padding, which is cut in the fragment shader */
varying vec2 vArea;
/** Grid coordinates (samples) */
varying vec2 vGrid;
varying float vType;
/** Distance (m) from the camera along the view (the haze) */
varying float vDepthM;
#ifdef SHORE
/** The water sample whose level the surface has here */
attribute vec2 aBank;
/** Level of the water beside it (m) */
varying float vLevel;
#endif
/** Height of the surface (m) */
varying float vSurface;
/** Position in the scene (the view direction of the realistic water) */
varying vec3 vWorld;

void main() {
  vec2 g = position.xy;
  float u = (g.x - uPadding) / (uInner.x - 1.0);
  float v = 1.0 - (g.y - uPadding) / (uInner.y - 1.0);
#ifdef SHORE
  float surface = surfaceAt(aBank, aType > 1.5);
  vLevel = surface;
  // On the land side it ends in the ground, also where that is lower than the water
  if (position.z > 0.5) surface = min(surface, bankTop(ivec2(g), finalHeightAt(g)));
  vSurface = surface;
#elif defined(LINE)
  float surface = lineSurfaceAt(ivec2(g));
  vSurface = surface;
#else
  float surface = surfaceAt(g, aType > 1.5);
  vSurface = surface;
#endif
  vec3 p = vec3((vec2(u, v) - 0.5) * uSize, surface * uExaggeration * uUnitsPerMeter * uDisplace);
  vWorld = (modelMatrix * vec4(p, 1.0)).xyz;
  vArea = vec2(u, v);
  vGrid = g;
#ifdef LINE
  vType = 2.0;
#else
  vType = aType;
#endif
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  vDepthM = gl_Position.w / uUnitsPerMeter;
}
`

/**
 * Water surface color, display only (nothing here reaches the output): the set color at the set opacity everywhere,
 * whatever the depth or the camera. Only beyond the mapped
 * shoreline (SEA, SHORE) it fades out to where it meets the ground, which hides that this line follows the samples
 */
export const waterFragmentShader = /* glsl */ `
${common}
${waterStage}
${waterSurface}
uniform float uOpacity;
/** Correction editing: shade the water by the area depth correction */
uniform bool uCorrectionShade;
/** 1 in 3D, 0 in 2D */
uniform float uDisplace;
/** Water color (0..1, as written: no color space conversion, like the ramp) */
uniform vec3 uWaterColor;
${realisticHaze}
${heightFit}
varying vec2 vArea;
varying vec2 vGrid;
varying float vDepthM;
/** 1 sea, 2 fresh water */
varying float vType;
#ifdef SHORE
varying float vLevel;
#endif
varying float vSurface;
varying vec3 vWorld;

/** How fast the strip fades from the mapped shoreline on where the bank is gentle (m of depth per m of distance) */
const float SHORE_FADE = 1.5;
/** Depth (m) from which on the water is full whatever the distance from the mapped shoreline */
const float FULL_DEPTH_M = 0.5;
/** Where the water of a water line and of thin water ends up the sides of the channel (samples beyond the flat bottom) */
const vec2 CHANNEL_END = vec2(1.25, 0.85);
/** Width of the soft edge there (samples), at least a pixel */
const float CHANNEL_END_SOFT = 0.12;
/** Foam there against that on raised land, whose shallows widen it: band and strength */
const float LEVEL_FOAM_WIDE = 2.0;
const float LEVEL_FOAM_MORE = 2.0;

${shoreHeight}
${meshHeight}
/** Distance (m) from the end of the water of a channel (CHANNEL_END), positive inside. edges: channelEdges */
float insideChannel(vec2 edges) {
  vec2 inside = CHANNEL_END * uSpacing - edges;
  return max(inside.x, inside.y);
}

/**
 * Cover of the sea 0..1 beyond its polygons: up to where the ground passes the sea level, so that the coast follows the slope settings,
 * and in 3D on into the dips of the mesh beside it, which would show as a gap
 */
float seaCover(vec2 g) {
  float cover = seaReaches(g) ? smoothstep(0.0, FULL_DEPTH_M, uSeaLevel - shoreHeightAt(g)) : 0.0;
  if (cover < 1.0 && uDisplace > 0.5 && bilinear(uToOcean, g) < 1.5 * max(uMeshCell.x, uMeshCell.y) * uSpacing) {
    cover = max(cover, smoothstep(0.0, FULL_DEPTH_M, uSeaLevel - meshHeightAt(g, true)));
  }
  return cover;
}
/** Correction for a full shade (m): DEPTH_CORRECTION_LIMIT */
const float SHADE_FULL_M = ${glsl(DEPTH_CORRECTION_LIMIT)};

${realisticCommon}
${realisticSun}
/** Sun and sky of the realistic colors (lightFragmentShader): the terrain's shadow on the water */
uniform sampler2D uLight;
/**
 * Realistic water (display only, user decisions 2026-12-19): the deep water in the set color at the set opacity, as in
 * the other color modes; turquoise and more see-through only in a narrow band of shallows, by the depth or, where the
 * bottom is not carved, by the distance from the shore. Darker in the terrain's shadow; in 3D a little of the sky
 * reflects toward the horizon (Fresnel) and the sun glints on fine ripples. Thin foam along the shores.
 * The sea (user decision 2026-12-30): clear at the shore, so that the beach goes on under it, then the color of the
 * shallows by the latitude, then the set color. A set color of the user's own (uWaterAuto off) stays the same in the
 * shallows. The set opacity scales all of it
 */
/** Water color Auto: the shallows have a color of their own */
uniform bool uWaterAuto;
const vec3 REAL_WATER_TURQUOISE = vec3(0.20, 0.45, 0.45);
/** Share of the turquoise in the shallows, and their opacity as a share of the set opacity */
const float REAL_WATER_SHALLOW_TINT = 0.5;
const float REAL_WATER_SHALLOW_ALPHA = 0.8;
/** Shallows of a cold and of a warm sea (uSeaWarmth) */
const vec3 REAL_SEA_COLD = vec3(0.15, 0.33, 0.37);
const vec3 REAL_SEA_WARM = vec3(0.09, 0.56, 0.54);
/** Depth (m) over which they turn 63 % of the way to the deep sea, and over which the water at the shore gets its opacity */
const float REAL_SEA_DEPTH_M = 15.0;
const float REAL_SEA_CLEAR_M = 1.8;
/** Opacity at the very shore, as a share of the set opacity */
const float REAL_SEA_SHORE_ALPHA = 0.25;
/** How far from a river mouth (m), on both sides, the water of the sea turns into fresh water */
const float REAL_ESTUARY_M = 400.0;
/** The same for the opacity on the side of the sea (m): short, so that the coast beside a mouth keeps its clear edge */
const float REAL_ESTUARY_CLEAR_M = 60.0;
const vec3 REAL_WATER_SKY = vec3(0.60, 0.70, 0.82);
/** Most of the sky reflection, at grazing views */
const float REAL_WATER_SKY_MAX = 0.35;
const vec3 REAL_WATER_GLINT = vec3(1.0, 0.95, 0.85);
const vec3 REAL_FOAM = vec3(0.90, 0.93, 0.95);
/** Depth (m) over which the shallows turn 63 % of the way to the deep water, and the distance from the shore (m) that does the same */
const float REAL_WATER_DEPTH_M = 5.0;
const float REAL_WATER_SHORE_M = 80.0;
/** Wavelength (m) and slope of the ripples */
const float REAL_RIPPLE_M = 6.0;
const float REAL_RIPPLE_SLOPE = 0.12;
/** Sharpness and strength of the sun's glint on the ripples */
const float REAL_GLINT_POWER = 600.0;
const float REAL_GLINT_STRENGTH = 0.8;
/**
 * Foam along the shore of the sea (user decisions 2026-12-19): faint, strongest where the water ends and fading out toward
 * the open sea over at least REAL_FOAM_PX screen pixels or REAL_FOAM_M, a little uneven along its length (grain in m,
 * and how much it thins out between the grains). None at river mouths
 */
const float REAL_FOAM_M = 12.0;
const float REAL_FOAM_PX = 3.0;
const float REAL_FOAM_STRENGTH = 0.18;
const float REAL_FOAM_GRAIN_M = 4.0;
const float REAL_FOAM_BREAKUP = 0.3;
/** Short wave crests in the shallows of the sea (user decision 2026-12-30): distance (m) between their rows, how far out they go, strength */
const float REAL_CREST_M = 24.0;
const float REAL_CREST_REACH_M = 90.0;
const float REAL_CREST_STRENGTH = 0.75;
/**
 * Foam along the banks of fresh water (user decision 2026-12-27): a narrower band than at the sea and more uneven
 */
const float REAL_FRESH_FOAM_M = 4.0;
const float REAL_FRESH_FOAM_PX = 2.0;
const float REAL_FRESH_FOAM_STRENGTH = 0.3;
const float REAL_FRESH_FOAM_BREAKUP = 0.6;
/** Steps of the way to the bank (bankDistance). A uniform, so that the compiler does not unroll the height reads */
uniform int uFoamSteps;
${riverMouths}

/** 1 where the water at continuous sample index g looks like the sea, 0 like fresh water: half of each where a river runs into the sea, all of the one from REAL_ESTUARY_M on */
float likeSea(vec2 g, bool sea) {
  if (sea) return 0.5 + 0.5 * smoothstep(0.0, REAL_ESTUARY_M, bilinear(uToFresh, g));
  // Straight, as for the sea, not along the water: not every sample of a channel or of its banks has that distance, and it
  // would show steps where polygons, channels and banks meet
  return 0.5 - 0.5 * smoothstep(0.0, REAL_ESTUARY_M, bilinear(uToOcean, g));
}

/** Color and opacity of realistic water at continuous sample index g, depth (m) under the surface */
vec4 realisticWater(vec2 g, float depth, bool sea) {
  float off = max(-bilinear(uSdf, g), 0.0);
  float d = max(depth, 0.0);
  // The sea. Far out by the distance as well, where the bottom is not carved or deep: a shallow sea keeps its color
  float deepSea = max(1.0 - exp(-d / REAL_SEA_DEPTH_M), 0.9 * smoothstep(40.0, 300.0, off) * max(smoothstep(6.0, 20.0, d), 1.0 - smoothstep(0.5, 2.0, d)));
  vec3 c = mix(mix(REAL_SEA_COLD, REAL_SEA_WARM, uSeaWarmth), uWaterColor, deepSea);
  float a = mix(REAL_SEA_SHORE_ALPHA, 1.0, 1.0 - exp(-d / REAL_SEA_CLEAR_M));
  float salt = likeSea(g, sea);
  if (salt < 1.0) {
    float deep = max(1.0 - exp(-d / REAL_WATER_DEPTH_M), 0.85 * smoothstep(0.0, REAL_WATER_SHORE_M, off));
    c = mix(mix(mix(uWaterColor, REAL_WATER_TURQUOISE, REAL_WATER_SHALLOW_TINT), uWaterColor, deep), c, salt);
    float clear = sea ? 0.5 + 0.5 * smoothstep(0.0, max(REAL_ESTUARY_CLEAR_M, 3.0 * uSpacing), bilinear(uToFresh, g)) : salt;
    a = mix(mix(REAL_WATER_SHALLOW_ALPHA, 1.0, deep), a, clear);
  }
  // No turquoise at the mouths (user decision 2026-12-30): the shallows there show by the opacity alone
  c = mix(c, uWaterColor, 1.0 - abs(2.0 * salt - 1.0));
  if (!uWaterAuto) c = uWaterColor;
  a *= uOpacity;
  float sun = texture(uLight, (g + 0.5) / uSide).r;
  c *= mix(0.7, 1.05, sun);

  vec2 p = (g - uPadding) * uSpacing;
  float fw = max(fwidth(p.x), fwidth(p.y));
  // Ripples: the slope of a fractal noise, finer octaves fading out with the zoom like the ground
  float h = max(fw, 1.0);
  float f0 = fbm(p, fw, REAL_RIPPLE_M);
  vec2 slope = vec2(fbm(p + vec2(h, 0.0), fw, REAL_RIPPLE_M) - f0, fbm(p + vec2(0.0, h), fw, REAL_RIPPLE_M) - f0) / h;
  vec3 n = normalize(vec3(-slope * REAL_RIPPLE_SLOPE * REAL_RIPPLE_M, 1.0));
  if (uDisplace > 0.0) {
    // To the camera, from the scene (y up, z south) to the grid (x right, y down, z up)
    vec3 v = normalize(cameraPosition - vWorld);
    v = vec3(v.x, v.z, v.y);
    float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
    float sky = REAL_WATER_SKY_MAX * fresnel * uDisplace;
    c = mix(c, REAL_WATER_SKY * mix(0.75, 1.0, sun), sky);
    a = mix(a, 1.0, sky);
    float glint = pow(max(dot(n, normalize(REAL_SUN_DIR + v)), 0.0), REAL_GLINT_POWER) * sun * uDisplace;
    c += REAL_WATER_GLINT * glint * REAL_GLINT_STRENGTH;
    a = max(a, min(glint * REAL_GLINT_STRENGTH, 1.0));
  }
  return vec4(c, a);
}

#ifndef LINE
/**
 * Height (m) of the ground that ends the strip along the banks. The heights alone, not the dips of the 3D mesh: those
 * would put water on the land beside narrow rivers that 2D does not show
 */
float bankHeightAt(vec2 g) {
  return bilinear(uSdf, g) < 1.5 * uSpacing ? freshShoreAt(g) : finalHeightAt(g);
}

/** Depth (m) of the strip along the banks where it stands at this level by the water: it comes down to land lower than that (waterVertexShader) */
float bankDepthAt(vec2 g, float level) {
  vec2 c = clamp(g, vec2(0.0), uSide - 1.0);
  ivec2 i = ivec2(floor(c));
  vec2 t = c - vec2(i);
  vec4 h;
  for (int k = 0; k < 4; k++) {
    ivec2 at = min(i + ivec2(k & 1, k >> 1), ivec2(uSide) - 1);
#ifdef STAGED_HEIGHTS
    float land = texelFetch(uStaged, at, 0).r;
#else
    float land = stagedSample(at);
#endif
    h[k] = maskAtSample(at) != 0 || land >= level ? level : min(level, bankTop(at, land));
  }
  float surface = mix(mix(h.x, h.y, t.x), mix(h.z, h.w, t.x), t.y);
  return surface - bankHeightAt(g);
}

/** Depth (m) of the sea beyond its polygons, 0 or less where it does not go: as seaCover */
float seaDepthAt(vec2 g) {
  float d = seaReaches(g) ? uSeaLevel - shoreHeightAt(g) : 0.0;
  if (d <= 0.0 && uDisplace > 0.5) d = uSeaLevel - meshHeightAt(g, true);
  return d;
}

/**
 * Distance (m) from the end of the water, wide or more where it is no matter. The water ends where it meets the ground,
 * not at the mapped shoreline: it goes on beyond that on the strip (SHORE) and as the sea beyond its polygons (SEA)
 */
float bankDistance(vec2 g, bool sea, float wide) {
  float sdf = bilinear(uSdf, g);
#ifdef SEA
  // No shoreline to go by out here: up the slope of the ground, if that comes out of the sea within the band
  if (-sdf >= wide) return wide;
  vec2 rise = vec2(finalHeightAt(g + vec2(1.0, 0.0)) - finalHeightAt(g - vec2(1.0, 0.0)), finalHeightAt(g + vec2(0.0, 1.0)) - finalHeightAt(g - vec2(0.0, 1.0)));
  float slope = length(rise) / (2.0 * uSpacing);
  float depth = max(uSeaLevel - shoreHeightAt(g), 0.0);
  if (slope < 0.01 || depth > 2.0 * wide * slope) return wide;
  vec2 way = rise / length(rise);
  float away = 0.0;
  float last = depth;
  for (int k = 1; k <= uFoamSteps; k++) {
    float x = wide * float(k) / float(uFoamSteps);
    float d = uSeaLevel - shoreHeightAt(g + way * x / uSpacing);
    if (d <= 0.0) return mix(away, x, last / (last - d));
    away = x;
    last = d;
  }
  return wide;
#else
  // Outward from here, or from the mapped shoreline on, until the water beyond it runs into the ground
  float away = max(-sdf, 0.0);
  if (away >= wide) return wide;
  vec2 way = vec2(bilinear(uSdf, g + vec2(1.0, 0.0)) - bilinear(uSdf, g - vec2(1.0, 0.0)), bilinear(uSdf, g + vec2(0.0, 1.0)) - bilinear(uSdf, g - vec2(0.0, 1.0)));
  // Water or land about as narrow as the samples: the distances between them say nothing there (they stay near 0 all
  // the way across, and do not change by a meter per meter)
  float change = length(way) / (2.0 * uSpacing);
  if (change < 0.35) return wide;
  way = normalize(way);
#ifdef SHORE
  float level = vLevel;
#else
  // As the strip: the level of the water sample by the shoreline
  float level = sea ? uSeaLevel : surfaceAt(floor(g - way * max(sdf / uSpacing + 0.75, 0.0) + 0.5), true);
#endif
  float from = away;
  float last = 0.0;
  for (int k = 0; k <= uFoamSteps; k++) {
    float x = mix(from, wide, float(k) / float(uFoamSteps));
    vec2 at = g + way * x / uSpacing;
    float d = (sea ? seaDepthAt(at) : bankDepthAt(at, level)) - 0.01;
    // A channel is water too, and ends by its cover
    if (!sea && (uWaterLines || uThinWater)) d = max(d, channelCover(at, 0.0) - 0.35);
    if (d <= 0.0) return mix(wide, k > 0 ? mix(away, x, last / (last - d)) : away, smoothstep(0.35, 0.75, change));
    away = x;
    last = d;
  }
  return wide;
#endif
}

/** Wave crests 0..1 at this depth (m): along the shore, in pieces, gone where they would be thinner than the pixels */
float seaCrests(vec2 g, float depth) {
  float off = -bilinear(uSdf, g);
  if (off <= 3.0 || off >= REAL_CREST_REACH_M) return 0.0;
  vec2 p = (g - uPadding) * uSpacing;
  float fw = max(fwidth(p.x), fwidth(p.y));
  float share = smoothstep(3.0, 10.0, off) * (1.0 - smoothstep(30.0, REAL_CREST_REACH_M, off)) * (1.0 - smoothstep(5.0, 14.0, depth)) * (1.0 - smoothstep(2.0, 6.0, fw));
  if (share <= 0.0) return 0.0;
  float t = fract(off / REAL_CREST_M + 2.0 * fbm(p + 500.0, fw, 110.0));
  float crest = smoothstep(0.0, 0.06, t) * (1.0 - smoothstep(0.06, 0.3, t));
  float pieces = smoothstep(0.55, 0.68, fbm(p + 7000.0, fw, 60.0));
  return crest * pieces * share * mix(0.4, 1.0, smoothstep(0.35, 0.65, fbm(p + 9000.0, fw, 5.0))) * REAL_CREST_STRENGTH * awayFromMouths(g);
}

/** Foam 0..1 along the shore of the sea or the banks of fresh water */
float shoreFoam(vec2 g, bool sea) {
  vec2 p = (g - uPadding) * uSpacing;
  float fw = max(fwidth(p.x), fwidth(p.y));
  // Fresh water: none on what lies farther out on low land, thin patches of the strip
  float share = sea ? 1.0 : 1.0 - smoothstep(1.0, 2.0, bilinear(uSdf, g) / uSpacing);
  if (share <= 0.0) return 0.0;
  float wide = sea ? max(REAL_FOAM_M, REAL_FOAM_PX * fw) : max(REAL_FRESH_FOAM_M, REAL_FRESH_FOAM_PX * fw);
  float foam = 1.0 - bankDistance(g, sea, wide) / wide;
  if (foam <= 0.0) return 0.0;
  foam *= foam * share * (sea ? REAL_FOAM_STRENGTH * awayFromMouths(g) : REAL_FRESH_FOAM_STRENGTH);
  return foam * mix(1.0 - (sea ? REAL_FOAM_BREAKUP : REAL_FRESH_FOAM_BREAKUP), 1.0, smoothstep(0.35, 0.65, fbm(p + 9000.0, fw, REAL_FOAM_GRAIN_M)));
}
#else
/** How much (m) the ground at continuous sample index g was lowered */
float carvedAt(vec2 g) {
  return heightAt(g) - finalHeightAt(g);
}

/**
 * Foam 0..1 along the sides of a channel, at this depth (m) of its water: strongest where the water ends. On land that is
 * not raised by the smooth distance, as the edge itself; on raised land where the sides reach the surface.
 * None where the channel is only a few pixels wide, which would turn white, and where it runs into other water
 */
float lineFoam(vec2 g, float depth) {
  vec2 p = (g - uPadding) * uSpacing;
  float fw = max(fwidth(p.x), fwidth(p.y));
  vec2 edges = channelEdges(g);
  bool thin = edges.y < edges.x;
  float wide = (thin ? ${glsl(LINE_CORE_PX)} * uSpacing : lineCore()) + 0.55 * uSpacing;
  float share = 1.0 - smoothstep(0.12, 0.35, fw / wide);
  if (share <= 0.0 || min(edges.x, edges.y) > 2.0 * uSpacing) return 0.0;
  float beyond = bilinear(uSdf, g) / uSpacing;
  float band = max(REAL_FRESH_FOAM_M, REAL_FRESH_FOAM_PX * fw);
  float raised = landRaised();
  float foam = 0.0;
  if (raised < 1.0) {
    foam = 1.0 - clamp(insideChannel(edges) / (LEVEL_FOAM_WIDE * band), 0.0, 1.0);
    foam *= foam * LEVEL_FOAM_MORE * smoothstep(0.5, 1.0, beyond);
  }
  if (raised > 0.0) {
    // Up the side from here: by what the channel took away, not by the ground, which also falls along the river
    vec2 rise = vec2(carvedAt(g + vec2(0.5, 0.0)) - carvedAt(g - vec2(0.5, 0.0)), carvedAt(g + vec2(0.0, 0.5)) - carvedAt(g - vec2(0.0, 0.5)));
    // Not on a level shelf beside the channel, where the ground itself is flatter than what was carved
    vec2 lie = vec2(finalHeightAt(g + vec2(0.5, 0.0)) - finalHeightAt(g - vec2(0.5, 0.0)), finalHeightAt(g + vec2(0.0, 0.5)) - finalHeightAt(g - vec2(0.0, 0.5)));
    float slope = min(length(rise), length(lie)) / uSpacing;
    float steep = 1.0 - clamp(max(depth, 0.0) / max(slope, 0.01) / band, 0.0, 1.0);
    steep *= steep * smoothstep(0.03, 0.15, slope) * (thin ? 1.0 : smoothstep(1.5, 2.5, beyond)) * channelCoverOf(min(edges.x, edges.y), CHANNEL_RISE);
    foam = mix(foam, steep, raised);
  }
  foam *= share * REAL_FRESH_FOAM_STRENGTH;
  if (foam <= 0.0) return 0.0;
  return foam * mix(1.0 - REAL_FRESH_FOAM_BREAKUP, 1.0, smoothstep(0.35, 0.65, fbm(p + 9000.0, fw, REAL_FOAM_GRAIN_M)));
}
#endif

void main() {
  // Only the area: the water polygons reach into the fetch padding around it, where the terrain is not drawn
  if (any(lessThan(vArea, vec2(0.0))) || any(greaterThan(vArea, vec2(1.0)))) discard;
  float bottom = finalHeightAt(vGrid);
  float bottomChange = fwidth(bottom);
#ifdef SHORE
  // Inside the ground. By the heights, not the depth buffer: level land has the height of the water
  float depth = vSurface - bankHeightAt(vGrid);
  if (depth <= 0.01) discard;
#endif
  vec3 color = uWaterColor;
  float alpha = uOpacity;
  float foam = 0.0;
  // Correction editing: the blue gets darker with the correction (user decision 2026-12-07). More opaque too in 2D
  // only: in 3D the water stays see-through so that the carved bottom shows (user decision 2026-12-07)
  if (uCorrectionShade) {
    float k = clamp(bilinear(uCorrection, vGrid) / SHADE_FULL_M, 0.0, 1.0);
    color = mix(color, vec3(0.02, 0.05, 0.16), k);
    if (uDisplace < 0.5) alpha = mix(alpha, 0.85, k);
  } else if (uRealistic) {
#ifdef SHORE
    // From the depth of the polygons at the mapped shoreline, so that no line shows there, to that over the smoothed ground
    float waterDepth = mix(vSurface - bottom, depth, smoothstep(0.0, uSpacing, bilinear(uSdf, vGrid)));
#else
    float waterDepth = vSurface - finalHeightAt(vGrid);
#endif
#ifdef LINE
    vec4 r = realisticWater(vGrid, waterDepth, false);
#else
    vec4 r = realisticWater(vGrid, waterDepth, vType < 1.5);
#endif
    color = r.rgb;
    alpha = r.a;
#ifdef LINE
    foam = lineFoam(vGrid, waterDepth);
#else
    foam = shoreFoam(vGrid, vType < 1.5);
    if (vType < 1.5) foam = max(foam, seaCrests(vGrid, waterDepth));
#endif
  }
#ifdef SHORE
  // Full at the mapped shoreline and over a steep bank, gone where the surface meets the ground
  alpha *= max(smoothstep(0.0, FULL_DEPTH_M, depth), smoothstep(0.0, 1.0, depth / (depth + SHORE_FADE * max(bilinear(uSdf, vGrid), 0.0))));
  // Not beyond the end of the water of a channel, where the samples would leave specks
  if (uThinWater || uWaterLines) {
    float past = -insideChannel(channelEdges(vGrid)) / uSpacing;
    float specks = (1.0 - smoothstep(0.5, 1.5, past)) * (1.0 - landRaised()) * smoothstep(1.0, 1.3, bilinear(uSdf, vGrid) / uSpacing);
    if (specks >= 1.0) discard;
    alpha *= 1.0 - specks;
    foam *= 1.0 - specks;
  }
#endif
#ifdef LINE
  vec2 edges = channelEdges(vGrid);
  // As far as the ground is below the surface: up the sides of the channel, and over what the wider water beside it was
  // carved. From a little depth on, as level ground has the height of the water
  // It ends by the smooth distance to the channel: the carving runs out sample by sample, and its edge would show their steps
  float side = smoothstep(0.0, max(CHANNEL_END_SOFT * uSpacing, fwidth(vGrid.x) * uSpacing + fwidth(vGrid.y) * uSpacing), insideChannel(edges));
  // Beside wider fresh water, not beside the sea
  float beside = (1.0 - smoothstep(0.5, 1.0, bilinear(uSdf, vGrid) / uSpacing)) * (1.0 - smoothstep(1.0, 2.0, bilinear(uToFresh, vGrid) / uSpacing));
  float ground = finalHeightAt(vGrid);
  float unmeshed = ground;
  // In 3D also where the triangles of the mesh lie lower than the heights, in the corners of a steep bank
  if (uDisplace > 0.5 && max(side, beside) > 0.0) ground = min(ground, meshHeightAt(vGrid, false));
  float filled = max(side, beside) * smoothstep(0.05, FULL_DEPTH_M, vSurface - ground);
  float level = 1.0 - landRaised();
  if (level > 0.0) {
    // On land that is not raised the sides reach the surface only at their very end: up to there, and beside wider water
    // to the smoothed ground. Near the sea to the ground itself, or it would run over the beach
    float smoothed = shoreHeightAt(vGrid);
    float shore = max(smoothed, mix(unmeshed, smoothed, smoothstep(1.5, 3.0, bilinear(uToOcean, vGrid) / uSpacing)));
    float even = max(side * (1.0 - smoothstep(0.0, FULL_DEPTH_M, min(smoothed, ground) - vSurface)), beside * smoothstep(0.05, FULL_DEPTH_M, vSurface - shore));
    filled = mix(filled, even, level);
  }
  // All over the bottom of the channel, but not on land raised out of it (2D has no depth test to hide that)
  float cover = max(channelCoverOf(min(edges.x, edges.y), 0.0) * (1.0 - smoothstep(0.0, FULL_DEPTH_M, ground - vSurface)), filled);
  // The faint edge of a water line leaves its place to the strip along the other fresh water
  if (cover < 0.5 && filled < cover && bilinear(uSdf, vGrid) < 2.0 * uSpacing) discard;
  if (seaReaches(vGrid)) {
    // Where the sea comes up the channel: as much as it covers, so that no edge shows between the two
    float sea = smoothstep(0.0, FULL_DEPTH_M, uSeaLevel - shoreHeightAt(vGrid));
    if (vSurface < uSeaLevel && sea >= 1.0) discard;
    cover = max(cover, sea);
    foam *= 1.0 - sea;
  }
  if (cover <= 0.0) discard;
  alpha *= cover;
  // The foam of raised land lies where the water runs out to nothing, the other one only on the water
  foam *= mix(cover, 1.0, landRaised());
#endif
#ifdef SEA
  float cover = seaCover(vGrid);
  if (cover <= 0.0) discard;
  alpha *= cover;
#endif
  // Over the water, after its fade at the bank: the foam is strongest where the water ends
  if (foam > 0.0) {
    float covered = foam + alpha * (1.0 - foam);
    color = mix(color, REAL_FOAM * mix(0.6, 1.0, texture(uLight, (vGrid + 0.5) / uSide).r), foam / covered);
    alpha = covered;
  }
  // By the ground under it, which the water would hide
  color = tintUnfit(color, bottom, bottomChange);
  gl_FragColor = vec4(applyHaze(color, vDepthM, uDisplace), alpha);
}
`

/**
 * Sides of the water along the area edges (3D only), so that the water looks filled down to the bottom instead of a
 * sheet floating over the carved terrain. Each wall vertex sits on the area edge: the bottom one at the final height
 * (the terrain's edge), the top one at the water surface where the edge sample is water or the sea covers the ground,
 * or at the bottom on land (no wall)
 */
export const waterWallVertexShader = /* glsl */ `
${common}
${waterStage}
${waterSurface}
uniform float uExaggeration;
uniform float uUnitsPerMeter;
/** Width and height of the plane in scene units */
uniform vec2 uSize;
/** Relief: 1 in 3D, eased to 0 while switching to 2D (flat) */
uniform float uDisplace;

/** 1 where the edge has water; height above the bottom of the wall in scene units (for the rim) */
varying float vWater;
varying float vFromTop;
varying float vDepthM;

void main() {
  vec2 g = position.xy;
  int m = maskAtSample(ivec2(clamp(floor(g + 0.5), vec2(0.0), uSide - 1.0)));
  float bottom = finalHeightAt(g);
  bool fresh = (m & 3) == 2;
  // The sea stands over the ground below its level that is connected to it
  bool water = fresh || (m & 1) != 0 || (bottom < uSeaLevel && seaReaches(g));
  float top = water ? max(surfaceAt(g, fresh), bottom) : bottom;
  if (!water && channelCover(g, CHANNEL_RISE) > 0.0) {
    float surface = lineSurfaceAt(ivec2(g + 0.5));
    top = max(surface, bottom);
    // Also at the rim of the channel, where the two are level: the side of the water runs out there
    water = surface > bottom + (channelCover(g, 0.0) > 0.0 ? -0.01 : 0.05);
  }
  float bank;
  if (!water && bankWaterAt(ivec2(clamp(floor(g + 0.5), vec2(0.0), uSide - 1.0)), bank)) {
    top = max(bank, bottom);
    water = true;
  }
  float h = mix(bottom, top, position.z);
  vWater = water ? 1.0 : 0.0;
  vFromTop = (top - h) * uExaggeration * uUnitsPerMeter * uDisplace;
  float u = (g.x - uPadding) / (uInner.x - 1.0);
  float v = 1.0 - (g.y - uPadding) / (uInner.y - 1.0);
  vec3 p = vec3((vec2(u, v) - 0.5) * uSize, h * uExaggeration * uUnitsPerMeter * uDisplace);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  vDepthM = gl_Position.w / uUnitsPerMeter;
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
uniform float uDisplace;
${realisticHaze}
varying float vWater;
varying float vFromTop;
varying float vDepthM;

/** Layers of the set opacity seen through the side */
const float WALL_LAYERS = 1.5;
/** Width of the surface rim (screen pixels) and its color */
const float RIM_PX = 1.5;
const vec3 RIM = vec3(0.75, 0.85, 0.95);

void main() {
  if (vWater < 0.5) discard;
  float alpha = 1.0 - pow(1.0 - uOpacity, WALL_LAYERS);
  float rim = 1.0 - smoothstep(0.0, RIM_PX, vFromTop / max(fwidth(vFromTop), 1e-9));
  gl_FragColor = vec4(applyHaze(mix(uWaterColor, RIM, rim * 0.7), vDepthM, uDisplace), max(alpha, rim * 0.8));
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
/** Width and height of the plane in scene units */
uniform vec2 uSize;
/** Relief: 1 in 3D, eased to 0 while switching to 2D (flat) */
uniform float uDisplace;
uniform float uMinHeight;
uniform float uMaxHeight;

attribute float aFace;
/** Face of the edge: 0 north, 1 east, 2 south, 3 west */
varying float vFace;
varying float vDepthM;

void main() {
  vec2 g = position.xy;
  float top = finalHeightAt(g);
  float base = uMinHeight - max(0.08 * (uMaxHeight - uMinHeight), 20.0);
  float h = mix(base, top, position.z);
  vFace = aFace;
  float u = (g.x - uPadding) / (uInner.x - 1.0);
  float v = 1.0 - (g.y - uPadding) / (uInner.y - 1.0);
  vec3 p = vec3((vec2(u, v) - 0.5) * uSize, h * uExaggeration * uUnitsPerMeter * uDisplace);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  vDepthM = gl_Position.w / uUnitsPerMeter;
}
`

export const strataFragmentShader = /* glsl */ `
precision highp float;
uniform float uDisplace;
${realisticHaze}
varying float vFace;
varying float vDepthM;

/** Ground color of the cross-section */
const vec3 GROUND = vec3(0.54, 0.44, 0.31);

void main() {
  // Light from the north-west like the terrain: the north and west faces are lit, the east and south ones in shade
  gl_FragColor = vec4(applyHaze(GROUND * (vFace < 0.5 || vFace > 2.5 ? 0.9 : 0.65), vDepthM, uDisplace), 1.0);
}
`
