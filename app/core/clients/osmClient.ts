import * as Comlink from 'comlink'
import { residentWorker } from '~/core/clients/residentWorker'
import OsmWorker from '~/core/workers/osmWorker.ts?worker'
import type { OsmJob, OsmProgress, OsmResult, OsmWorkerType } from '~/core/workers/osmWorker'

/** The OSM worker (ADR 0016), created on first use and kept */
const onWorker = residentWorker<OsmWorkerType>(() => new OsmWorker(), 'OSM worker')

/** Rejects with a CancelledError after cancelOsm */
export const makeOsm = (job: OsmJob, onProgress?: (p: OsmProgress) => void): Promise<OsmResult> =>
  onWorker(w => w.make(job, onProgress ? Comlink.proxy(onProgress) : undefined))

/** A worker that failed has nothing to cancel */
export const cancelOsm = () => onWorker(w => w.cancel()).catch(() => undefined)

export type { OsmJob, OsmProgress, OsmResult }
