// The list of a terrain source's regional max zooms (core/fetch/regionIndex.ts), so the Map tab can tell the zooms of an
// area before its Preview (user decision 2026-12-29). Asked once per page, and only when `needed`; after a failure
// again the next time it is needed

import { fetchRegionIndex } from '~/core/fetch/regionIndex'
import { getSource } from '~/core/sources/definitions'
import type { RegionZooms } from '~/types/fetch'
import type { DemSource } from '~/types/sources'

const lists = shallowReactive(new Map<DemSource, RegionZooms>())
const loading = new Set<DemSource>()

const load = async (id: DemSource) => {
  const { regional } = getSource(id)
  if (!regional || lists.has(id) || loading.has(id)) return
  loading.add(id)
  const zooms = await fetchRegionIndex(regional)
  loading.delete(id)
  if (zooms) lists.set(id, zooms)
}

/** `needed`: the source to ask for, or undefined when its regional zooms do not matter */
export const useRegionIndex = (needed: () => DemSource | undefined) => {
  watch(needed, id => id && void load(id), { immediate: true })
  /** The list, once it is there */
  return (id: DemSource) => lists.get(id)
}
