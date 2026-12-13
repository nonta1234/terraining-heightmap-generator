/**
 * Hourly tile limit of the keyless sources of small providers (Mapterhorn, OpenFreeMap; ADR 0023, user decision
 * 2026-12-13). The DLs and the OpenFreeMap map images of this browser (all tabs) note what they take from each such source; a DL whose estimate
 * would bring the last hour's total over the source's hourlyTileLimit is refused. A DL notes its estimate when it
 * starts (an upper bound: a failed or cancelled DL keeps it) and its real request count when it ends.
 * Previews are not counted
 */
import type { TileEstimate } from './estimate'

const STORAGE_KEY = 'terraining-keyless-usage'
const HOUR_MS = 60 * 60 * 1000

/** Per source id: [start time (ms), tiles] of each DL within the last hour */
type Usage = Record<string, [number, number][]>

const read = (now: number): Usage => {
  const out: Usage = {}
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown
    if (!v || typeof v !== 'object') return out
    for (const [id, list] of Object.entries(v as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue
      const kept = list.filter((e): e is [number, number] =>
        Array.isArray(e) && Number.isFinite(e[0]) && Number.isFinite(e[1]) && now - e[0] < HOUR_MS && e[0] <= now)
      if (kept.length) out[id] = kept
    }
  } catch {
    // Unreadable: start over
  }
  return out
}

const write = (usage: Usage) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(usage))
  } catch {
    // Storage full or blocked: this DL goes uncounted
  }
}

/** A source the DL may not use now */
export interface QuotaRefusal {
  id: string
  label: string
  /** Tiles the DL would take (estimate), taken in the last hour, and the limit */
  need: number
  used: number
  limit: number
  /** Minutes until the DL would fit; null: the DL alone is over the limit */
  waitMinutes: number | null
}

/** The first limited source the DL would bring over its limit, or null */
export const checkKeylessQuota = (estimates: TileEstimate[], now = Date.now()): QuotaRefusal | null => {
  const usage = read(now)
  for (const e of estimates) {
    if (!e.hourlyLimit || e.tiles === 0) continue
    const list = [...(usage[e.id] ?? [])].sort((a, b) => a[0] - b[0])
    const used = list.reduce((s, [, n]) => s + n, 0)
    if (used + e.tiles <= e.hourlyLimit) continue
    let waitMinutes: number | null = null
    if (e.tiles <= e.hourlyLimit) {
      // The oldest DLs leave the hour one by one
      let left = used
      for (const [t, n] of list) {
        left -= n
        if (left + e.tiles <= e.hourlyLimit) {
          waitMinutes = Math.max(1, Math.ceil((t + HOUR_MS - now) / 60000))
          break
        }
      }
    }
    return { id: e.id, label: e.label, need: e.tiles, used, limit: e.hourlyLimit, waitMinutes }
  }
  return null
}

const count = (n: number) => n.toLocaleString('en-US')
/** User-facing text for a refusal; `instead`: the way round it (a keyed source), lower case, no period */
export const describeQuotaRefusal = (r: QuotaRefusal, instead: string) => {
  const head = `To spare ${r.label}, downloads without a key take at most ${count(r.limit)} of its tiles an hour.`
  return r.waitMinutes === null
    ? `${head} This download needs about ${count(r.need)}: ${instead}.`
    : `${head} This download needs about ${count(r.need)}, and ${count(r.used)} were taken in the last hour. Try again in ${r.waitMinutes} min, or ${instead}.`
}

/** Note a DL's estimate for its limited sources at its start; returns its start time (for settleKeylessUsage) */
export const noteKeylessUsage = (estimates: TileEstimate[], now = Date.now()): number => {
  const usage = read(now)
  for (const e of estimates) {
    if (!e.hourlyLimit || e.tiles === 0) continue
    usage[e.id] = [...(usage[e.id] ?? []), [now, e.tiles]]
  }
  write(usage)
  return now
}

/**
 * Replace a finished DL's estimates with its real request counts (scheduler tally per lane: the source's own lane and
 * its regional headers, `<id>-region`)
 */
export const settleKeylessUsage = (estimates: TileEstimate[], started: number, requests: Record<string, { requests: number }>) => {
  const usage = read(Date.now())
  for (const e of estimates) {
    if (!e.hourlyLimit) continue
    const real = (requests[e.id]?.requests ?? 0) + (requests[`${e.id}-region`]?.requests ?? 0)
    const list = (usage[e.id] ?? []).filter(([t]) => t !== started)
    usage[e.id] = real > 0 ? [...list, [started, real]] : list
  }
  write(usage)
}
