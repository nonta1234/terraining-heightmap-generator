// Ver3 app settings (ADR 0014 §2, structure.md §3.1): preferences of this browser, not of a project. Saved in
// localStorage under their own key, checked with zod and merged over the defaults, so a missing or unknown key never
// breaks the start. The API keys are not here: they stay in the Ver2 settings (accessTokenMT / accessToken), which both
// UIs share.
// Display preferences (colors) and the OSM source come with the Display / OSM sections

import { z } from 'zod'
import { GBS_DEFAULTS, GBS_LIMITS, type GbsParams } from '~/core/proxy/gbs'

const STORAGE_KEY = 'terraining-v3-app'

/** Preview resolutions (px, ADR 0015 §5; 4096 is not offered, user decision 2026-12-07) */
export const PREVIEW_RESOLUTIONS = [512, 1024, 2048] as const
export type PreviewResolution = typeof PREVIEW_RESOLUTIONS[number]

const pct = z.number().int().min(0).max(100)
const schema = z.object({
  /** undefined: the device default (phones and tablets 1024, desktop 2048) */
  previewResolution: z.union([z.literal(512), z.literal(1024), z.literal(2048)]).optional(),
  oversampling: z.object({
    steps: z.number().int().min(0).max(GBS_LIMITS.steps),
    margin: pct,
    enhance: pct,
    damping: pct,
  }),
})
type AppSettings = z.infer<typeof schema>

const defaults = (): AppSettings => ({ previewResolution: undefined, oversampling: { ...GBS_DEFAULTS } })

/** Saved values over the defaults; each top-level key is kept only if it is valid */
const load = (): AppSettings => {
  const base = defaults()
  if (!import.meta.client) return base
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>
    const shape = schema.shape
    for (const key of Object.keys(shape) as (keyof AppSettings)[]) {
      const r = shape[key].safeParse(raw[key])
      if (r.success && r.data !== undefined) (base as Record<string, unknown>)[key] = r.data
    }
  } catch {
    // Broken JSON: start from the defaults
  }
  return base
}

const state = reactive<AppSettings>(load())
if (import.meta.client) {
  watch(state, v => localStorage.setItem(STORAGE_KEY, JSON.stringify(v)), { deep: true })
}

export const useAppSettings = () => {
  const isMobileOrTablet = useMobileOrTablet()
  /** The resolution in use: the chosen one or the device default */
  const previewResolution = computed<PreviewResolution>({
    get: () => state.previewResolution ?? (isMobileOrTablet() ? 1024 : 2048),
    set: (v) => {
      state.previewResolution = v
    },
  })
  const oversampling = state.oversampling as GbsParams
  /** Margin, enhance and damping back to the defaults; the steps stay (like the stage resets) */
  const resetOversampling = () => {
    const { margin, enhance, damping } = GBS_DEFAULTS
    Object.assign(state.oversampling, { margin, enhance, damping })
  }
  return { previewResolution, oversampling, resetOversampling }
}
