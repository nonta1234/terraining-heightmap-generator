import type { RasterDemSource, RasterDemSourceId, SourceKeys } from './types'

// Specs checked on 2026-12-03 (see .claude/skills/add-terrain-source/reference.md)
export const rasterDemSources: Record<Exclude<RasterDemSourceId, 'mapterhorn'>, RasterDemSource> = {
  'maptiler': {
    id: 'maptiler',
    role: 'terrain',
    label: 'MapTiler',
    encoding: 'terrain-rgb',
    format: 'webp',
    tileSize: 512,
    minZoom: 0,
    maxZoom: 14,
    auth: 'maptiler',
    url: (z, x, y, key) => `https://api.maptiler.com/tiles/terrain-rgb-v2/${z}/${x}/${y}.webp?key=${key}`,
    concurrency: 8,
    attribution: '© MapTiler © OpenStreetMap contributors',
  },
  'mapbox': {
    id: 'mapbox',
    role: 'terrain',
    label: 'Mapbox',
    encoding: 'terrain-rgb',
    format: 'png',
    tileSize: 512,
    minZoom: 0,
    // TODO: confirm the max zoom of terrain-dem-v1 in the official docs (ADR 0018)
    maxZoom: 14,
    auth: 'mapbox',
    url: (z, x, y, key) => `https://api.mapbox.com/v4/mapbox.mapbox-terrain-dem-v1/${z}/${x}/${y}@2x.pngraw?access_token=${key}`,
    concurrency: 8,
    attribution: '© Mapbox © OpenStreetMap contributors',
  },
  'maptiler-ocean': {
    id: 'maptiler-ocean',
    role: 'bathymetry',
    label: 'MapTiler Ocean',
    encoding: 'terrain-rgb',
    format: 'webp',
    tileSize: 512,
    minZoom: 0,
    maxZoom: 7,
    auth: 'maptiler',
    url: (z, x, y, key) => `https://api.maptiler.com/tiles/ocean-rgb/${z}/${x}/${y}.webp?key=${key}`,
    concurrency: 8,
    attribution: '© MapTiler',
  },
}

export type AvailableSourceId = keyof typeof rasterDemSources

export const getSource = (id: AvailableSourceId): RasterDemSource => rasterDemSources[id]

export const getSourceKey = (source: RasterDemSource, keys: SourceKeys): string => {
  switch (source.auth) {
    case 'maptiler':
      return keys.maptiler ?? ''
    case 'mapbox':
      return keys.mapbox ?? ''
    default:
      return ''
  }
}

/** Mask API keys in a URL before it goes into a log or an error message. */
export const maskUrl = (url: string): string =>
  url.replace(/(key|access_token)=[^&]+/g, '$1=***')
