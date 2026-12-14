/**
 * A worker created on first use and kept, whose calls fail when it does. A worker that fails to load (an error in its
 * module) or throws outside a call never answers through Comlink, and the call would wait for ever: every call races
 * `failed`, which rejects with the worker's error. The failed worker is stopped, and the next call starts a new one
 * (as chunkPool.ts does for the DL chunk workers)
 */
import * as Comlink from 'comlink'

interface Resident<T> {
  remote: Comlink.Remote<T>
  failed: Promise<never>
}

export const residentWorker = <T>(create: () => Worker, name: string) => {
  let current: Resident<T> | undefined

  const get = (): Resident<T> => {
    if (current) return current
    const worker = create()
    const remote = Comlink.wrap<T>(worker)
    const failed = new Promise<never>((_, reject) => {
      const fail = (message: string) => {
        if (current?.remote === remote) current = undefined
        remote[Comlink.releaseProxy]()
        worker.terminate()
        reject(new Error(`${name} stopped: ${message}`))
      }
      worker.addEventListener('error', e => fail(e.message || 'it could not be loaded'), { once: true })
      worker.addEventListener('messageerror', () => fail('a message could not be read'), { once: true })
    })
    // Rejected with no call waiting: nothing to report then
    failed.catch(() => undefined)
    current = { remote, failed }
    return current
  }

  /** Run a call on the worker: rejects with the worker's error if it fails before answering */
  return <R>(call: (remote: Comlink.Remote<T>) => Promise<R>): Promise<R> => {
    const { remote, failed } = get()
    return Promise.race([call(remote), failed])
  }
}
