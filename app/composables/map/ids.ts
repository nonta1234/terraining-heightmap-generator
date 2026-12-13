// Ids of the map sources, layers and images that the app adds. Keep the strings: the drag handlers are bound to the
// layer ids (delegated listeners survive a style change) and queryRenderedFeatures picks layers by them

export const SOURCE = {
  /** Move hit area (moveArea) */
  center: 'center',
  /** The four edges: resize hit band and its hover highlight */
  side: 'side',
  /** Everything of the frame that is seen (frameFeatures) */
  frame: 'frame',
  terrain: 'terrain-dem',
  hillshade: 'hillshade-dem',
  /** Empty: carries the attribution of the chosen terrain source when the map does not show it (Mapterhorn) */
  demAttribution: 'dem-attribution',
} as const

export const LAYER = {
  hillshade: 'hillshading',
  centerArea: 'centerArea',
  sideHighlight: 'sideHighlight',
  sideLines: 'sideLines',
  gridArea: 'gridArea',
  gridFrame: 'gridFrame',
  playArea: 'playArea',
  gridHandles: 'gridHandles',
  rotateArea: 'rotateArea',
  /** Empty layer that puts SOURCE.demAttribution in use (the attribution control lists the sources in use) */
  demAttribution: 'demAttribution',
} as const

/** Handle images: this prefix and the HandleKind */
export const HANDLE_IMAGE_PREFIX = 'grid-handle-'
