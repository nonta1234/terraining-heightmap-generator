import * as Comlink from 'comlink'
import { residentWorker } from '~/core/clients/residentWorker'
import FetchCoordinatorWorker from '~/core/workers/fetchCoordinatorWorker.ts?worker'
import type { FetchCoordinatorWorkerType } from '~/core/workers/fetchCoordinatorWorker'
import type { PreviewDemProgress, PreviewDemRequest, PreviewDemResult } from '~/core/fetch/dem'
import type { WaterRequest, WaterResult } from '~/core/fetch/water'
import type { BathymetryRequest, BathymetryResult, SeabedDetailRequest, SeabedDetailResult } from '~/core/fetch/bathymetry'
import type { DownloadJob, DownloadOutputStats, DownloadProgress, DownloadResult } from '~/core/dl/job'

/** The resident fetch coordinator (ADR 0010 preview side). Created on first use. */
const onCoordinator = residentWorker<FetchCoordinatorWorkerType>(() => new FetchCoordinatorWorker(), 'Fetch worker')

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

export type { PreviewDemProgress, PreviewDemRequest, PreviewDemResult }

/** Water mask and distance fields; call right after buildPreviewDem (ADR 0005 §17) */
export const buildWater = (request: WaterRequest): Promise<WaterResult> => onCoordinator(c => c.buildWater(request))

export type { WaterResult }

/** Seabed from Mapzen or MapTiler Ocean on the sample grid (ADR 0006, ADR 0023); call right after buildPreviewDem */
export const buildBathymetry = (request: BathymetryRequest): Promise<BathymetryResult> => onCoordinator(c => c.buildBathymetry(request))

export type { BathymetryResult }

/** Seabed detail field of a map range (ADR 0006 §2); call after buildBathymetry */
export const buildSeabedDetail = (request: SeabedDetailRequest): Promise<SeabedDetailResult> => onCoordinator(c => c.buildSeabedDetail(request))

export type { SeabedDetailResult }

/** DL M1 (ADR 0009 / 0013); cancelled by cancelFetch or a new buildPreviewDem */
export const download = (job: DownloadJob, onProgress?: (p: DownloadProgress) => void): Promise<DownloadResult> =>
  onCoordinator(c => c.download(job, onProgress ? Comlink.proxy(onProgress) : undefined))

export type { DownloadJob, DownloadOutputStats, DownloadProgress, DownloadResult }
