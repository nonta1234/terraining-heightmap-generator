// The pipeline as one value (ADR 0014): read and replaced by the project file (useProject), and saved as the last
// project in localStorage shortly after each change. The area is not part of it (it is in the map settings).

import { EFFECT_DEFAULTS } from '~/core/effects/params'
import { EROSION_DEFAULTS } from '~/core/effects/erosion'
import { parsePipeline, pipelineFromVer2, type ProjectPipeline } from '~/core/project/projectFile'
import { clone, correction, defaultCorrection, defaultWaterOptions, defaultWaterStage, effects, erosion, lastRange, pipelineVersion, selectedPoints, water, waterStage } from './state'

const PIPELINE_STORAGE_KEY = 'terraining-project'
const SAVE_DELAY_MS = 300

export const defaultPipeline = (): ProjectPipeline => ({
  effects: clone(EFFECT_DEFAULTS),
  erosion: { ...EROSION_DEFAULTS },
  waterStage: defaultWaterStage(),
  water: defaultWaterOptions(),
  correction: defaultCorrection(),
})
/** The current settings of every stage and the range the depth points belong to */
export const pipelineState = (): ProjectPipeline => clone({
  effects,
  erosion,
  waterStage,
  water,
  correction,
  pointsRange: lastRange.value,
})
/** Replace every stage's settings (a loaded project) */
export const applyPipeline = (p: ProjectPipeline) => {
  const v = clone(p)
  Object.assign(effects.blur, v.effects.blur)
  Object.assign(effects.sharpen, v.effects.sharpen)
  Object.assign(effects.noise, v.effects.noise)
  Object.assign(erosion, v.erosion)
  Object.assign(waterStage, v.waterStage)
  Object.assign(water, v.water)
  Object.assign(correction, v.correction)
  lastRange.value = v.pointsRange
  selectedPoints.value = []
  pipelineVersion.value++
}
/** Project reset (user decision 2026-12-07): every stage back to the defaults, switches included; the area stays */
export const resetPipeline = () => applyPipeline({ ...defaultPipeline(), pointsRange: lastRange.value })

// The last project: loaded at the start, saved shortly after each change
if (import.meta.client) {
  try {
    const raw = localStorage.getItem(PIPELINE_STORAGE_KEY)
    if (raw) {
      applyPipeline(parsePipeline(JSON.parse(raw), defaultPipeline()))
    } else {
      // First start: carry over the Ver2 water values and depth points, saved at once so it happens once
      const ver2 = localStorage.getItem('map-settings')
      if (ver2) {
        applyPipeline(pipelineFromVer2(JSON.parse(ver2), defaultPipeline()))
        localStorage.setItem(PIPELINE_STORAGE_KEY, JSON.stringify(pipelineState()))
      }
    }
  } catch {
    // Broken JSON: keep the defaults
  }
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  watch([effects, erosion, waterStage, water, correction, lastRange], () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => localStorage.setItem(PIPELINE_STORAGE_KEY, JSON.stringify(pipelineState())), SAVE_DELAY_MS)
  }, { deep: true })
}
