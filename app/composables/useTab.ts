// The five independent tabs (ADR 0008). Moving between them never fetches or applies anything.

import type { TabId } from '~/types/ui'

/** What the viewport shows: the map (Map and History tabs) or the preview (Modify and Download tabs) */
type ViewportKind = 'map' | 'preview'

const tab = ref<TabId>('map')
/** Settings keeps the viewport of the tab it was opened from */
const lastViewport = ref<ViewportKind>('map')

const viewportOf = (t: TabId): ViewportKind | undefined => {
  if (t === 'map' || t === 'history') return 'map'
  if (t === 'modify' || t === 'download') return 'preview'
  return undefined
}

export const useTab = () => {
  const setTab = (t: TabId) => {
    tab.value = t
    const v = viewportOf(t)
    if (v) lastViewport.value = v
  }
  return {
    tab: readonly(tab),
    viewport: readonly(lastViewport),
    setTab,
  }
}
