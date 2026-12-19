// The area center and rotation from the page URL: ?loc=<lng>_<lat>_<rotation>, e.g. ?loc=139.15_35.28_30 (without a
// rotation: 0). They go over the last project; everything else (preset, size, sources, pipeline…) stays as the user has
// it (user decision 2026-12-20). Nothing is fetched until Preview

import { areaInRange } from '~/utils/const'
import type { Area } from '~/types/area'

const NAME = 'loc'

/** NaN for an empty or missing part too */
const numberOf = (text: string | undefined) => {
  const v = text?.trim() ? Number(text) : NaN
  return Number.isFinite(v) ? v : NaN
}

/** Call once, after the last project is loaded and before the map is made. Nothing without a longitude and a latitude */
export const applyUrlArea = () => {
  const parts = new URLSearchParams(window.location.search).get(NAME)?.split('_') ?? []
  const [lng, lat, rotation] = [numberOf(parts[0]), numberOf(parts[1]), numberOf(parts[2])]
  if (Number.isNaN(lng) || Number.isNaN(lat)) return
  const area = useArea()
  const inRange = areaInRange({ ...area, lng, lat })
  area.lng = inRange.lng
  area.lat = inRange.lat
  area.angle = wrapAngle(rotation || 0) // NaN: none given
}

/** The link to a center and rotation, as precise as the header shows them; no rotation: left out */
export const areaUrl = ({ lng, lat, angle }: Pick<Area, 'lng' | 'lat' | 'angle'>) => {
  const rotation = Number(wrapAngle(angle).toFixed(2))
  const parts = [Number(lng.toFixed(5)), Number(lat.toFixed(5)), ...(rotation ? [rotation] : [])]
  return `${window.location.origin}${window.location.pathname}?${NAME}=${parts.join('_')}`
}

/**
 * Take it out of the address bar, so that a reload keeps the area as it was moved since. Call once the app is mounted:
 * Nuxt's router puts the first URL back while the app starts
 */
export const clearUrlArea = () => {
  const url = new URL(window.location.href)
  if (!url.searchParams.has(NAME)) return
  url.searchParams.delete(NAME)
  window.history.replaceState(window.history.state, '', url)
}
