// Place search for the header: the MapTiler Geocoding API with the user's MapTiler key, else the Mapbox Search Box API
// with the site's own token (user decision 2026-12-29: Mapbox's Geocoding API has no mountains or lakes).
// One request per search (the UI searches on Enter, not on each keystroke): the site's free quota is shared by everyone.
// Never log the request URL: it carries the key

import type { PlaceResult } from '~/types/ui'

export class PlaceSearchError extends Error {
  constructor(public readonly kind: 'refused' | 'limit' | 'network', message: string) {
    super(message)
  }
}

export interface PlaceSearchKeys {
  /** The user's MapTiler key, if any */
  maptiler: string | undefined
  /** The site's Mapbox token */
  siteMapbox: string | undefined
}

interface MaptilerFeature {
  id: string
  text?: string
  place_name?: string
  center: [number, number]
}

interface MapboxFeature {
  geometry: { coordinates: [number, number] }
  properties: { mapbox_id: string, name: string, place_formatted?: string }
}

const RESULT_LIMIT = '5'
/** Longest text the Search Box API takes */
const MAPBOX_QUERY_MAX = 256

const request = async (url: string, signal?: AbortSignal): Promise<Response> => {
  try {
    return await fetch(url, { signal })
  }
  catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new PlaceSearchError('network', 'Could not reach the place search. Check the connection.')
  }
}

const searchMaptiler = async (query: string, key: string, signal?: AbortSignal): Promise<PlaceResult[]> => {
  const params = new URLSearchParams({
    key,
    limit: RESULT_LIMIT,
    // Searched on Enter with the whole text: match it as typed, not as the start of a longer word
    autocomplete: 'false',
    // Names in the browser's language when MapTiler has them
    language: navigator.language.split('-')[0] || 'en',
  })
  const res = await request(`https://api.maptiler.com/geocoding/${encodeURIComponent(query)}.json?${params}`, signal)
  if (res.status === 401 || res.status === 403) throw new PlaceSearchError('refused', 'The MapTiler API key was refused.')
  if (!res.ok) throw new PlaceSearchError('network', `Place search failed (${res.status}).`)
  const data = await res.json() as { features?: MaptilerFeature[] }
  return (data.features ?? []).map(f => ({
    id: f.id,
    name: f.text ?? f.place_name ?? '',
    fullName: f.place_name ?? f.text ?? '',
    center: f.center,
  }))
}

const searchMapbox = async (query: string, token: string | undefined, signal?: AbortSignal): Promise<PlaceResult[]> => {
  const unavailable = () => new PlaceSearchError('refused', 'Place search is not available now. A MapTiler API key in Settings also searches places.')
  if (!token) throw unavailable()
  const params = new URLSearchParams({
    q: query.slice(0, MAPBOX_QUERY_MAX),
    access_token: token,
    limit: RESULT_LIMIT,
    // Always English, whatever the browser's language: it also changes the ranking, and a trial of 20 places (some typed in
    // Japanese) had the right one first with English
    language: 'en',
  })
  const res = await request(`https://api.mapbox.com/search/searchbox/v1/forward?${params}`, signal)
  if (res.status === 401 || res.status === 403) throw unavailable()
  if (res.status === 429) throw new PlaceSearchError('limit', 'Too many place searches on this site now. Try again later, or set a MapTiler API key in Settings.')
  if (!res.ok) throw new PlaceSearchError('network', `Place search failed (${res.status}).`)
  const data = await res.json() as { features?: MapboxFeature[] }
  return (data.features ?? []).map(({ geometry, properties: p }) => ({
    id: p.mapbox_id,
    name: p.name,
    fullName: p.place_formatted ? `${p.name}, ${p.place_formatted}` : p.name,
    center: [geometry.coordinates[0], geometry.coordinates[1]],
  }))
}

export const searchPlaces = (query: string, keys: PlaceSearchKeys, signal?: AbortSignal): Promise<PlaceResult[]> =>
  keys.maptiler ? searchMaptiler(query, keys.maptiler, signal) : searchMapbox(query, keys.siteMapbox, signal)
