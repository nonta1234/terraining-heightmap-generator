// The four independent tabs (ADR 0008). Moving between them never fetches or applies anything.

export type TabId = 'map' | 'modify' | 'download' | 'settings'

/** What the viewport shows: the map (Map tab) or the preview (Modify and Download tabs) */
export type ViewportKind = 'map' | 'preview'

const tab = ref<TabId>('map')
/** Settings keeps the viewport of the tab it was opened from */
const lastViewport = ref<ViewportKind>('map')

const viewportOf = (t: TabId): ViewportKind | undefined => {
  if (t === 'map') return 'map'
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
