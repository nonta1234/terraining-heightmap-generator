import * as Comlink from 'comlink'
import FetchCoordinatorWorker from '~/core/workers/fetchCoordinatorWorker.ts?worker'
import type {
  FetchCoordinatorWorkerType,
  ProxyProgress,
  ProxyRequest,
  ProxyResult,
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
