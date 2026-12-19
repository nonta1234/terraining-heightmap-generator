import { CancelledError, isCancelled } from './cancelled'
import { acquireSlot, CONNECTIONS } from './connections'
import type { ConnectionId } from '~/types/sources'
import { maskUrl } from '~/core/sources/definitions'
import type { FetchOutcome, SchedulerStats, SourceTally } from '~/types/fetch'

/**
 * Fetch scheduler (ADR 0012 §2, §4, §6).
 * - One lane per connection id, its requests at a time as connections.ts sets: from `initial`, AIMD up to `max`
 * - A connection with shared slots also holds one of them per request, across threads and tabs
 * - Retries transient errors with exponential backoff and jitter
 * - Identical requests in flight are shared
 * - cancel() drops the queue and aborts running requests
 */

const MAX_ATTEMPTS = 3
const TIMEOUT_MS = 15_000
const BACKOFF_BASE_MS = 500
/** A request with `backup` that receives nothing for this long is sent a second time (user decision 2026-12-15) */
const BACKUP_AFTER_MS = 4000
/** Second requests of a lane at a time: when everything is slow, asking twice only makes it slower */
const MAX_BACKUPS = 8
/** Bytes before a range that may be read and dropped when the server sends the whole file instead */
const MAX_RANGE_SKIP_BYTES = 1024 * 1024

export class AuthError extends Error {
  constructor(public httpStatus: number) {
    super(`Request was rejected (${httpStatus}). Check the API key.`)
    this.name = 'AuthError'
  }
}

export { CancelledError, isCancelled }

interface Job {
  url: string
  /** Single byte range (`bytes=a-b`): the only header a request may carry, being CORS-safelisted (no preflight) */
  range?: string
  noStore?: boolean
  backup?: boolean
  resolve: (o: FetchOutcome) => void
  tally: { requests: number, bytes: number, requestMs: number } | null
  reject: (e: unknown) => void
}

class SourceLane {
  concurrency: number
  /** Ceiling of the AIMD increase */
  max: number
  running = 0
  /** Second requests running (Job.backup) */
  backups = 0
  successStreak = 0
  /** When the concurrency was last halved (performance.now) */
  decreasedAt = 0
  pausedUntil = 0
  resumeTimer: ReturnType<typeof setTimeout> | undefined
  queue: Job[] = []

  constructor(readonly id: ConnectionId) {
    const { initial, max } = CONNECTIONS[id]
    this.concurrency = Math.min(initial, max)
    this.max = max
  }
}

export class FetchScheduler {
  private lanes = new Map<ConnectionId, SourceLane>()
  private inflight = new Map<string, Promise<FetchOutcome>>()
  private controller = new AbortController()
  private cancels = 0
  private stats: SchedulerStats = { requests: 0, retries: 0, bytes: 0, requestMs: 0, concurrency: {} }
  private tally: Map<string, { requests: number, tiles: number, keys: Set<string>, bytes: number, requestMs: number }> | null = null

  /** Start counting requests per source (keys only, never URLs) */
  public startTally() {
    this.tally = new Map()
  }

  /** Counts since startTally, then stop counting */
  public takeTally(): Record<string, SourceTally> {
    const out: Record<string, SourceTally> = {}
    for (const [id, t] of this.tally ?? []) out[id] = { requests: t.requests, tiles: t.tiles, unique: t.keys.size, bytes: t.bytes, requestMs: t.requestMs }
    this.tally = null
    return out
  }

  private tallyOf(sourceId: string) {
    if (!this.tally) return null
    let t = this.tally.get(sourceId)
    if (!t) {
      t = { requests: 0, tiles: 0, keys: new Set(), bytes: 0, requestMs: 0 }
      this.tally.set(sourceId, t)
    }
    return t
  }

  /**
   * `connection`: the lane, and its requests at a time (connections.ts). `key` identifies the request for
   * de-duplication (e.g. source/z/x/y); the URL may contain an API key.
   * opts.range: a single byte range `bytes=a-b` (the key must identify it too)
   * opts.noStore: bypass the browser's HTTP cache
   * opts.backup: when nothing arrives for a while, send it once more and take the answer that is complete first
   * opts.tiles: tiles the response carries, for the tally (1 when absent)
   */
  public fetch(
    connection: ConnectionId,
    key: string,
    url: string,
    opts: { range?: string, noStore?: boolean, backup?: boolean, tiles?: number } = {},
  ): Promise<FetchOutcome> {
    const { range, noStore, backup, tiles = 1 } = opts
    const shared = this.inflight.get(key)
    if (shared) return shared

    let lane = this.lanes.get(connection)
    if (!lane) {
      lane = new SourceLane(connection)
      this.lanes.set(connection, lane)
    }
    const t = this.tallyOf(connection)
    if (t) {
      t.requests++
      t.tiles += tiles
      t.keys.add(key)
    }
    const promise: Promise<FetchOutcome> = new Promise<FetchOutcome>((resolve, reject) => {
      lane.queue.push({ url, range, noStore, backup, resolve, reject, tally: t })
    }).finally(() => {
      // Only this request's entry: after a cancel a new request of the key may be there
      if (this.inflight.get(key) === promise) this.inflight.delete(key)
    })
    this.inflight.set(key, promise)
    this.pump(lane)
    return promise
  }

  /** Aborts on the next cancel() (a new controller follows each cancel) */
  public get signal(): AbortSignal {
    return this.controller.signal
  }

  /** Bumped by every cancel(): what is shared with requests (FetchContext's tile loads) is not shared across it */
  public get cancelCount() {
    return this.cancels
  }

  /**
   * Cancel every request. The shared requests are forgotten at once: their rejections settle a few microtasks later,
   * and a request of the same key made meanwhile (in the same task) must not join a cancelled one
   */
  public cancel() {
    this.cancels++
    this.inflight.clear()
    this.controller.abort()
    for (const lane of this.lanes.values()) {
      for (const job of lane.queue) job.reject(new CancelledError())
      lane.queue = []
    }
    this.controller = new AbortController()
  }

  public getStats(): SchedulerStats {
    const concurrency: Record<string, number> = {}
    for (const [id, lane] of this.lanes) concurrency[id] = lane.concurrency
    return { ...this.stats, concurrency }
  }

  private pump(lane: SourceLane) {
    const now = Date.now()
    if (lane.pausedUntil > now) {
      lane.resumeTimer ??= setTimeout(() => {
        lane.resumeTimer = undefined
        this.pump(lane)
      }, lane.pausedUntil - now)
      return
    }
    while (lane.running < lane.concurrency && lane.queue.length > 0) {
      const job = lane.queue.shift()!
      lane.running++
      const signal = this.controller.signal
      const t0 = performance.now()
      this.run(job, lane, signal)
        .then((o) => {
          if (job.tally) {
            job.tally.requestMs += performance.now() - t0
            if (o.status === 'ok') job.tally.bytes += o.bytes.byteLength
          }
          job.resolve(o)
        }, job.reject)
        .finally(() => {
          lane.running--
          this.pump(lane)
        })
    }
  }

  /**
   * One request with its body. The timeout and the cancel cover the body too: a body that stalls or breaks off is
   * retried like a network error. A range may hold megabytes: its timeout starts again with every piece that arrives.
   * `onStart` gets the function that aborts it
   */
  private async send({ url, range, noStore }: Job, signal: AbortSignal, onData?: () => void, onStart?: (abort: () => void) => void) {
    this.stats.requests++
    const request = withTimeout(signal, TIMEOUT_MS)
    onStart?.(request.abort)
    const progress = () => {
      request.restart()
      onData?.()
    }
    try {
      const response = await fetch(url, {
        signal: request.signal,
        ...(range ? { headers: { Range: range } } : {}),
        ...(noStore ? { cache: 'no-store' as const } : {}),
      })
      // The body has the whole timeout to itself: with many requests at a time the answer may take a while to begin
      progress()
      const bytes = !response.ok ? undefined : range ? await readRange(response, range, progress) : await response.arrayBuffer()
      return { response, bytes }
    } catch (e) {
      throw request.timedOut() ? new Error('timeout') : e
    } finally {
      request.dispose()
    }
  }

  /**
   * send(), and once more when nothing arrives for BACKUP_AFTER_MS: single answers of Mapterhorn's archives stall for
   * up to minutes while the same range asked again comes in seconds (measured 2026-12-15). The first complete answer
   * wins and the other request is aborted; it fails only when both have
   */
  private sendWithBackup(job: Job, lane: SourceLane, signal: AbortSignal) {
    type Answer = Awaited<ReturnType<FetchScheduler['send']>>
    return new Promise<Answer>((resolve, reject) => {
      const aborts: (() => void)[] = []
      let open = 0
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const settle = () => {
        settled = true
        clearTimeout(timer)
        for (const abort of aborts) abort()
      }
      const launch = (onData?: () => void) => {
        open++
        return this.send(job, signal, onData, abort => aborts.push(abort)).then((answer) => {
          if (settled) return
          settle()
          resolve(answer)
        }, (e) => {
          open--
          if (settled || open > 0) return
          settle()
          reject(e)
        })
      }
      const watch = () => {
        clearTimeout(timer)
        if (settled || aborts.length > 1) return
        timer = setTimeout(() => {
          if (lane.backups >= MAX_BACKUPS) return watch()
          lane.backups++
          if (job.tally) job.tally.requests++
          void launch().finally(() => {
            lane.backups--
          })
        }, BACKUP_AFTER_MS)
      }
      void launch(watch)
      watch()
    })
  }

  private async run(job: Job, lane: SourceLane, signal: AbortSignal): Promise<FetchOutcome> {
    const { url } = job
    let lastReason = ''
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (signal.aborted) throw new CancelledError()
      if (attempt > 1) {
        this.stats.retries++
        // Backoff, or longer while the source is paused by a 429 (Retry-After), which new requests wait for too
        const backoff = BACKOFF_BASE_MS * 2 ** (attempt - 2) * (0.5 + Math.random())
        await sleep(Math.max(backoff, lane.pausedUntil - Date.now()), signal)
      }
      // Waiting for a shared slot is not part of the request's timeout; a cancel ends the wait
      const release = await acquireSlot(lane.id, signal)
      let response: Response
      let bytes: ArrayBuffer | undefined
      const tRequest = performance.now()
      try {
        ;({ response, bytes } = await (job.backup ? this.sendWithBackup(job, lane, signal) : this.send(job, signal)))
      } catch (e) {
        if (signal.aborted) throw new CancelledError()
        this.stats.requestMs += performance.now() - tRequest
        lastReason = e instanceof Error && e.message === 'timeout' ? 'timeout' : 'network error'
        this.decrease(lane, tRequest)
        continue
      } finally {
        release()
      }

      if (bytes) {
        this.stats.requestMs += performance.now() - tRequest
        if (bytes.byteLength === 0) return { status: 'nodata', httpStatus: response.status }
        this.stats.bytes += bytes.byteLength
        this.increase(lane)
        return { status: 'ok', bytes, lastModified: response.headers.get('Last-Modified') ?? undefined }
      }

      const status = response.status
      if (status === 401 || status === 403) {
        throw new AuthError(status)
      }
      if (status === 429) {
        const retryAfter = Number(response.headers.get('Retry-After'))
        lane.pausedUntil = Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000)
        lastReason = 'rate limited (429)'
        this.decrease(lane, tRequest)
        continue
      }
      if (status >= 500) {
        lastReason = `server error (${status})`
        this.decrease(lane, tRequest)
        continue
      }
      // 404 and other 4xx: no data
      return { status: 'nodata', httpStatus: status }
    }
    console.warn(`Tile fetch failed after ${MAX_ATTEMPTS} attempts: ${maskUrl(url)} (${lastReason})`)
    return { status: 'transient', reason: lastReason }
  }

  // AIMD: +1 after `concurrency` consecutive successes, halve on errors
  private increase(lane: SourceLane) {
    lane.successStreak++
    if (lane.successStreak >= lane.concurrency && lane.concurrency < lane.max) {
      lane.concurrency++
      lane.successStreak = 0
    }
  }

  // Requests that failed together halve it once: those sent before the last decrease say nothing about the new value
  private decrease(lane: SourceLane, sentAt: number) {
    lane.successStreak = 0
    if (sentAt < lane.decreasedAt) return
    lane.decreasedAt = performance.now()
    lane.concurrency = Math.max(1, Math.floor(lane.concurrency / 2))
  }
}

/** A signal that aborts when `parent` aborts or after `ms` (AbortSignal.any is not available on older Safari) */
export const withTimeout = (parent: AbortSignal, ms: number) => {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort()
  parent.addEventListener('abort', onAbort, { once: true })
  const start = () => setTimeout(() => {
    timedOut = true
    controller.abort()
  }, ms)
  let id = start()
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    abort: onAbort,
    /** Count `ms` from now on */
    restart: () => {
      clearTimeout(id)
      id = start()
    },
    dispose: () => {
      clearTimeout(id)
      parent.removeEventListener('abort', onAbort)
    },
  }
}

/**
 * The body of a range request (`onData` is called with every piece): as it is for a 206; for a 200 (the server ignored the range and sends the whole file,
 * e.g. a regional PMTiles file of tens of GB) only up to the range's end is read, then the stream is cancelled.
 * Empty (no data) when the range starts farther in than MAX_RANGE_SKIP_BYTES: asking again would not help
 */
const readRange = async (response: Response, range: string, onData: () => void): Promise<ArrayBuffer> => {
  const m = /^bytes=(\d+)-(\d+)$/.exec(range)
  if (!m || !response.body) throw new Error(`Unsupported range: ${range}`)
  // Where the range starts in the body
  const start = response.status === 206 ? 0 : Number(m[1])
  if (start > MAX_RANGE_SKIP_BYTES) {
    void response.body.cancel().catch(() => {})
    return new ArrayBuffer(0)
  }
  const end = start + Number(m[2]) + 1 - Number(m[1])
  const out = new Uint8Array(end)
  let filled = 0
  const reader = response.body.getReader()
  try {
    while (filled < end) {
      const { done, value } = await reader.read()
      if (done) break
      onData()
      const n = Math.min(value.length, end - filled)
      out.set(value.subarray(0, n), filled)
      filled += n
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
  return start === 0 && filled === end ? out.buffer : out.slice(Math.min(start, filled), filled).buffer
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError())
    const id = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(id)
      reject(new CancelledError())
    }, { once: true })
  })
