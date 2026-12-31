/**
 * Uniforms and materials of the preview scene (shaders.ts): the terrain (2D and 3D), the water surface, the water
 * sides along the area edges and the ground cross-section (strata). The water materials share the terrain material's
 * uniform objects for the grid, the heights and the water stages, so a change to the terrain reaches them at once
 */
import { AlwaysDepth, AlwaysStencilFunc, DoubleSide, NotEqualStencilFunc, ReplaceStencilOp, ShaderMaterial, Vector2, Vector3, Vector4, type DataTexture, type Texture } from 'three'
import { WATER_DEFAULT } from './colors'
import { CANOPY_2D, FOREST_TUNING, MODEL_REACH_MIN_SHARE } from './forestTuning'
import { hexToUnit } from './textures'
import { GROUND_MATERIALS } from '~/types/preview'
import { strataFragmentShader, strataVertexShader, terrainFragmentShader, terrainVertexShader, waterFragmentShader, waterVertexShader, waterWallFragmentShader, waterWallVertexShader } from './shaders'

/** The scene is in km */
/** Stencil bits: the water polygons, each pixel taken once; the cards of the trees where they are drawn */
export const WATER_STENCIL = 1
export const CARD_STENCIL = 2

export const UNITS_PER_METER = 1 / 1000

/** Textures the uniforms start with */
interface UniformTextures {
  ramp: DataTexture
  ground: Texture
  emptyMask: DataTexture
  emptySdf: DataTexture
  profile: DataTexture
  /** Full sun and sky until the light of the realistic colors is drawn */
  light: Texture
  /** No land cover until it is fetched */
  landCover: Texture
}

/** Directions in which the realistic colors look for the land around at the sea (uCoastTaps) */
const COAST_TAPS = 12

/** Beyond any height (m): the end of uFitRange on a side where every height fits */
export const FITS_ALL_M = 1e6

/** Uniforms of the terrain shaders (shaders.ts) */
const terrainUniforms = (t: UniformTextures) => ({
  uHeight: { value: null as Texture | null },
  uStaged: { value: null as Texture | null },
  uRamp: { value: t.ramp },
  uSide: { value: new Vector2(1, 1) },
  uSeaLevel: { value: 0 },
  uPadding: { value: 0 },
  uInner: { value: new Vector2(1, 1) },
  uMeshCell: { value: new Vector2(1, 1) },
  uSpacing: { value: 1 },
  uMinHeight: { value: 0 },
  uMaxHeight: { value: 1 },
  uLandRamp: { value: false },
  uLandMin: { value: 0 },
  uRealistic: { value: false },
  uGround: { value: t.ground },
  uGroundMean: { value: GROUND_MATERIALS.map(() => new Vector4()) },
  /** Layer of uGround with the crowns of the canopy (canopyCrowns.ts); -1 until it is loaded */
  uCanopyLayer: { value: -1 },
  // Tuned by eye (forestTuning.ts)
  uModelReachMin: { value: MODEL_REACH_MIN_SHARE },
  uCardImpostorPx: { value: FOREST_TUNING.impostorPx },
  uCardMinPx: { value: FOREST_TUNING.minPx },
  /** Pixels of one m at 1 m away at the full pixel ratio (cardThinning.ts), set before each frame */
  uCardPxPerM: { value: 1000 },
  uCardKnee: { value: FOREST_TUNING.knee },
  uCardKneeSlope: { value: FOREST_TUNING.soft },
  uCardSaturation: { value: FOREST_TUNING.sat },
  uTreeShadow: { value: FOREST_TUNING.shadow },
  uTreeShadowInside: { value: FOREST_TUNING.shadowInside },
  /** The shadows of the trees on the ground, while the cards are drawn (TerrainView) */
  uTreeShadows: { value: false },
  /** The canopy drawn on the ground (drawTrees): in 2D, which has no cards; 3D has the cards alone (createMaterials) */
  uGroundCanopy: { value: true },
  uCanopyFarLight: { value: CANOPY_2D.light },
  uCanopyCrownGrain: { value: CANOPY_2D.crowns },
  uCanopyTips: { value: CANOPY_2D.tips },
  uTreeDensity: { value: t.emptyMask as Texture },
  uTreeEye: { value: new Vector4() },
  uTreeLine: { value: 2000 },
  uSeaWarmth: { value: 0 },
  uLight: { value: t.light },
  uLightSize: { value: new Vector2(1, 1) },
  uLandCover: { value: t.landCover },
  uAridity: { value: 0 },
  uHazeStart: { value: 0 },
  uSky: { value: true },
  uHasWater: { value: false },
  uHasOcean: { value: false },
  uCoastTaps: { value: COAST_TAPS },
  uExaggeration: { value: 1 },
  uUnitsPerMeter: { value: UNITS_PER_METER },
  uDisplace: { value: 0 },
  uPixelShare: { value: 1 },
  uWaterMask: { value: t.emptyMask },
  uSdf: { value: t.emptySdf },
  uToOcean: { value: t.emptySdf },
  uToFresh: { value: t.emptySdf },
  uWaterStage: { value: false },
  uBathymetry: { value: t.emptySdf },
  uUseBathymetry: { value: false },
  uCorrection: { value: t.emptySdf },
  uUseCorrection: { value: false },
  uEstuary: { value: t.emptySdf },
  uLevelDrop: { value: null as Texture | null },
  uThinDist: { value: t.emptySdf },
  uThinHalf: { value: t.emptySdf },
  uThinWater: { value: false },
  uLineDist: { value: t.emptySdf },
  uWaterLines: { value: false },
  uLineWidth: { value: 10 },
  uDepthOcean: { value: 0 },
  uDepthFresh: { value: 0 },
  uWidthOcean: { value: 0 },
  uWidthFresh: { value: 0 },
  uLandWidthOcean: { value: 0 },
  uLandWidthFresh: { value: 0 },
  uLandOffset: { value: 0 },
  uProfile: { value: t.profile },
  uShowWater: { value: false },
  uShowDistance: { value: false },
  uDistanceStep: { value: 100 },
  uShowCorrection: { value: false },
  uContourStep: { value: 0 },
  uFitRange: { value: new Vector2(-FITS_ALL_M, FITS_ALL_M) },
})

export type TerrainUniforms = ReturnType<typeof terrainUniforms>

/**
 * Terrain uniforms the water surface also reads: the grid, the heights and the water stages, so that it finds the
 * bottom under the surface exactly where the terrain is drawn
 */
const SHARED_WITH_WATER = [
  'uHeight',
  'uStaged',
  'uSide',
  'uSeaLevel',
  'uPadding',
  'uInner',
  'uMeshCell',
  'uSpacing',
  'uExaggeration',
  'uWaterMask',
  'uSdf',
  'uToOcean',
  'uToFresh',
  'uWaterStage',
  'uHasOcean',
  'uBathymetry',
  'uUseBathymetry',
  'uCorrection',
  'uUseCorrection',
  'uEstuary',
  'uLevelDrop',
  'uThinDist',
  'uThinHalf',
  'uThinWater',
  'uLineDist',
  'uWaterLines',
  'uLineWidth',
  'uDepthOcean',
  'uDepthFresh',
  'uWidthOcean',
  'uWidthFresh',
  'uLandWidthOcean',
  'uLandWidthFresh',
  'uLandOffset',
  'uProfile',
  'uRealistic',
  'uHazeStart',
  'uSky',
  'uLight',
  'uFitRange',
  'uSeaWarmth',
] as const satisfies readonly (keyof TerrainUniforms)[]

/** Steps from the water to its bank for the foam (bankDistance in shaders.ts) */
const FOAM_STEPS = 3

/**
 * Uniforms of the water surface shaders (shaders.ts). The shared ones are the terrain material's own objects, so
 * every change to the terrain reaches the water without being set twice
 */
const waterUniforms = (terrain: TerrainUniforms, displace: number) => ({
  ...(Object.fromEntries(SHARED_WITH_WATER.map(k => [k, terrain[k]])) as Pick<TerrainUniforms, typeof SHARED_WITH_WATER[number]>),
  uUnitsPerMeter: { value: UNITS_PER_METER },
  uDisplace: { value: displace },
  uSize: { value: new Vector2(1, 1) },
  uOpacity: { value: WATER_DEFAULT.opacity as number },
  uWaterColor: { value: new Vector3(...hexToUnit(WATER_DEFAULT.color)) },
  uWaterAuto: { value: true },
  uCorrectionShade: { value: false },
  uFoamSteps: { value: FOAM_STEPS },
})

/** Materials with their uniforms typed by name (ShaderMaterial types them as a string index) */
type TerrainMaterial = ShaderMaterial & { uniforms: TerrainUniforms }
type WaterMaterial = ShaderMaterial & { uniforms: ReturnType<typeof waterUniforms> }

export interface SceneMaterials {
  terrain2d: TerrainMaterial
  terrain3d: TerrainMaterial
  /**
   * 3D only: the depth of the terrain, drawn again over a cleared depth once its colors are there, while a water surface
   * is shown. It keeps small water from being hidden by the coarse mesh (waterDepth in shaders.ts). Writing the depth
   * turns off the early depth test of the GPU: in the pass of the colors, that made Safari 5 to 20 times slower
   */
  terrainDepth: TerrainMaterial
  /** Sets the depth back to the far end, but not where the cards are (terrainDepth) */
  terrainDepthClear: ShaderMaterial
  water2d: WaterMaterial
  water3d: WaterMaterial
  /** The sea beyond its polygons */
  sea2d: WaterMaterial
  sea3d: WaterMaterial
  /** The strip that carries the fresh water surface on into the banks */
  shore2d: WaterMaterial
  shore3d: WaterMaterial
  /** The water in the channels of the water lines and the thin water */
  line2d: WaterMaterial
  line3d: WaterMaterial
  /** 3D only: the sides of the water along the area edges */
  wall: WaterMaterial
  /** 3D only: the cross-section of the ground along the area edges */
  strata: ShaderMaterial
}

/**
 * stagedHeights: the heights after the water stages come from a texture (uStaged) instead of being worked out at every
 * read, which the terrain does many times per pixel. Needs float render targets
 */
export const createMaterials = (textures: UniformTextures, stagedHeights: boolean): SceneMaterials => {
  const terrainParams = { vertexShader: terrainVertexShader, fragmentShader: terrainFragmentShader }
  const terrain2d = new ShaderMaterial({ ...terrainParams, uniforms: terrainUniforms(textures) }) as TerrainMaterial
  // In 3D the cards alone over the ground as it is, without a canopy or floor of the forest on it (user, 2026-12-26)
  const terrain3d = new ShaderMaterial({
    ...terrainParams,
    uniforms: { ...terrainUniforms(textures), uDisplace: { value: 1 }, uGroundCanopy: { value: false } },
    // Drawn after the cards of the trees: where it hides them, their stencil bit is taken back (terrainDepthClear)
    stencilWrite: true,
    stencilRef: 0,
    stencilFunc: AlwaysStencilFunc,
    stencilWriteMask: CARD_STENCIL,
    stencilZPass: ReplaceStencilOp,
  }) as TerrainMaterial

  const waterParams = {
    vertexShader: waterVertexShader,
    fragmentShader: waterFragmentShader,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    // Draw over the terrain at the same height
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  }
  const water2d = new ShaderMaterial({ ...waterParams, uniforms: waterUniforms(terrain2d.uniforms, 0) }) as WaterMaterial
  const water3d = new ShaderMaterial({ ...waterParams, uniforms: waterUniforms(terrain3d.uniforms, 1) }) as WaterMaterial
  // Each pixel takes the water once: the sea and the strip overlap the polygons, and a surface on a slope can lie behind another
  const once = { stencilWrite: true, stencilRef: WATER_STENCIL, stencilFunc: NotEqualStencilFunc, stencilFuncMask: WATER_STENCIL, stencilWriteMask: WATER_STENCIL, stencilZPass: ReplaceStencilOp }
  for (const material of [water2d, water3d]) Object.assign(material, once)
  const sea2d = new ShaderMaterial({ ...waterParams, ...once, uniforms: waterUniforms(terrain2d.uniforms, 0) }) as WaterMaterial
  const sea3d = new ShaderMaterial({ ...waterParams, ...once, uniforms: waterUniforms(terrain3d.uniforms, 1) }) as WaterMaterial
  const shore2d = new ShaderMaterial({ ...waterParams, ...once, uniforms: waterUniforms(terrain2d.uniforms, 0) }) as WaterMaterial
  const shore3d = new ShaderMaterial({ ...waterParams, ...once, uniforms: waterUniforms(terrain3d.uniforms, 1) }) as WaterMaterial
  const line2d = new ShaderMaterial({ ...waterParams, ...once, uniforms: waterUniforms(terrain2d.uniforms, 0) }) as WaterMaterial
  const line3d = new ShaderMaterial({ ...waterParams, ...once, uniforms: waterUniforms(terrain3d.uniforms, 1) }) as WaterMaterial
  const wall = new ShaderMaterial({
    vertexShader: waterWallVertexShader,
    fragmentShader: waterWallFragmentShader,
    uniforms: waterUniforms(terrain3d.uniforms, 1),
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  }) as WaterMaterial
  const t3 = terrain3d.uniforms
  const strata = new ShaderMaterial({
    vertexShader: strataVertexShader,
    fragmentShader: strataFragmentShader,
    // The color range sets the base and the layer thickness; shared, so it follows the carving
    uniforms: { ...waterUniforms(t3, 1), uMinHeight: t3.uMinHeight, uMaxHeight: t3.uMaxHeight },
    side: DoubleSide,
  })
  if (stagedHeights) {
    for (const material of [terrain2d, terrain3d, water2d, water3d, sea2d, sea3d, shore2d, shore3d, line2d, line3d, wall, strata]) material.defines = { STAGED_HEIGHTS: '' }
  }
  terrain3d.defines = { ...terrain3d.defines, CHUNKED: '' }
  // The cards of the trees are drawn before the terrain (treeCards.ts), so that it is not shaded under them: the depth
  // of the terrain drawn again for the water leaves their pixels as they are. First set back to the far end where they
  // are not (instead of clearing all of it), then drawn there
  const keepCards = { stencilWrite: true, stencilRef: CARD_STENCIL, stencilFunc: NotEqualStencilFunc, stencilFuncMask: CARD_STENCIL, stencilWriteMask: 0 }
  const terrainDepth = new ShaderMaterial({
    ...terrainParams,
    uniforms: terrain3d.uniforms,
    defines: { ...terrain3d.defines, WATER_OVER_MESH: '' },
    colorWrite: false,
    visible: false,
    ...keepCards,
  }) as TerrainMaterial
  const terrainDepthClear = new ShaderMaterial({
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 1.0, 1.0); }',
    fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
    colorWrite: false,
    depthFunc: AlwaysDepth,
    visible: false,
    ...keepCards,
  })
  // All at one height in 2D: over the ground by the order alone, as rounding would let it show through in places
  for (const material of [water2d, sea2d, shore2d, line2d]) material.depthTest = false
  for (const material of [shore2d, shore3d]) material.defines = { ...material.defines, SHORE: '' }
  for (const material of [line2d, line3d]) material.defines = { ...material.defines, LINE: '' }
  for (const material of [sea2d, sea3d]) material.defines = { ...material.defines, SEA: '' }
  return { terrain2d, terrain3d, terrainDepth, terrainDepthClear, water2d, water3d, sea2d, sea3d, shore2d, shore3d, line2d, line3d, wall, strata }
}

export const disposeMaterials = (m: SceneMaterials) => {
  for (const material of [m.terrain2d, m.terrain3d, m.terrainDepth, m.terrainDepthClear, m.water2d, m.water3d, m.sea2d, m.sea3d, m.shore2d, m.shore3d, m.line2d, m.line3d, m.wall, m.strata]) material.dispose()
}
