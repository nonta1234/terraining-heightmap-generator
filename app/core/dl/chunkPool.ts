/**
 * The chunk workers of a DL (ADR 0010 / 0013) and the abort of the waits on them: a terminated worker never answers,
 * so every wait races `open()`'s promise, which abort() rejects (a cancel, or a failed chunk that ends the DL)
 */
import * as Comlink from 'comlink'
import DlChunkWorker from '~/core/workers/dlChunkWorker.ts?worker'
import type { DlChunkWorkerType } from '~/core/workers/dlChunkWorker'

export interface ChunkWorker {
  remote: Comlink.Remote<DlChunkWorkerType>
  worker: Worker
  /** Rejects when the worker fails outside a call (e.g. out of memory) */
  crashed: Promise<never>
}

const startChunkWorker = (): ChunkWorker => {
  const worker = new DlChunkWorker()
  const crashed = new Promise<never>((_, reject) => {
    worker.addEventListener('error', e => reject(new Error(`Chunk worker crashed: ${e.message || 'unknown error'}`)))
    worker.addEventListener('messageerror', () => reject(new Error('Chunk worker: message could not be read')))
  })
  crashed.catch(() => undefined)
  return { remote: Comlink.wrap<DlChunkWorkerType>(worker), worker, crashed }
}

const stopWorker = (w: ChunkWorker) => {
  w.remote[Comlink.releaseProxy]()
  w.worker.terminate()
}

export class ChunkWorkerPool {
  private workers: ChunkWorker[] = []
  private rejectRun?: (error: Error) => void

  /** Start a DL run: the promise rejects on abort() */
  open(): Promise<never> {
    const aborted = new Promise<never>((_, reject) => {
      this.rejectRun = reject
    })
    aborted.catch(() => undefined)
    return aborted
  }

  /** Release the waits of the running DL */
  abort(error: Error) {
    this.rejectRun?.(error)
  }

  /** End the run: no more abort, the workers stopped */
  close() {
    this.rejectRun = undefined
    this.stop()
  }

  /** `count` new workers in place of the current ones */
  start(count: number) {
    this.stop()
    for (let i = 0; i < count; i++) this.workers.push(startChunkWorker())
  }

  stop() {
    for (const w of this.workers) stopWorker(w)
    this.workers = []
  }

  get(slot: number): ChunkWorker {
    return this.workers[slot]!
  }

  /** A new worker in the slot (the old one may be broken: crash, out of memory) */
  replace(slot: number) {
    stopWorker(this.workers[slot]!)
    this.workers[slot] = startChunkWorker()
  }

  slots(): number[] {
    return this.workers.map((_, slot) => slot)
  }
}
