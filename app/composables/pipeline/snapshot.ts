// The pipeline as one value (ADR 0014): part of the project, read and replaced by the project file (useProject) and the
// last project in localStorage (composables/project/lastProject.ts).

import { EFFECT_DEFAULTS } from '~/core/effects/params'
import { EROSION_DEFAULTS } from '~/core/effects/erosion'
import type { ProjectPipeline } from '~/core/project/projectFile'
import { correction, defaultCorrection, defaultWaterOptions, defaultWaterStage, effects, erosion, lastRange, pipelineVersion, selectedPoints, water, waterStage } from './state'
import { clone } from '~/utils/clone'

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

/** What a change of the pipeline is watched by (the last project's auto-save) */
export const pipelineSources = [effects, erosion, waterStage, water, correction, lastRange] as const
