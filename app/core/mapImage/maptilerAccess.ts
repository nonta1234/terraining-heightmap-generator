// Whether a MapTiler key can use the static maps API (paid plans) or only the tiles (free plan: the static API answers
// 403), user decision 2026-12-07. Found by one 1 × 1 px static image, kept per key in localStorage under a hash of the
// key (never the key itself), so a key is checked once

import type { MapTilerAccess } from '~/types/mapImage'

const STORAGE_KEY = 'terraining-maptiler-access'
const PROBE_URL = 'https://api.maptiler.com/maps/streets-v4/static/0,0,0/1x1.png'

const hashOf = async (key: string) => {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))
  return Array.from(bytes.slice(0, 12), b => b.toString(16).padStart(2, '0')).join('')
}

const readCache = (): Record<string, MapTilerAccess> => {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown
    return v && typeof v === 'object' ? v as Record<string, MapTilerAccess> : {}
  } catch {
    return {}
  }
}

/** The answer for a key; a network error or another status throws (not kept, checked again next time) */
export const maptilerAccess = async (key: string, signal?: AbortSignal): Promise<MapTilerAccess> => {
  const hash = await hashOf(key)
  const cached = readCache()[hash]
  if (cached === 'static' || cached === 'tiles') return cached
  const res = await fetch(`${PROBE_URL}?key=${encodeURIComponent(key)}&attribution=false`, { signal })
  let access: MapTilerAccess
  if (res.ok) access = 'static'
  else if (res.status === 403) access = 'tiles'
  else throw new Error(`MapTiler returned HTTP ${res.status}`)
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readCache(), [hash]: access }))
  return access
}

/** Check the key again next time (after a change of plan) */
export const forgetMaptilerAccess = async (key: string) => {
  const hash = await hashOf(key)
  const { [hash]: _, ...rest } = readCache()
  localStorage.setItem(STORAGE_KEY, JSON.stringify(rest))
}
