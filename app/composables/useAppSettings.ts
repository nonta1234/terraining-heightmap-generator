// App settings (ADR 0014 §2, structure.md §3.1): preferences of this browser, not of a project. Saved in
// localStorage under their own key, checked with zod and merged over the defaults, so a missing or unknown key never
// breaks the start (ADR 0022: loaded and auto-saved from plugins/storage.client.ts).
// API keys: Mapbox and MapTiler, never written to a project file. Map: the zoom of the map and its hillshade.
// Display: the land colors of the color mode (the toolbar's grayscale stays fixed) and the water color (ADR 0008).
// OSM: the Overpass endpoint (empty: the public instances, ADR 0016)
// Download: the PNG compression (lossless either way: Fast is several times quicker, Best makes smaller files)
// Cache for Mapterhorn: the terrain tiles of the DLs kept while the page is open (core/dl/archiveCache.ts)

import { z } from 'zod'
import { GBS_DEFAULTS } from '~/core/grid/gbs'
import { COLOR_PRESETS, WATER_DEFAULT } from '~/core/preview/colors'
import { autoSave, readStored } from '~/core/storage/persist'
import { UPSAMPLING_STEPS_MAX } from '~/types/grid'
import type { ColorStop } from '~/types/preview'

const STORAGE_KEY = 'terraining-app'

/** PNG compression of the heightmap download (the pixels are the same, only the file size and the time differ) */
const PNG_COMPRESSIONS = ['fast', 'best'] as const

/**
 * Preview resolutions (px, ADR 0015 §5). 4096 is desktop only (user decision 2026-12-09): offered when the GPU
 * takes textures larger than 4096 px, since the texture side is the resolution plus the padding on both sides
 */
const PREVIEW_RESOLUTIONS = [512, 1024, 2048, 4096] as const
type PreviewResolution = typeof PREVIEW_RESOLUTIONS[number]
const LARGE_PREVIEW = 4096

/** Cache for Mapterhorn (MB, 0: Off) */
export const MAPTERHORN_CACHE_SIZES = [0, 100, 200, 500] as const
type MapterhornCacheMb = typeof MAPTERHORN_CACHE_SIZES[number]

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

/** Color of the water: Auto (the default color, in the realistic colors with shallows by the latitude) or Fixed (waterColor everywhere) */
const WATER_COLOR_MODES = ['auto', 'fixed'] as const

/** At least 2 stops (the ramp needs both ends) */
export const MIN_STOPS = 2
export const MAX_STOPS = 16
const stopsSchema = z.array(z.object({ at: pct, color: hex })).min(MIN_STOPS).max(MAX_STOPS)

/** Land colors of the color mode: Hypsometric (the only preset, user decision 2026-12-07) */
const defaultLandStops = (): ColorStop[] => COLOR_PRESETS.hypsometric.map(([p, color]) => ({ at: Math.round(p * 100), color }))
const defaultWater = () => ({ mode: 'auto' as const, color: WATER_DEFAULT.color as string, opacity: Math.round(WATER_DEFAULT.opacity * 100), realisticOpacity: Math.round(WATER_DEFAULT.realisticOpacity * 100) })
const schema = z.object({
  apiKeys: z.object({ mapbox: z.string(), maptiler: z.string() }),
  map: z.object({ zoom: z.number(), hillshade: z.boolean() }),
  /** undefined: the device default (phones and tablets 1024, desktop 2048); 4096 only where offered */
  previewResolution: z.union([z.literal(512), z.literal(1024), z.literal(2048), z.literal(4096)]).optional(),
  /** Parameters of Upsampling (the key is its name before ADR 0029); its steps are the project's (areaSchema) */
  oversampling: z.object({
    margin: pct,
    enhance: pct,
    damping: pct,
  }),
  display: z.object({
    landStops: stopsSchema,
    waterColorMode: z.enum(WATER_COLOR_MODES),
    /** The color of Fixed */
    waterColor: hex,
    /** %, with grayscale and the land colors: the ground under the water shows */
    waterOpacity: pct,
    /** %, with the realistic colors */
    waterOpacityRealistic: pct,
  }),
  osm: z.object({
    /** Overpass interpreter URL; empty: overpass-api.de, then overpass.private.coffee */
    overpassUrl: z.string().max(2000),
  }),
  download: z.object({
    pngCompression: z.enum(PNG_COMPRESSIONS),
  }),
  /** undefined: the device default (phones and tablets Off, desktop 200) */
  mapterhornCacheMb: z.literal(MAPTERHORN_CACHE_SIZES).optional(),
})
type AppSettings = z.infer<typeof schema>

const defaultDisplay = (): AppSettings['display'] => {
  const w = defaultWater()
  return { landStops: defaultLandStops(), waterColorMode: w.mode, waterColor: w.color, waterOpacity: w.opacity, waterOpacityRealistic: w.realisticOpacity }
}
const defaults = (): AppSettings => ({ apiKeys: { mapbox: '', maptiler: '' }, map: { zoom: 10, hillshade: false }, previewResolution: undefined, oversampling: { ...GBS_DEFAULTS }, display: defaultDisplay(), osm: { overpassUrl: '' }, download: { pngCompression: 'best' }, mapterhornCacheMb: undefined })

const state = reactive<AppSettings>(defaults())

/** Ver2 `map-settings` keys of what is now an app setting (read once, ADR 0022 §5) */
const ver2Schema = z.object({ accessToken: z.string(), accessTokenMT: z.string(), zoom: z.number(), displayEffectArea: z.boolean() }).partial()

/**
 * Saved display from before Auto and Fixed, and before the opacity of the realistic colors: a color of the user's own
 * becomes Fixed, and an opacity of the user's own is taken for the realistic colors too
 */
const withWaterDefaults = (display: unknown) => {
  if (!display || typeof display !== 'object') return display
  const d = display as { waterColor?: unknown, waterOpacity?: unknown }
  const w = defaultWater()
  return {
    waterColorMode: d.waterColor === w.color ? 'auto' : 'fixed',
    waterOpacityRealistic: d.waterOpacity === w.opacity ? w.realisticOpacity : d.waterOpacity,
    ...d,
  }
}

/**
 * Saved values over the defaults (each top-level key kept only if it is valid), then saved after each change. Without
 * saved API keys (a first start, or a value from before ADR 0022), the keys, the zoom and the hillshade come from Ver2
 */
export const initAppSettings = (ver2: unknown) => {
  const raw = readStored(STORAGE_KEY)
  const saved = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  saved.display = withWaterDefaults(saved.display)
  const shape = schema.shape
  for (const key of Object.keys(shape) as (keyof AppSettings)[]) {
    const r = shape[key].safeParse(saved[key])
    if (r.success && r.data !== undefined) (state as Record<string, unknown>)[key] = r.data
  }
  const carry = !('apiKeys' in saved)
  if (carry) {
    const v = ver2Schema.safeParse(ver2)
    if (v.success) {
      state.apiKeys.mapbox = v.data.accessToken ?? ''
      state.apiKeys.maptiler = v.data.accessTokenMT ?? ''
      if (v.data.zoom !== undefined) state.map.zoom = v.data.zoom
      if (v.data.displayEffectArea !== undefined) state.map.hillshade = v.data.displayEffectArea
    }
  }
  const { saveNow } = autoSave(STORAGE_KEY, () => state, state)
  if (carry) saveNow()
}

/**
 * Steps of the Oversampling setting from before ADR 0029, which are the project's now (0: Off or nothing saved). Read
 * before initAppSettings: the next save drops them
 */
export const savedOversamplingSteps = (): number => {
  const raw = readStored(STORAGE_KEY) as { oversampling?: { steps?: unknown } } | undefined
  const r = z.number().int().min(0).max(UPSAMPLING_STEPS_MAX).safeParse(raw?.oversampling?.steps)
  return r.success ? r.data : 0
}

/** API keys of the tile services (Settings tab) */
export const useApiKeys = () => state.apiKeys
/** The map's zoom and hillshade (the Map tab) */
export const useMapView = () => state.map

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
  /** The chosen size or the device default: phones and tablets are short of storage */
  const mapterhornCacheMb = computed<MapterhornCacheMb>({
    get: () => state.mapterhornCacheMb ?? (isMobileOrTablet() ? 0 : 200),
    set: (v) => {
      state.mapterhornCacheMb = v
    },
  })
  /** Parameters of Upsampling (GBS) */
  const gbs = state.oversampling
  const resetGbs = () => {
    Object.assign(gbs, GBS_DEFAULTS)
  }
  const display = state.display
  const resetLandColors = () => {
    display.landStops = defaultLandStops()
  }
  const resetWater = () => {
    const w = defaultWater()
    display.waterColorMode = w.mode
    display.waterColor = w.color
    display.waterOpacity = w.opacity
    display.waterOpacityRealistic = w.realisticOpacity
  }
  return { previewResolution, previewResolutions, gbs, resetGbs, display, resetLandColors, resetWater, osm: state.osm, download: state.download, mapterhornCacheMb }
}
