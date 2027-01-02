/**
 * Tiles a DL will ask each source for (ADR 0023): the same grids, zooms and tile plans as runDownload, on the whole
 * output grids (the chunks' plans overlap in their padding only, and the overlap comes from the cache). An upper
 * bound: settleZoom may lower the terrain zoom, and the tiles the Preview left in the cache are not asked again.
 * The regional zoom headers (Mapterhorn) and the water TileJSON are a few requests more. Mapterhorn's tiles come many
 * in one request (archiveTiles.ts), but are counted one by one here
 */
import { createSampleGrid, requiredZoom, WORLD_TILE_SIZE } from '~/core/grid/sampleGrid'
import { demPlanMargin } from '~/core/grid/heightStep'
import { outputZoom, previewZoom } from '~/core/grid/zoom'
import { planTiles } from '~/core/fetch/plan'
import { waterZoom } from '~/core/grid/waterZoom'
import { getSource, getWaterSource } from '~/core/sources/definitions'
import { playableGrid } from './cs2'
import { dlPaddingMeters } from './padding'
import { surfaceGrid } from './surfaceGrid'
import type { DownloadJob, TileEstimate } from '~/types/dl'
import type { ZoomCaps } from '~/types/fetch'
import type { Interpolation, SampleGrid } from '~/types/grid'

type EstimateJob = { zoomCaps?: ZoomCaps } & Pick<DownloadJob, 'grid' | 'sourceId' | 'waterSource' | 'waterDetail' | 'upsampling' | 'interpolation' | 'effects' | 'erosion' | 'water' | 'cs2' | 'mobile'>

export const estimateDownloadTiles = (job: EstimateJob): TileEstimate[] => {
  const worldInput = { ...job.grid, previewResolution: Number.POSITIVE_INFINITY }
  const paddingMeters = dlPaddingMeters(job, createSampleGrid({ ...worldInput, paddingMeters: 0 }).spacing)
  const world = createSampleGrid({ ...worldInput, paddingMeters })
  const outputs: { grid: SampleGrid, cap: number | undefined }[] = job.cs2
    ? [{ grid: playableGrid(world, paddingMeters), cap: job.zoomCaps?.playable }, { grid: world, cap: job.zoomCaps?.world }]
    : [{ grid: world, cap: job.zoomCaps?.world }]

  const dem = getSource(job.sourceId)
  const water = getWaterSource(job.waterSource)
  const bathymetry = job.water?.bathymetry ? getSource(job.water.bathymetry) : null
  const sets = { dem: new Set<string>(), water: new Set<string>(), bathymetry: new Set<string>() }
  const add = (set: Set<string>, grid: SampleGrid, zoom: number, tileSize: number, margin?: number, kernel?: Interpolation) => {
    for (const t of planTiles(grid, zoom, tileSize, margin, kernel).tiles) set.add(`${t.z}/${t.x}/${t.y}`)
  }
  for (const { grid, cap } of outputs) {
    const { fetched, reached } = outputZoom(grid, cap ?? dem.maxZoom, dem, job.upsampling)
    add(sets.dem, grid, fetched, dem.tileSize, demPlanMargin(dem, { fetched, reached }), job.interpolation)
    // rasterizeWater
    add(sets.water, grid, waterZoom(grid, water, job.waterDetail), WORLD_TILE_SIZE)
    // assembleBathymetry (the seabed detail field reads a coarser grid of the same area)
    if (bathymetry) add(sets.bathymetry, grid, requiredZoom(grid, bathymetry.maxZoom, bathymetry.minZoom), bathymetry.tileSize)
  }

  // buildWaterSurface
  if (job.water) {
    const grid = surfaceGrid(job.grid, job.mobile)
    const zooms = previewZoom(grid, outputZoom(world, job.zoomCaps?.world ?? dem.maxZoom, dem, job.upsampling), dem)
    add(sets.dem, grid, zooms.fetched, dem.tileSize, demPlanMargin(dem, zooms), job.interpolation)
    add(sets.water, grid, waterZoom(grid, water, job.waterDetail), WORLD_TILE_SIZE)
  }

  const of = (s: { id: string, label: string, hourlyTileLimit?: number }, set: Set<string>): TileEstimate =>
    ({ id: s.id, label: s.label, ...(s.hourlyTileLimit ? { hourlyLimit: s.hourlyTileLimit } : {}), tiles: set.size })
  return [of(dem, sets.dem), of(water, sets.water), ...(bathymetry ? [of(bathymetry, sets.bathymetry)] : [])]
}
