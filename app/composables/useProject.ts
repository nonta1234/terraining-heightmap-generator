// Project of the Settings tab (ADR 0014): export to `*.terraining.json`, import (project files and Ver2 settings files) and reset.
// Import replaces the area, the pipeline settings and the Download tab choices and fetches nothing (ADR 0014 §3): Preview fetches. Import and
// reset ask first, as there is no undo (user decision 2026-12-07). Reset puts the pipeline back to the defaults and
// keeps the area (user decision 2026-12-07)

import { defaultPipeline } from '~/composables/usePipelineStages'
import { parseProject, pickArea, PROJECT_FILE_SUFFIX, serializeProject } from '~/core/project/projectFile'

const message = ref<{ text: string, error: boolean }>()

/** Save dialog type: the plain .json extension (the suggested name keeps .terraining.json) */
const PROJECT_TYPE = { description: 'Terraining project', accept: { 'application/json': ['.json'] } }

export const useProject = () => {
  const mapbox = useMapbox()
  const st = usePipelineStages()
  const area = useAreaEdit()
  const ex = useExportSettings()

  const exportProject = async () => {
    message.value = undefined
    const json = serializeProject(pickArea(mapbox.value.settings), st.pipelineState(), ex.exportsState())
    try {
      if (await saveFile(`terraining${PROJECT_FILE_SUFFIX}`, new Blob([json], { type: 'application/json' }), PROJECT_TYPE)) {
        message.value = { text: 'Project exported.', error: false }
      }
    } catch (error) {
      message.value = { text: `Export failed: ${(error as Error).message}`, error: true }
    }
  }

  const importProject = async (file: File) => {
    message.value = undefined
    let raw: unknown
    try {
      raw = JSON.parse(await file.text())
    } catch {
      message.value = { text: 'The file is not JSON.', error: true }
      return
    }
    // Missing keys keep the current area and the default pipeline
    const r = parseProject(raw, { area: pickArea(mapbox.value.settings), pipeline: defaultPipeline(), exports: ex.exportsState() })
    if (!r.ok) {
      message.value = { text: r.error, error: true }
      return
    }
    if (!await confirmDialog({
      title: 'Load this project?',
      message: 'The current area, Modify settings and download choices are replaced.',
      confirmLabel: 'Load',
    })) return
    Object.assign(mapbox.value.settings, r.area)
    // The points belong to the loaded area unless the file says otherwise
    const pointsRange = r.pipeline.pointsRange ?? { lng: r.area.lng, lat: r.area.lat, sizeKm: r.area.size, angle: r.area.angle }
    st.applyPipeline({ ...r.pipeline, pointsRange })
    ex.applyExports(r.exports)
    area.applyArea()
    message.value = {
      text: r.from === 'ver2'
        ? 'Ver2 settings loaded: the area, the depth points and the water values. Press Preview to fetch.'
        : 'Project loaded. Press Preview to fetch.',
      error: false,
    }
  }

  const resetProject = async () => {
    message.value = undefined
    if (!await confirmDialog({
      title: 'Reset Modify settings?',
      message: 'Every Modify stage goes back to its defaults. The area stays.',
      confirmLabel: 'Reset',
    })) return
    st.resetPipeline()
    message.value = { text: 'Modify settings reset.', error: false }
  }

  return { exportProject, importProject, resetProject, message: readonly(message) }
}

