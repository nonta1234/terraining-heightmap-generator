import { settingsSchema, type Settings } from '~/types/types'

/** Known keys with a valid value; an unknown key or a value of the wrong type (old or broken storage) takes the default */
function filterSettings(raw: unknown): Partial<Settings> {
  const filtered: Record<string, unknown> = {}
  if (!raw || typeof raw !== 'object') return filtered
  const shape = settingsSchema.shape as Record<string, { safeParse: (v: unknown) => { success: boolean, data?: unknown } }>
  for (const [key, value] of Object.entries(raw)) {
    const r = shape[key]?.safeParse(value)
    if (r?.success) filtered[key] = r.data
  }
  return filtered as Partial<Settings>
}

const defineSettings = () => {
  const store: Settings = JSON.parse(localStorage.getItem('map-settings')!) || {}
  const filteredStore = filterSettings(store)
  const mergedStore = structuredClone({ ...initialValue, ...filteredStore })
  return mergedStore
}

const resetSettings = () => {
  const store: Settings = structuredClone(initialValue)
  return store
}

export default defineNuxtPlugin(() => {
  return {
    provide: {
      defineSettings,
      resetSettings,
    },
  }
})
