/**
 * Terrain zooms of a DL: the one rule renderOutput, the tile estimate and the status bar share, and the zooms of every
 * output for a Preview, before its DL runs
 */
import { createSampleGrid, effectiveZoom, requiredZoom } from '~/core/grid/sampleGrid'
import { getSource } from '~/core/sources/definitions'
import { playableGrid } from './cs2'
import type { DownloadJob, DownloadZoom } from '~/types/dl'
import type { SampleGrid } from '~/types/grid'
import type { RasterDemSource } from '~/types/sources'

/** Required zoom of an output under its ceiling, and the zoom fetched: the Oversampling steps below it */
export const outputZoom = (grid: SampleGrid, maxZoom: number, source: RasterDemSource, steps: number) => {
  const target = requiredZoom(grid, maxZoom, source.minZoom)
  return { target, fetched: Math.max(target - steps, source.minZoom) }
}

/**
 * Zooms of a DL's outputs, in the order they are made. Expected ones: settleZoom may lower them when the DL runs
 * (above the source's maxZoom only), which its progress reports
 */
export const downloadZooms = (job: Pick<DownloadJob, 'grid' | 'sourceId' | 'zoomCaps' | 'oversampling' | 'cs2'>): DownloadZoom[] => {
  const source = getSource(job.sourceId)
  // The padding does not change the zoom
  const world = createSampleGrid({ ...job.grid, previewResolution: job.grid.outputResolution, paddingMeters: 0 })
  const of = (output: string, grid: SampleGrid, cap: number | undefined): DownloadZoom =>
    ({ output, effective: effectiveZoom(grid), ...outputZoom(grid, cap ?? source.maxZoom, source, job.oversampling.steps) })
  return job.cs2
    ? [of('playable map', playableGrid(world, 0), job.zoomCaps?.playable), of('world map', world, job.zoomCaps?.world)]
    : [of('heightmap', world, job.zoomCaps?.world)]
}
