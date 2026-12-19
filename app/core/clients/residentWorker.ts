/**
 * A worker created on first use and kept, whose calls fail when it does. A worker that fails to load (an error in its
 * module) or throws outside a call never answers through Comlink, and the call would wait for ever: the
 * worker's error rejects every call still waiting. The failed worker is stopped, and the next call starts a new one
 * (as chunkPool.ts does for the DL chunk workers)
 */
import * as Comlink from 'comlink'

interface Resident<T> {
  remote: Comlink.Remote<T>
  /**
   * Reject of every call still waiting, removed when it settles. Not Promise.race with one lasting promise: some engines
   * keep the result of every call for as long as that promise lives
   */
  waiting: Set<(error: Error) => void>
}

export const residentWorker = <T>(create: () => Worker, name: string) => {
  let current: Resident<T> | undefined

  const get = (): Resident<T> => {
    if (current) return current
    const worker = create()
    const remote = Comlink.wrap<T>(worker)
    const waiting: Resident<T>['waiting'] = new Set()
    const fail = (message: string) => {
      if (current?.remote === remote) current = undefined
      remote[Comlink.releaseProxy]()
      worker.terminate()
      for (const reject of waiting) reject(new Error(`${name} stopped: ${message}`))
      waiting.clear()
    }
    worker.addEventListener('error', e => fail(e.message || 'it could not be loaded'), { once: true })
    worker.addEventListener('messageerror', () => fail('a message could not be read'), { once: true })
    current = { remote, waiting }
    return current
  }

  /** Run a call on the worker: rejects with the worker's error if it fails before answering */
  return <R>(call: (remote: Comlink.Remote<T>) => Promise<R>): Promise<R> => {
    const { remote, waiting } = get()
    return new Promise<R>((resolve, reject) => {
      waiting.add(reject)
      call(remote).then(resolve, reject).finally(() => waiting.delete(reject))
    })
  }
}
