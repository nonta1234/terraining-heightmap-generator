/**
 * Border of the playable area on the preview (CS1 / CS2), 2D and 3D: a dashed line as on the Map tab, of a constant width
 * on the screen. It lies on the terrain and on the water surface, and hills in front hide it. Display only
 */
import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, ShaderMaterial, Vector2, Vector3, type Scene } from 'three'
import { normalizedToSample } from '~/core/water/depthCorrection'
import { hexToUnit } from './textures'
import { playAreaFragmentShader, playAreaVertexShader } from './shaders'
import type { TerrainUniforms } from './materials'
import type { RasterSize, SampleGrid } from '~/types/grid'

/** Line width (CSS px) */
const WIDTH_PX = 3
/** A dash with its gap (CSS px), about: the dashes stay where they are on the ground and double or halve with the zoom */
const PERIOD_PX = 5 * WIDTH_PX
/** Share of the dash in it: 3 to 2, as on the map (composables/map/layers.ts) */
const DASH_SHARE = 3 / 5

/** The 4 sides as strips with a vertex pair per sample (x, y = grid coordinates, z = side of the line) */
const createSides = (grid: SampleGrid, part: number) => {
  const [x0, x1] = [(1 - part) / 2, (1 + part) / 2].map(u => normalizedToSample(grid, u, 'x')) as [number, number]
  const [y0, y1] = [(1 - part) / 2, (1 + part) / 2].map(v => normalizedToSample(grid, v, 'y')) as [number, number]
  const sides: [number, number, number, number][] = [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]]
  const positions: number[] = []
  const along: number[] = []
  const indices: number[] = []
  for (const [ax, ay, bx, by] of sides) {
    const base = positions.length / 3
    const count = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)))
    for (let k = 0; k <= count; k++) {
      const t = k / count
      for (const side of [-1, 1]) {
        positions.push(ax + (bx - ax) * t, ay + (by - ay) * t, side)
        along.push(bx - ax, by - ay, t)
      }
      if (k < count) {
        const i = base + k * 2
        indices.push(i, i + 1, i + 2, i + 2, i + 1, i + 3)
      }
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setAttribute('aAlong', new BufferAttribute(new Float32Array(along), 3))
  geometry.setIndex(indices)
  return geometry
}

export class PlayAreaLine {
  readonly mesh2d: Mesh
  readonly mesh3d: Mesh
  private own = {
    uSize: { value: new Vector2(1, 1) },
    uViewport: { value: new Vector2(1, 1) },
    uLineColor: { value: new Vector3() },
    uLinePx: { value: WIDTH_PX },
    uPeriodPx: { value: PERIOD_PX },
    uDashShare: { value: DASH_SHARE },
  }

  private materials: ShaderMaterial[]
  private geometry = new BufferGeometry()
  private grid?: SampleGrid
  /** Share of the area's side; undefined: no line */
  private part?: number

  /** The uniforms are the terrain's own objects, so that the line follows its heights, water and exaggeration */
  constructor(terrain2d: ShaderMaterial & { uniforms: TerrainUniforms }, terrain3d: ShaderMaterial & { uniforms: TerrainUniforms }, stagedHeights: boolean) {
    const material = (uniforms: TerrainUniforms, depthTest: boolean) => new ShaderMaterial({
      vertexShader: playAreaVertexShader,
      fragmentShader: playAreaFragmentShader,
      uniforms: { ...uniforms, ...this.own },
      defines: stagedHeights ? { STAGED_HEIGHTS: '' } : {},
      transparent: true,
      depthTest,
      depthWrite: false,
      side: DoubleSide,
    })
    const [m2, m3] = [material(terrain2d.uniforms, false), material(terrain3d.uniforms, true)]
    this.materials = [m2, m3]
    this.mesh2d = new Mesh(this.geometry, m2)
    this.mesh3d = new Mesh(this.geometry, m3)
    this.mesh3d.rotation.x = -Math.PI / 2 // like the terrain: plane z -> world y
    for (const mesh of [this.mesh2d, this.mesh3d]) {
      mesh.frustumCulled = false
      mesh.renderOrder = 4 // over the water
      mesh.visible = false
    }
  }

  /** Put the meshes into the scenes (the viewer clears them on every new DEM) */
  addTo(scene2d: Scene, scene3d: Scene) {
    scene2d.add(this.mesh2d)
    scene3d.add(this.mesh3d)
  }

  setViewport(w: number, h: number) {
    this.own.uViewport.value.set(w, h)
  }

  /** plane: the area in scene units */
  setGrid(grid: SampleGrid, plane: RasterSize) {
    this.grid = grid
    this.own.uSize.value.set(plane.width, plane.height)
    this.build()
  }

  /** part: share of the area's side, centered; undefined hides the line */
  set(part: number | undefined, color: string) {
    this.own.uLineColor.value.set(...hexToUnit(color))
    if (part === this.part) return
    this.part = part
    this.build()
  }

  private build() {
    const shown = !!this.grid && this.part !== undefined
    if (this.grid && this.part !== undefined) {
      this.geometry.dispose()
      this.geometry = createSides(this.grid, this.part)
    }
    for (const mesh of [this.mesh2d, this.mesh3d]) {
      mesh.geometry = this.geometry
      mesh.visible = shown
    }
  }

  dispose() {
    this.geometry.dispose()
    for (const m of this.materials) m.dispose()
  }
}
