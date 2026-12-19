// Screen parts shared by components and composables

export type TabId = 'map' | 'modify' | 'download' | 'history' | 'settings'

export interface PlaceResult {
  id: string
  /** Main name, e.g. "Tokyo" */
  name: string
  /** Full name with the region and country */
  fullName: string
  /** [lng, lat] */
  center: [number, number]
}

export type OptionItem = {
  type?: 'header' | 'divide'
  value?: string | number
  label?: string
  /** Listed but not selectable (e.g. a source whose key is missing) */
  disabled?: boolean
}
