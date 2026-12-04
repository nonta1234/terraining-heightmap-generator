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

export const terrainVertexShader = /* glsl */ `
${common}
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
  p.z += heightAt(uvToSample(uv)) * uExaggeration * uUnitsPerMeter * uDisplace;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`

export const terrainFragmentShader = /* glsl */ `
${common}
uniform sampler2D uRamp;
uniform float uMinHeight;
uniform float uMaxHeight;
/** Sample spacing (m) */
uniform float uSpacing;
uniform float uExaggeration;
/** Water type mask (R8: bit0 ocean, bit1 fresh water, bit2 unknown) and signed distance (R32F, m) */
uniform sampler2D uWaterMask;
uniform sampler2D uSdf;
uniform bool uShowWater;
uniform bool uShowDistance;
/** Interval of the distance lines (m) */
uniform float uDistanceStep;

varying vec2 vUv;

int maskAt(vec2 g) {
  ivec2 i = ivec2(clamp(floor(g + 0.5), vec2(0.0), vec2(uSide - 1.0)));
  return int(texelFetch(uWaterMask, i, 0).r * 255.0 + 0.5);
}

/** Anti-aliased line where v crosses a multiple of step */
float lineAt(float v, float step, float widthPx) {
  float w = fwidth(v) * widthPx;
  float d = abs(v - step * floor(v / step + 0.5));
  return 1.0 - smoothstep(0.0, max(w, 1e-6), d);
}

void main() {
  vec2 g = uvToSample(vUv);
  float h = heightAt(g);

  // Hillshade from central differences at the proxy resolution. x = grid i (right), y = grid j (down)
  float dzdx = (heightAt(g + vec2(1.0, 0.0)) - heightAt(g - vec2(1.0, 0.0))) / (2.0 * uSpacing) * uExaggeration;
  float dzdy = (heightAt(g + vec2(0.0, 1.0)) - heightAt(g - vec2(0.0, 1.0))) / (2.0 * uSpacing) * uExaggeration;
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
  gl_FragColor = vec4(rgb, 1.0);
}
`

/**
 * Water surface: the water polygons drawn as a semi-transparent mesh (user decision 2026-12-04).
 * Vertex positions are grid coordinates; the surface height is the proxy height before the water stages
 * (ADR 0005 §21: water heights are DEM − drop, so the undug DEM is the water surface).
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
  vec3 p = vec3((u - 0.5) * uSize, (v - 0.5) * uSize, heightAt(g) * uExaggeration * uUnitsPerMeter * uDisplace);
  vType = aType;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`

export const waterFragmentShader = /* glsl */ `
precision highp float;
uniform float uOpacity;
varying float vType;

void main() {
  // Temporary colors (final water colors and opacity: ADR 0008, user decision)
  vec3 color = vType < 1.5 ? vec3(0.16, 0.38, 0.75) : vec3(0.15, 0.65, 0.75);
  gl_FragColor = vec4(color, uOpacity);
}
`
