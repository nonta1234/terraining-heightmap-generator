// Project of the Settings tab (ADR 0014): export to `*.terraining.json`, import (Ver3 and Ver2 files) and reset.
// Import replaces the area and the pipeline settings and fetches nothing (ADR 0014 §3): Preview fetches. Import and
// reset ask first, as there is no undo (user decision 2026-12-07). Reset puts the pipeline back to the defaults and
// keeps the area (user decision 2026-12-07)

import { defaultPipeline } from '~/composables/usePipelineStages'
import { parseProject, pickArea, PROJECT_FILE_SUFFIX, serializeProject } from '~/core/project/projectFile'

const message = ref<{ text: string, error: boolean }>()

/** Chrome / Edge: the save dialog; Firefox / Safari: a download */
const saveFile = async (name: string, blob: Blob) => {
  const picker = (window as unknown as { showSaveFilePicker?: (o: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker
  if (!picker) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    // Later: Firefox starts the download after the click returns
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return true
  }
  try {
    const handle = await picker.call(window, { suggestedName: name, types: [{ description: 'Terraining project', accept: { 'application/json': [PROJECT_FILE_SUFFIX] } }] })
    const w = await handle.createWritable()
    await w.write(blob)
    await w.close()
    return true
  } catch (error) {
    if ((error as Error).name === 'AbortError') return false
    throw error
  }
}

export const useProject = () => {
  const mapbox = useMapbox()
  const st = usePipelineStages()
  const area = useAreaEdit()

  const exportProject = async () => {
    message.value = undefined
    const json = serializeProject(pickArea(mapbox.value.settings), st.pipelineState())
    try {
      if (await saveFile(`terraining${PROJECT_FILE_SUFFIX}`, new Blob([json], { type: 'application/json' }))) {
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
    const r = parseProject(raw, { area: pickArea(mapbox.value.settings), pipeline: defaultPipeline() })
    if (!r.ok) {
      message.value = { text: r.error, error: true }
      return
    }
    if (!confirm('Load this project? The current area and Modify settings are replaced.')) return
    Object.assign(mapbox.value.settings, r.area)
    // The points belong to the loaded area unless the file says otherwise
    const pointsRange = r.pipeline.pointsRange ?? { lng: r.area.lng, lat: r.area.lat, sizeKm: r.area.size, angle: r.area.angle }
    st.applyPipeline({ ...r.pipeline, pointsRange })
    area.applyArea()
    message.value = {
      text: r.from === 'ver2'
        ? 'Ver2 settings loaded: the area, the depth points and the water values. Press Preview to fetch.'
        : 'Project loaded. Press Preview to fetch.',
      error: false,
    }
  }

  const resetProject = () => {
    message.value = undefined
    if (!confirm('Reset every Modify stage to the defaults? The area stays.')) return
    st.resetPipeline()
    message.value = { text: 'Modify settings reset.', error: false }
  }

  return { exportProject, importProject, resetProject, message: readonly(message) }
}

