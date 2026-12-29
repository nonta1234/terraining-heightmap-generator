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

/** Where each part ends in the whole (0–1), by its usual time; the strip takes the rest */
const PARTS = { mesh: 0.75, level: 0.8 }

/** onShare: called with the share done (0–1), at every triangle of the mesh. heights: the preview DEM on the same grid, undefined without one (the polygons stay as they are, the surface on the DEM) */
export const prepareWaterSurface = (
  size: RasterSize,
  water: { mask: Uint8Array, sdf: Float32Array, mesh: WaterMesh },
  heights: Float32Array | undefined,
  spacing: number,
  onShare?: (share: number) => void,
): WaterSurfaceData => {
  const dem = heights?.length === water.sdf.length ? heights : undefined
  const mesh = dem ? refineWaterMesh(water.mesh, size, dem, onShare && (s => onShare(s * PARTS.mesh))) : water.mesh
  onShare?.(PARTS.mesh)
  const levelDrop = dem && waterLevelDrop(size, water.mask, water.sdf, dem, spacing)
  onShare?.(PARTS.level)
  // Over a cell of the 3D mesh, which slopes down to the water from as far away
  const shore = shoreStrip(water.mask, size, Math.ceil((Math.max(size.width, size.height) - 1) / MAX_SEGMENTS))
  return { mesh, levelDrop, shore }
}

/** The buffers of surface data, to transfer it */
export const waterSurfaceBuffers = (s: WaterSurfaceData): ArrayBuffer[] => [
  s.mesh.positions.buffer,
  s.mesh.types.buffer,
  s.mesh.indices.buffer,
  s.levelDrop?.buffer,
  ...(s.shore ? [s.shore.positions.buffer, s.shore.banks.buffer, s.shore.types.buffer, s.shore.indices.buffer] : []),
].filter(b => b !== undefined) as ArrayBuffer[]
