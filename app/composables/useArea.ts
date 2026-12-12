// The project's area and height conversion (ADR 0022): module state, loaded and saved with the rest of the project as
// the last project (composables/project/lastProject.ts). Plain reactive objects, so the map code outside components can
// use them too

import type { Area, HeightConversion } from '~/types/types'
import { defaultArea, defaultHeightConversion } from '~/utils/const'

const area = reactive<Area>(defaultArea())
const heightConversion = reactive<HeightConversion>(defaultHeightConversion())

/** Center, size, rotation, preset, resolution, DEM source and Bathymetry (the Map tab) */
export const useArea = () => area
/** Height conversion (the Download tab; the preset sets the elevation scale) */
export const useHeightConversion = () => heightConversion
