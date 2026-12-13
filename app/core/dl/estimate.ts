/**
 * Tiles a DL will ask each source for (ADR 0023): the same grids, zooms and tile plans as runDownload, on the whole
 * output grids (the chunks' plans overlap in their padding only, and the overlap comes from the cache). An upper
 * bound: settleZoom may lower the terrain zoom, and the tiles the Preview left in the cache are not asked again.
 * The regional zoom headers (Mapterhorn) and the water TileJSON are a few requests more
 */
import { createSampleGrid, requiredZoom, WORLD_TILE_SIZE, type SampleGrid } from '~/core/grid/sampleGrid'
import { GBS_PLAN_MARGIN_PX } from '~/core/grid/gbs'
import { planTiles } from '~/core/fetch/plan'
import { WATER_ZOOM_OFFSET } from '~/core/fetch/water'
import { getSource, getWaterSource } from '~/core/sources/definitions'
import { CS2_RING_M, playableGrid } from './cs2'
import { dlPaddingMeters } from './padding'
import type { DownloadJob } from './job'

/** Tiles per source of one DL */
export interface TileEstimate {
  /** Source id (the scheduler's lane) */
  id: string
  label: string
  /** The source's hourlyTileLimit (keyless sources of small providers); absent: no limit */
  hourlyLimit?: number
  tiles: number
}

type EstimateJob = Pick<DownloadJob, 'grid' | 'sourceId' | 'zoomCaps' | 'waterSource' | 'oversampling' | 'effects' | 'erosion' | 'water' | 'cs2'>

export const estimateDownloadTiles = (job: EstimateJob): TileEstimate[] => {
  const worldInput = { ...job.grid, previewResolution: job.grid.outputResolution }
  const paddingMeters = dlPaddingMeters(job, createSampleGrid({ ...worldInput, paddingMeters: 0 }).spacing)
  const world = createSampleGrid({ ...worldInput, paddingMeters })
  const outputs: { grid: SampleGrid, cap: number | undefined }[] = job.cs2
    ? [{ grid: playableGrid(world, paddingMeters + CS2_RING_M), cap: job.zoomCaps?.playable }, { grid: world, cap: job.zoomCaps?.world }]
    : [{ grid: world, cap: job.zoomCaps?.world }]

  const dem = getSource(job.sourceId)
  const water = getWaterSource(job.waterSource)
  const bathymetry = job.water?.bathymetry ? getSource(job.water.bathymetry) : null
  const sets = { dem: new Set<string>(), water: new Set<string>(), bathymetry: new Set<string>() }
  const add = (set: Set<string>, grid: SampleGrid, zoom: number, tileSize: number, margin = 0) => {
    for (const t of planTiles(grid, zoom, tileSize, margin).tiles) set.add(`${t.z}/${t.x}/${t.y}`)
  }
  for (const { grid, cap } of outputs) {
    // renderOutput: the fetch zoom lies the Oversampling steps below the required one
    const target = requiredZoom(grid, cap ?? dem.maxZoom, dem.minZoom)
    const fetch = Math.max(target - job.oversampling.steps, dem.minZoom)
    add(sets.dem, grid, fetch, dem.tileSize, fetch < target ? GBS_PLAN_MARGIN_PX : 0)
    // rasterizeWater
    add(sets.water, grid, Math.min(requiredZoom(grid, water.maxZoom, water.minZoom) + WATER_ZOOM_OFFSET, water.maxZoom), WORLD_TILE_SIZE)
    // assembleBathymetry (the seabed detail field reads a coarser grid of the same area)
    if (bathymetry) add(sets.bathymetry, grid, requiredZoom(grid, bathymetry.maxZoom, bathymetry.minZoom), bathymetry.tileSize)
  }

  const of = (s: { id: string, label: string, hourlyTileLimit?: number }, set: Set<string>): TileEstimate =>
    ({ id: s.id, label: s.label, ...(s.hourlyTileLimit ? { hourlyLimit: s.hourlyTileLimit } : {}), tiles: set.size })
  return [of(dem, sets.dem), of(water, sets.water), ...(bathymetry ? [of(bathymetry, sets.bathymetry)] : [])]
}
