import * as Comlink from 'comlink'
import FetchCoordinatorWorker from '~/core/workers/fetchCoordinatorWorker.ts?worker'
import type {
  FetchCoordinatorWorkerType,
  ProxyProgress,
  ProxyRequest,
  ProxyResult,
  WaterRequest,
  WaterResult,
  BathymetryRequest,
  BathymetryResult,
  SeabedDetailRequest,
  SeabedDetailResult,
  DownloadJob,
  DownloadProgress,
  DownloadResult,
  DownloadOutputStats,
} from '~/core/workers/fetchCoordinatorWorker'

let remote: Comlink.Remote<FetchCoordinatorWorkerType> | undefined

/** The resident fetch coordinator (ADR 0010 preview side). Created on first use. */
const getCoordinator = () => {
  remote ??= Comlink.wrap<FetchCoordinatorWorkerType>(new FetchCoordinatorWorker())
  return remote
}

export const buildProxy = (
  request: ProxyRequest,
  onProgress?: (p: ProxyProgress) => void,
  onInterim?: (r: ProxyResult) => void,
): Promise<ProxyResult> =>
  getCoordinator().buildProxy(
    request,
    onProgress ? Comlink.proxy(onProgress) : undefined,
    onInterim ? Comlink.proxy(onInterim) : undefined,
  )

export const cancelProxy = () => getCoordinator().cancel()

export type { ProxyProgress, ProxyRequest, ProxyResult }

/** Water mask and distance fields; call right after buildProxy (ADR 0005 §17) */
export const buildWater = (request: WaterRequest): Promise<WaterResult> => getCoordinator().buildWater(request)

export type { WaterResult }

/** Seabed from MapTiler Ocean on the proxy grid (ADR 0006); call right after buildProxy */
export const buildBathymetry = (request: BathymetryRequest): Promise<BathymetryResult> => getCoordinator().buildBathymetry(request)

export type { BathymetryResult }

/** Seabed detail field of a map range (ADR 0006 §2); call after buildBathymetry */
export const buildSeabedDetail = (request: SeabedDetailRequest): Promise<SeabedDetailResult> => getCoordinator().buildSeabedDetail(request)

export type { SeabedDetailResult }

/** DL M1 (ADR 0009 / 0013); cancelled by cancelProxy or a new buildProxy */
export const download = (job: DownloadJob, onProgress?: (p: DownloadProgress) => void): Promise<DownloadResult> =>
  getCoordinator().download(job, onProgress ? Comlink.proxy(onProgress) : undefined)

export type { DownloadJob, DownloadOutputStats, DownloadProgress, DownloadResult }

/** Development: what a DL needs from the browser (Safari check), with a large OPFS file of sizeMB */
export const envCheck = (sizeMB: number, mobile: boolean) => getCoordinator().envCheck(sizeMB, mobile)

/** Development: alignment of the source's zoom levels (parent tile vs the box average of its children) */
export const zoomAlignment = (sourceId: ProxyRequest['sourceId'], keys: ProxyRequest['keys'], lng: number, lat: number, zoom: number, refZoom?: number) =>
  getCoordinator().zoomAlignment(sourceId, keys, lng, lat, zoom, refZoom)

/** Development: registration of source B against source A at one tile */
export const sourceAlignment = (a: ProxyRequest['sourceId'], b: ProxyRequest['sourceId'], keys: ProxyRequest['keys'], lng: number, lat: number, zoom: number, coast = false) =>
  getCoordinator().sourceAlignment(a, b, keys, lng, lat, zoom, coast)
