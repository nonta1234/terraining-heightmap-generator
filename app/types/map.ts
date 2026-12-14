// The map of the Map tab (Mapbox GL) and its area frame
import type { Map, LngLatLike } from 'mapbox-gl'
import type { FeatureCollection, Feature, Polygon, GeoJsonProperties, MultiLineString } from 'geojson'

export type LngLat = Extract<LngLatLike, [number, number]>

type StyleType = Record<'label' | 'value' | 'before', string>

export type StyleList = {
  [index: string]: StyleType
}

export interface Grid {
  gridArea: FeatureCollection<Polygon, GeoJsonProperties>
  playArea: Feature<Polygon, GeoJsonProperties> | undefined
  sideLines: Feature<MultiLineString, GeoJsonProperties>
}

/** The map and its area frame; the area itself is in useArea */
export interface Mapbox {
  map: Map | undefined
  grid: Grid | undefined
}

/** The device the map runs on: the controls and the frame's handles follow it */
export type MapDevice = { isMobile: boolean, isIos: boolean }

/** Handles of the area frame */
export type HandleKind = 'rotate' | 'resize' | 'corner'

/** Part of the frame a feature draws: the layers pick theirs with a filter on it */
export type FramePart = 'area' | 'frame' | 'play' | 'handle'
