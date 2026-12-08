// Ver3 app settings (ADR 0014 §2, structure.md §3.1): preferences of this browser, not of a project. Saved in
// localStorage under their own key, checked with zod and merged over the defaults, so a missing or unknown key never
// breaks the start. The API keys are not here: they stay in the Ver2 settings (accessTokenMT / accessToken), which both
// UIs share.
// Display: the land colors of the color mode (the toolbar's grayscale stays fixed) and the water color (ADR 0008).
// OSM: the Overpass endpoint (empty: the public instances, ADR 0016)
// Download: the PNG compression (lossless either way: Fast is several times quicker, Best makes smaller files)

import { z } from 'zod'
import { GBS_DEFAULTS, GBS_LIMITS, type GbsParams } from '~/core/proxy/gbs'
import { COLOR_PRESETS, WATER_DEFAULT } from '~/core/preview/colors'

const STORAGE_KEY = 'terraining-v3-app'

/** PNG compression of the heightmap download (the pixels are the same, only the file size and the time differ) */
export const PNG_COMPRESSIONS = ['fast', 'best'] as const

/**
 * Preview resolutions (px, ADR 0015 §5). 4096 is desktop only (user decision 2026-12-09): offered when the GPU
 * takes textures larger than 4096 px, since the texture side is the resolution plus the padding on both sides
 */
export const PREVIEW_RESOLUTIONS = [512, 1024, 2048, 4096] as const
export type PreviewResolution = typeof PREVIEW_RESOLUTIONS[number]
const LARGE_PREVIEW = 4096

let maxTextureSize: number | undefined
/** WebGL2 MAX_TEXTURE_SIZE of this device (0 without WebGL2), read once */
const getMaxTextureSize = () => {
  if (maxTextureSize === undefined) {
    maxTextureSize = 0
    if (import.meta.client) {
      const gl = document.createElement('canvas').getContext('webgl2')
      if (gl) {
        maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      }
    }
  }
  return maxTextureSize
}

const pct = z.number().int().min(0).max(100)
const hex = z.string().regex(/^#[0-9a-f]{6}$/i)

/** A color stop: position in % of the color range (lowest to highest), user decision 2026-12-07 */
export interface ColorStop {
  at: number
  color: string
}
/** At least 2 stops (the ramp needs both ends) */
export const MIN_STOPS = 2
export const MAX_STOPS = 16
const stopsSchema = z.array(z.object({ at: pct, color: hex })).min(MIN_STOPS).max(MAX_STOPS)

/** Land colors of the color mode: Hypsometric (the only preset, user decision 2026-12-07) */
export const defaultLandStops = (): ColorStop[] => COLOR_PRESETS.hypsometric.map(([p, color]) => ({ at: Math.round(p * 100), color }))
export const defaultWater = () => ({ color: WATER_DEFAULT.color as string, opacity: Math.round(WATER_DEFAULT.opacity * 100) })
const schema = z.object({
  /** undefined: the device default (phones and tablets 1024, desktop 2048); 4096 only where offered */
  previewResolution: z.union([z.literal(512), z.literal(1024), z.literal(2048), z.literal(4096)]).optional(),
  oversampling: z.object({
    steps: z.number().int().min(0).max(GBS_LIMITS.steps),
    margin: pct,
    enhance: pct,
    damping: pct,
  }),
  display: z.object({
    landStops: stopsSchema,
    waterColor: hex,
    /** % */
    waterOpacity: pct,
  }),
  osm: z.object({
    /** Overpass interpreter URL; empty: overpass-api.de, then overpass.private.coffee */
    overpassUrl: z.string().max(2000),
  }),
  download: z.object({
    pngCompression: z.enum(PNG_COMPRESSIONS),
  }),
})
type AppSettings = z.infer<typeof schema>

const defaultDisplay = (): AppSettings['display'] => {
  const w = defaultWater()
  return { landStops: defaultLandStops(), waterColor: w.color, waterOpacity: w.opacity }
}
const defaults = (): AppSettings => ({ previewResolution: undefined, oversampling: { ...GBS_DEFAULTS }, display: defaultDisplay(), osm: { overpassUrl: '' }, download: { pngCompression: 'best' } })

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
  /** 4096 only on desktop with textures larger than 4096 px */
  const allowsLargePreview = () => !isMobileOrTablet() && getMaxTextureSize() > LARGE_PREVIEW
  /** Resolutions offered on this device */
  const previewResolutions = computed(() => PREVIEW_RESOLUTIONS.filter(r => r < LARGE_PREVIEW || allowsLargePreview()))
  /** The resolution in use: the chosen one (4096 falls back to 2048 where it is not offered) or the device default */
  const previewResolution = computed<PreviewResolution>({
    get: () => {
      const v = state.previewResolution ?? (isMobileOrTablet() ? 1024 : 2048)
      return v >= LARGE_PREVIEW && !allowsLargePreview() ? 2048 : v
    },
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
  const display = state.display
  const resetLandColors = () => {
    display.landStops = defaultLandStops()
  }
  const resetWater = () => {
    const w = defaultWater()
    display.waterColor = w.color
    display.waterOpacity = w.opacity
  }
  return { previewResolution, previewResolutions, oversampling, resetOversampling, display, resetLandColors, resetWater, osm: state.osm, download: state.download }
}
