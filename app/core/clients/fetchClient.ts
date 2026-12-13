import * as Comlink from 'comlink'
import FetchCoordinatorWorker from '~/core/workers/fetchCoordinatorWorker.ts?worker'
import type { FetchCoordinatorWorkerType } from '~/core/workers/fetchCoordinatorWorker'
import type { PreviewDemProgress, PreviewDemRequest, PreviewDemResult } from '~/core/fetch/dem'
import type { WaterRequest, WaterResult } from '~/core/fetch/water'
import type { BathymetryRequest, BathymetryResult, SeabedDetailRequest, SeabedDetailResult } from '~/core/fetch/bathymetry'
import type { DownloadJob, DownloadOutputStats, DownloadProgress, DownloadResult } from '~/core/dl/job'

let remote: Comlink.Remote<FetchCoordinatorWorkerType> | undefined

/** The resident fetch coordinator (ADR 0010 preview side). Created on first use. */
const getCoordinator = () => {
  remote ??= Comlink.wrap<FetchCoordinatorWorkerType>(new FetchCoordinatorWorker())
  return remote
}

export const buildPreviewDem = (
  request: PreviewDemRequest,
  onProgress?: (p: PreviewDemProgress) => void,
  onInterim?: (r: PreviewDemResult) => void,
): Promise<PreviewDemResult> =>
  getCoordinator().buildPreviewDem(
    request,
    onProgress ? Comlink.proxy(onProgress) : undefined,
    onInterim ? Comlink.proxy(onInterim) : undefined,
  )

export const cancelFetch = () => getCoordinator().cancel()

export type { PreviewDemProgress, PreviewDemRequest, PreviewDemResult }

/** Water mask and distance fields; call right after buildPreviewDem (ADR 0005 §17) */
export const buildWater = (request: WaterRequest): Promise<WaterResult> => getCoordinator().buildWater(request)

export type { WaterResult }

/** Seabed from Mapzen or MapTiler Ocean on the sample grid (ADR 0006, ADR 0023); call right after buildPreviewDem */
export const buildBathymetry = (request: BathymetryRequest): Promise<BathymetryResult> => getCoordinator().buildBathymetry(request)

export type { BathymetryResult }

/** Seabed detail field of a map range (ADR 0006 §2); call after buildBathymetry */
export const buildSeabedDetail = (request: SeabedDetailRequest): Promise<SeabedDetailResult> => getCoordinator().buildSeabedDetail(request)

export type { SeabedDetailResult }

/** DL M1 (ADR 0009 / 0013); cancelled by cancelFetch or a new buildPreviewDem */
export const download = (job: DownloadJob, onProgress?: (p: DownloadProgress) => void): Promise<DownloadResult> =>
  getCoordinator().download(job, onProgress ? Comlink.proxy(onProgress) : undefined)

export type { DownloadJob, DownloadOutputStats, DownloadProgress, DownloadResult }
