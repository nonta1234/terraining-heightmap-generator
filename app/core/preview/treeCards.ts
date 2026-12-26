/**
 * Trees close to the camera as cards: pictures of trees made with EZ-Tree (MIT, assets/trees/LICENSE-ez-tree.txt),
 * taken from TREE_CARD_FRAMES x TREE_CARD_FRAMES directions over the half sphere, color and normals. One card for each
 * tree where the canopy is open (the cells of NearTrees), one for a group of trees on each clump cell where it is closed
 * (CanopyClumps). They stand in for the models and clumps once the pictures are loaded
 */
import { AlwaysStencilFunc, DoubleSide, Float32BufferAttribute, Group, InstancedBufferGeometry, Mesh, NoColorSpace, ReplaceStencilOp, ShaderMaterial, TextureLoader, Vector4, type InstancedBufferAttribute, type Texture } from 'three'
import groupsColorUrl from '~/assets/trees/groups-albedo.webp'
import groupsNormalUrl from '~/assets/trees/groups-normal.webp'
import groupsTopColorUrl from '~/assets/trees/groups-top-albedo.webp'
import groupsTopNormalUrl from '~/assets/trees/groups-top-normal.webp'
import singleColorUrl from '~/assets/trees/single-albedo.webp'
import singleNormalUrl from '~/assets/trees/single-normal.webp'
import { coverThresholdsOfImage } from './coverThresholds'
import { CARD_STENCIL, type SceneMaterials } from './materials'
import { treeCardFragmentShader, treeCardVertexShader, treeGroupVertexShader } from './shaders'

/**
 * The pictures of the trees one by one (Pine Large, Pine Medium, Oak Medium, Ash Medium): half the size of the card
 * and height of its center, in the crown radius
 */
const SINGLE_BAKE = [[1.734, 1.651], [1.785, 1.7], [1.28, 1.219], [1.251, 1.192]] as const
/**
 * The pictures of the groups (2 of conifers, mixed, broadleaf trees, about 24 m across): half the size of the card,
 * height of its center and its center away from the foot (m)
 */
const GROUP_BAKE = [[13.603, 5.932, -0.052, 0.271], [14.409, 5.718, 0.823, -0.461], [13.939, 6.634, -0.674, -0.233], [14.081, 6.243, -0.04, -2.043]] as const

const loadPicture = async (url: string, premultiplied: boolean) => {
  const texture = await new TextureLoader().loadAsync(url)
  texture.flipY = false
  texture.colorSpace = NoColorSpace
  texture.anisotropy = 4
  // The color: the smaller sizes mix only the colors of what is there, the shader divides by the alpha
  texture.premultiplyAlpha = premultiplied
  texture.needsUpdate = true
  return texture
}

const quad = () => {
  const geometry = new InstancedBufferGeometry()
  // z: which plane of the card fixed on the ground, the two upright ones and the level one (placeCard)
  const quad = (z: number) => [-1, -1, z, 1, -1, z, 1, 1, z, -1, 1, z]
  geometry.setAttribute('position', new Float32BufferAttribute([...quad(0), ...quad(1), ...quad(2)], 3))
  geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11])
  return geometry
}

export class TreeCards {
  readonly group = new Group()
  /** true once the pictures are loaded */
  ready = false
  private single?: Mesh<InstancedBufferGeometry, ShaderMaterial>
  private groups: Mesh<InstancedBufferGeometry, ShaderMaterial>[] = []
  private textures: Texture[] = []
  /**
   * The pictures of the groups once loaded: the dense ones from above are baked from them (bake.mjs of
   * .claude/design/experiments/20261221-forest-canopy/dense-top)
   */
  groupPictures?: { color: Texture, normal: Texture }
  private disposed = false

  /**
   * cells: the tree cells of NearTrees (all of them); clumpCells: the cells of each clump shape. onReady: called when
   * the pictures are loaded, to draw again
   */
  constructor(private terrain: SceneMaterials['terrain3d'], cells: InstancedBufferAttribute, clumpCells: InstancedBufferAttribute[], onReady: () => void) {
    void this.load(cells, clumpCells).then(onReady).catch(() => {
      // Without the pictures the models stay
    })
  }

  private async load(cells: InstancedBufferAttribute, clumpCells: InstancedBufferAttribute[]) {
    const [singleColor, singleNormal, groupsColor, groupsNormal, topColor, topNormal] = await Promise.all([
      loadPicture(singleColorUrl, true),
      loadPicture(singleNormalUrl, false),
      loadPicture(groupsColorUrl, true),
      loadPicture(groupsNormalUrl, false),
      loadPicture(groupsTopColorUrl, true),
      loadPicture(groupsTopNormalUrl, false),
    ])
    this.textures = [singleColor, singleNormal, groupsColor, groupsNormal, topColor, topNormal]
    this.groupPictures = { color: groupsColor, normal: groupsNormal }
    if (this.disposed) {
      for (const texture of this.textures) texture.dispose()
      return
    }
    // top: the pictures of the level plane, else those of the frame from above
    const material = (vertexShader: string, color: Texture, normal: Texture, bake: readonly (readonly number[])[], top?: { color: Texture, normal: Texture }) => {
      const cover = coverThresholdsOfImage(color.image as HTMLImageElement)
      const topCover = top ? coverThresholdsOfImage(top.color.image as HTMLImageElement) : cover
      return new ShaderMaterial({
        vertexShader,
        fragmentShader: treeCardFragmentShader,
        // The uniform objects of the terrain: the cards follow its heights, density and light
        uniforms: { ...this.terrain.uniforms, uCardColor: { value: color }, uCardNormal: { value: normal }, uCardBake: { value: bake.map(([x = 0, y = 0, z = 0, w = 0]) => new Vector4(x, y, z, w)) }, uTopColor: { value: top?.color ?? color }, uTopNormal: { value: top?.normal ?? normal }, uDenseTop: { value: top ? 1 : 0 }, uCoverAt: { value: cover }, uTopCoverAt: { value: topCover } },
        defines: 'STAGED_HEIGHTS' in this.terrain.defines ? { STAGED_HEIGHTS: '' } : {},
        side: DoubleSide,
        // Smooth edges of the leaves without sorting the cards
        alphaToCoverage: true,
        // Where they are drawn, for the depth of the terrain drawn again (materials.ts terrainDepthClear)
        stencilWrite: true,
        stencilRef: CARD_STENCIL,
        stencilFunc: AlwaysStencilFunc,
        stencilWriteMask: CARD_STENCIL,
        stencilZPass: ReplaceStencilOp,
      })
    }
    const mesh = (geometry: InstancedBufferGeometry, m: ShaderMaterial) => {
      const it = new Mesh(geometry, m)
      it.frustumCulled = false // done by block
      // Before the terrain, so that it is not shaded where they hide it (terrainMesh.ts draws its colors at -0.75)
      it.renderOrder = -0.9
      it.visible = false
      this.group.add(it)
      return it
    }
    const singleGeometry = quad()
    singleGeometry.setAttribute('aCell', cells)
    this.single = mesh(singleGeometry, material(treeCardVertexShader, singleColor, singleNormal, SINGLE_BAKE.map(([x, y]) => [x, y])))
    // The level planes of the groups dense as a closed canopy (user, 2026-12-26): the pictures from above of the groups
    // leave most of their card bare
    const groupMaterial = material(treeGroupVertexShader, groupsColor, groupsNormal, GROUP_BAKE, { color: topColor, normal: topNormal })
    this.groups = clumpCells.map((clumps) => {
      const geometry = quad()
      geometry.setAttribute('aClump', clumps)
      return mesh(geometry, groupMaterial)
    })
    this.ready = true
  }

  /** How many tree cells and cells of each clump shape are listed (as in their attributes) */
  update(cells: number, clumpCells: number[]) {
    if (!this.single) return
    this.single.visible = cells > 0
    this.single.geometry.instanceCount = cells
    for (const [k, mesh] of this.groups.entries()) {
      const count = clumpCells[k] ?? 0
      mesh.visible = count > 0
      mesh.geometry.instanceCount = count
    }
  }

  dispose() {
    this.disposed = true
    const materials = new Set<ShaderMaterial>()
    for (const mesh of [this.single, ...this.groups]) {
      if (!mesh) continue
      mesh.geometry.dispose()
      materials.add(mesh.material)
    }
    for (const material of materials) material.dispose()
    for (const texture of this.textures) texture.dispose()
  }
}
