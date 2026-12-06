// Ver3 UI: the four independent tabs (ADR 0008). Moving between them never fetches or applies anything.

export type Phase = 'map' | 'modify' | 'download' | 'settings'

/** What the stage shows: the map (Map tab) or the preview (Modify and Download tabs) */
export type StageKind = 'map' | 'preview'

const phase = ref<Phase>('map')
/** Settings keeps the stage of the tab it was opened from */
const lastStage = ref<StageKind>('map')

const stageOf = (p: Phase): StageKind | undefined => {
  if (p === 'map') return 'map'
  if (p === 'modify' || p === 'download') return 'preview'
  return undefined
}

export const useV3Phase = () => {
  const setPhase = (p: Phase) => {
    phase.value = p
    const s = stageOf(p)
    if (s) lastStage.value = s
  }
  return {
    phase: readonly(phase),
    stage: readonly(lastStage),
    setPhase,
  }
}
