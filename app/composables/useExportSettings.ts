// Download tab choices of the project (user decision 2026-12-07): the heightmap format, the map image choices and the
// OSM paths switch. Saved in localStorage as part of the last project (its own key, as the pipeline) and in the
// project file; the project's import sets them, its reset (Modify only) does not

import { defaultExports, parseExports, type ProjectExports } from '~/core/project/projectFile'

const STORAGE_KEY = 'terraining-v3-export'
const SAVE_DELAY_MS = 300

const load = (): ProjectExports => {
  if (!import.meta.client) return defaultExports()
  try {
    return parseExports(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'))
  } catch {
    return defaultExports()
  }
}

const state = reactive<ProjectExports>(load())

if (import.meta.client) {
  let timer: ReturnType<typeof setTimeout> | undefined
  watch(state, () => {
    clearTimeout(timer)
    timer = setTimeout(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(state)), SAVE_DELAY_MS)
  }, { deep: true })
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

export const useExportSettings = () => ({
  heightmap: state.heightmap,
  mapImage: state.mapImage,
  osm: state.osm,
  exportsState: (): ProjectExports => clone(state),
  applyExports: (e: ProjectExports) => {
    Object.assign(state.heightmap, e.heightmap)
    Object.assign(state.mapImage, e.mapImage)
    Object.assign(state.osm, e.osm)
  },
})
