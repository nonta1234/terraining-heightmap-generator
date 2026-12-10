import * as Comlink from 'comlink'
import OsmWorker from '~/core/workers/osmWorker.ts?worker'
import type { OsmJob, OsmProgress, OsmResult, OsmWorkerType } from '~/core/workers/osmWorker'

let remote: Comlink.Remote<OsmWorkerType> | undefined

/** The OSM worker (ADR 0016), created on first use and kept */
const getWorker = () => {
  remote ??= Comlink.wrap<OsmWorkerType>(new OsmWorker())
  return remote
}

/** Rejects with a CancelledError after cancelOsm */
export const makeOsm = (job: OsmJob, onProgress?: (p: OsmProgress) => void): Promise<OsmResult> =>
  getWorker().make(job, onProgress ? Comlink.proxy(onProgress) : undefined)

export const cancelOsm = () => getWorker().cancel()

export type { OsmJob, OsmProgress, OsmResult }
