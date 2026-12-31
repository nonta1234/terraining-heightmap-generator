// The preview viewer (TerrainView, ADR 0008): made with the first terrain of a Preview, it lives as long as the
// preview viewport's element. The only holder of the viewer; the other preview modules reach it through getView.
// Module level, so it survives tab switches.

import type { TerrainView } from '~/core/preview/TerrainView'

let view: TerrainView | undefined
let container: HTMLElement | undefined
/** The viewer exists (it is made with the first terrain of a Preview): until then the stage has nothing to show */
export const hasView = ref(false)

export const getView = () => view

/** Called by the preview viewport with its element; the viewer lives as long as the element */
export const attachView = (el: HTMLElement) => {
  container = el
}

/** Drop the viewer (the viewport shows its notice again); a new one is made with the next terrain */
export const disposeView = () => {
  view?.dispose()
  view = undefined
  hasView.value = false
}

export const detachView = () => {
  disposeView()
  container = undefined
}

/**
 * The viewer is created on the first result (Three.js is loaded only then, ADR 0008); `wanted` is asked again after
 * the load, so a run cancelled meanwhile does not leave an empty viewer. `setup` runs once on a new viewer, after it
 * is the one getView returns
 */
export const ensureView = async (wanted: () => boolean, setup: (v: TerrainView) => void) => {
  if (view || !container) return view
  const mod = await import('~/core/preview/TerrainView')
  if (view || !container || !wanted()) return view
  view = new mod.TerrainView(container, new URLSearchParams(window.location.search).get('grid') === 'true')
  hasView.value = true
  setup(view)
  return view
}
