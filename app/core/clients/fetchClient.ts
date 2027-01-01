import * as Comlink from 'comlink'
import { residentWorker } from '~/core/clients/residentWorker'
import FetchCoordinatorWorker from '~/core/workers/fetchCoordinatorWorker.ts?worker'
import type { FetchCoordinatorWorkerApi } from '~/types/workers'
import type { DownloadJob, DownloadProgress, DownloadResult } from '~/types/dl'
import type { BathymetryRequest, BathymetryResult, LandCoverRequest, LandCoverResult, PreviewDemProgress, PreviewDemRequest, PreviewDemResult, SeabedDetailRequest, SeabedDetailResult, TileCount, WaterRequest, WaterResult } from '~/types/fetch'

/** The resident fetch coordinator (ADR 0010 preview side). Created on first use. */
const onCoordinator = residentWorker<FetchCoordinatorWorkerApi>(() => new FetchCoordinatorWorker(), 'Fetch worker')

export const buildPreviewDem = (
  request: PreviewDemRequest,
  onProgress?: (p: PreviewDemProgress) => void,
  onInterim?: (r: PreviewDemResult) => void,
): Promise<PreviewDemResult> =>
  onCoordinator(c => c.buildPreviewDem(
    request,
    onProgress ? Comlink.proxy(onProgress) : undefined,
    onInterim ? Comlink.proxy(onInterim) : undefined,
  ))

/** A worker that failed has nothing to cancel */
export const cancelFetch = () => onCoordinator(c => c.cancel()).catch(() => undefined)

/** Water mask and distance fields; call right after buildPreviewDem (ADR 0005 §17) */
export const buildWater = (request: WaterRequest, onTiles?: (c: TileCount) => void): Promise<WaterResult> =>
  onCoordinator(c => c.buildWater(request, onTiles ? Comlink.proxy(onTiles) : undefined))

/** Seabed from Mapzen or MapTiler Ocean on the sample grid (ADR 0006, ADR 0023); call right after buildPreviewDem */
export const buildBathymetry = (request: BathymetryRequest, onTiles?: (c: TileCount) => void): Promise<BathymetryResult> =>
  onCoordinator(c => c.buildBathymetry(request, onTiles ? Comlink.proxy(onTiles) : undefined))

/** Land cover from ESA WorldCover for the realistic colors; call right after buildPreviewDem */
export const buildLandCover = (request: LandCoverRequest): Promise<LandCoverResult> => onCoordinator(c => c.buildLandCover(request))

/** Seabed detail field of a map range (ADR 0006 §2); call after buildBathymetry */
export const buildSeabedDetail = (request: SeabedDetailRequest): Promise<SeabedDetailResult> => onCoordinator(c => c.buildSeabedDetail(request))

/** DL M1 (ADR 0009 / 0013); cancelled by cancelFetch or a new buildPreviewDem */
export const download = (job: DownloadJob, onProgress?: (p: DownloadProgress) => void): Promise<DownloadResult> => {
  downloaded = true
  // The surface of the water is made for this DL and as large as the preview's grid: moved, not copied
  const level = job.water?.level
  const moved = Comlink.transfer(job, level ? [level.level.buffer, level.path.buffer, level.half.buffer] as ArrayBuffer[] : [])
  return onCoordinator(c => c.download(moved, onProgress ? Comlink.proxy(onProgress) : undefined))
}

/** Only a DL fills the archive tile cache: before the first one there is nothing to limit, and no worker to start */
let downloaded = false
export const limitArchiveCache = async (bytes: number) => {
  if (downloaded) await onCoordinator(c => c.limitArchiveCache(bytes)).catch(() => undefined)
}

