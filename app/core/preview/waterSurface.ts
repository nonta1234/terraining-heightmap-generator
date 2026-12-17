/**
 * What the preview's water surface needs of the water and the preview DEM together: the polygons cut where the terrain is
 * not level (waterMesh.ts), the level of the fresh water at the banks (waterLevel.ts) and the strip along them
 * (shoreStrip.ts). Seconds of work on a large grid: the fetch worker does it next to the water fields, with its copy of
 * the preview DEM, so that the viewer does not stop
 */
import { MAX_SEGMENTS } from './meshLimits'
import { shoreStrip } from './shoreStrip'
import { waterLevelDrop } from './waterLevel'
import { refineWaterMesh } from './waterMesh'
import type { RasterSize } from '~/types/grid'
import type { WaterMesh, WaterSurfaceData } from '~/types/water'

/** heights: the preview DEM on the same grid, undefined without one (the polygons stay as they are, the surface on the DEM) */
export const prepareWaterSurface = (
  size: RasterSize,
  water: { mask: Uint8Array, sdf: Float32Array, mesh: WaterMesh },
  heights: Float32Array | undefined,
  spacing: number,
): WaterSurfaceData => {
  const dem = heights?.length === water.sdf.length ? heights : undefined
  return {
    mesh: dem ? refineWaterMesh(water.mesh, size, dem) : water.mesh,
    levelDrop: dem && waterLevelDrop(size, water.mask, water.sdf, dem, spacing),
    // Over a cell of the 3D mesh, which slopes down to the water from as far away
    shore: shoreStrip(water.mask, size, Math.ceil((Math.max(size.width, size.height) - 1) / MAX_SEGMENTS)),
  }
}

/** The buffers of surface data, to transfer it */
export const waterSurfaceBuffers = (s: WaterSurfaceData): ArrayBuffer[] => [
  s.mesh.positions.buffer,
  s.mesh.types.buffer,
  s.mesh.indices.buffer,
  s.levelDrop?.buffer,
  ...(s.shore ? [s.shore.positions.buffer, s.shore.banks.buffer, s.shore.types.buffer, s.shore.indices.buffer] : []),
].filter(b => b !== undefined) as ArrayBuffer[]
