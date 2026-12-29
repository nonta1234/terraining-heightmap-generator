/**
 * Zoom ceilings of an area before its Preview, from the list of a source's regional files (one small file for the whole
 * world, ADR 0029). For the texts and the choices of the Map tab only: a Preview asks the files themselves (region.ts)
 */
import { createSampleGrid } from '~/core/grid/sampleGrid'
import { playableGrid } from '~/core/dl/cs2'
import { planTiles } from './plan'
import type { RegionZooms, ZoomCaps } from '~/types/fetch'
import type { SampleGrid, SampleGridInput } from '~/types/grid'
import type { RasterDemSource, RegionalZooms } from '~/types/sources'

const TIMEOUT_MS = 15_000

/** Max zoom of the regions that have levels of their own, by `x/y`; undefined when the list cannot be read */
export const fetchRegionIndex = async ({ index }: RegionalZooms): Promise<RegionZooms | undefined> => {
  try {
    const res = await fetch(index.url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    return res.ok ? index.parse(await res.json()) : undefined
  } catch {
    return undefined
  }
}

/**
 * Ceilings of an area as the list has them (a range across regions takes the lower one). They may differ from what its
 * Preview finds: a region does not have its max zoom everywhere (settleZoom), and a region that is not listed counts
 * as land without detail, as the list does not tell the open sea
 */
export const indexedZoomCaps = (source: RasterDemSource, zooms: RegionZooms, input: SampleGridInput, cs2: boolean): ZoomCaps => {
  const regional = source.regional
  if (!regional) return { world: source.maxZoom }
  const capOf = (grid: SampleGrid) =>
    Math.min(...planTiles(grid, regional.zoom, source.tileSize).tiles.map(t => zooms.get(`${t.x}/${t.y}`) ?? source.maxZoom))
  const world = createSampleGrid({ ...input, previewResolution: Number.POSITIVE_INFINITY })
  return { world: capOf(world), ...(cs2 ? { playable: capOf(playableGrid(world, 0)) } : {}) }
}
