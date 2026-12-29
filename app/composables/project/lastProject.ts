// The last project (ADR 0014, ADR 0022): localStorage `terraining-project`, in the shape of the project file. Loaded at
// the start (plugins/storage.client.ts) and saved after each change of the area, the height conversion, the pipeline
// or the Download tab choices.
// An older schema (2 or later, the layout of ADR 0022) is converted like a file and saved again at once.
// First start (no schema 2+ value): the Ver2 `map-settings` is read once by the same conversion as a Ver2 file and the
// result saved at once; `map-settings` is never written. The values of Ver3 builds before ADR 0022 (a pipeline-only
// `terraining-project`, `terraining-export`) are not carried over (Ver3 was not released)

import { PROJECT_SCHEMA_VERSION, parseProject, serializeProject } from '~/core/project/projectFile'
import { autoSave, readStored } from '~/core/storage/persist'
import { applyPipeline, defaultPipeline, pipelineSources, pipelineState } from '~/composables/pipeline/snapshot'
import { areaHeightKm, defaultArea, defaultHeightConversion } from '~/utils/const'
import { clone } from '~/utils/clone'
import type { ProjectValue } from '~/types/project'

const STORAGE_KEY = 'terraining-project'
const OLD_EXPORT_KEY = 'terraining-export'

/** The current project as one value */
export const projectValue = (): ProjectValue => ({
  area: clone(useArea()),
  heightConversion: clone(useHeightConversion()),
  pipeline: pipelineState(),
  exports: useExportSettings().exportsState(),
})

/** Replace the whole project (a loaded file or the last project); the map is not touched (useAreaEdit.applyArea) */
export const applyProjectValue = (p: ProjectValue) => {
  Object.assign(useArea(), p.area)
  Object.assign(useHeightConversion(), p.heightConversion)
  // The points belong to the loaded area unless the value says otherwise
  const { lng, lat, sizeKm, angle } = p.area
  applyPipeline({ ...p.pipeline, pointsRange: p.pipeline.pointsRange ?? { lng, lat, sizeKm, heightKm: areaHeightKm(p.area), angle } })
  useExportSettings().applyExports(p.exports)
}

const defaults = (): ProjectValue => ({
  area: defaultArea(),
  heightConversion: defaultHeightConversion(),
  pipeline: defaultPipeline(),
  exports: useExportSettings().exportsState(),
})

/**
 * Load the last project (or carry the Ver2 settings over once) and save it after each change from now on.
 * oversamplingSteps: the app setting from before Fetch zoom and Upsampling (ADR 0029), which fetched that many zooms
 * lower and climbed back; carried over once, while the project has no such keys
 */
export const initLastProject = (ver2: unknown, oversamplingSteps: number) => {
  const stored = readStored(STORAGE_KEY)
  const version = !!stored && typeof stored === 'object' ? (stored as { schemaVersion?: unknown }).schemaVersion : undefined
  const current = version === PROJECT_SCHEMA_VERSION
  if (typeof version === 'number' && version >= 2 && version <= PROJECT_SCHEMA_VERSION) {
    const r = parseProject(stored, defaults())
    if (r.ok) applyProjectValue(r)
  } else {
    localStorage.removeItem(OLD_EXPORT_KEY)
    const r = ver2 === undefined ? undefined : parseProject(ver2, defaults())
    if (r?.ok) applyProjectValue(r)
  }
  const carry = oversamplingSteps > 0 && (stored as { area?: { upsamplingSteps?: unknown } } | undefined)?.area?.upsamplingSteps === undefined
  if (carry) Object.assign(useArea(), { fetchZoomOffset: -oversamplingSteps, upsamplingSteps: oversamplingSteps })
  const ex = useExportSettings()
  const { saveNow } = autoSave(
    STORAGE_KEY,
    () => JSON.parse(serializeProject(projectValue(), false)) as unknown,
    () => [useArea(), useHeightConversion(), ...pipelineSources, ex.heightmap, ex.mapImage, ex.osm],
  )
  // Written at once, so the carry-over happens only once; an old pipeline-only value is replaced as well
  if (!current || carry) saveNow()
}
