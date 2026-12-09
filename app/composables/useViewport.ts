// Ver3 UI: the window classes the layout changes at (mobile layout, user decision 2026-12-08). Module-level, one
// listener per query for the whole app. The CSS media queries of AppShell and PipelinePanel use the same conditions:
//   compact — phones (narrow, or short in landscape): the header shrinks to one row of buttons, the fields open below
//   stacked — narrow portrait: the side panel goes under the stage, with a draggable boundary
export const COMPACT_QUERY = '(max-width: 599px), (max-height: 499px)'
export const STACKED_QUERY = '(orientation: portrait) and (max-width: 767px)'

const compact = ref(false)
const stacked = ref(false)
let started = false

const watchQuery = (query: string, target: Ref<boolean>) => {
  const mq = window.matchMedia(query)
  target.value = mq.matches
  mq.addEventListener('change', e => (target.value = e.matches))
}

export const useViewport = () => {
  if (import.meta.client && !started) {
    started = true
    watchQuery(COMPACT_QUERY, compact)
    watchQuery(STACKED_QUERY, stacked)
  }
  return { compact: readonly(compact), stacked: readonly(stacked) }
}
