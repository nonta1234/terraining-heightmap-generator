// Download tab choices of the project (user decision 2026-12-07): the heightmap format, the map image choices and the
// OSM paths switch. Saved with the rest of the project (the last project and the project file); the project's import
// sets them, its reset (Modify only) does not

import { defaultExports } from '~/core/project/projectFile'
import { clone } from '~/utils/clone'
import type { ProjectExports } from '~/types/project'

const state = reactive<ProjectExports>(defaultExports())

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
