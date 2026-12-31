// The surface of the fresh water follows the settings of the narrow water (Thin water, Water lines and their width). A
// Preview comes with the surface for the settings of its start; when they change, it is worked out again in the
// background (seconds on a large grid) and the last one is shown meanwhile. A DL waits for it: it takes the
// surface from here.

import { buildLevelInWorker } from '~/core/clients/waterLevelClient'
import { shownWaterOptions, water } from '../pipeline/state'
import { levelInput, replaceLevel } from './layers'
import { waterError } from './state'
import type { WaterLevelOptions } from '~/types/water'

/** Settings change step by step while a value is dragged or typed (ms) */
const WAIT_MS = 300

const sameOptions = (a: WaterLevelOptions, b: WaterLevelOptions) =>
  a.thinWater === b.thinWater && a.waterLines === b.waterLines && (!a.waterLines || a.lineWidth === b.lineWidth)

/** The settings it could not be worked out for: not tried again until they change */
const failedFor = shallowRef<WaterLevelOptions>()

/** The surface shown is for other settings than those set, and a new one is on its way */
export const levelPending = computed(() => {
  const shown = shownWaterOptions.value
  return !!shown && !sameOptions(shown, water) && !(failedFor.value && sameOptions(failedFor.value, water))
})

let stop: (() => void) | undefined
const update = () => {
  const options: WaterLevelOptions = { thinWater: water.thinWater, waterLines: water.waterLines, lineWidth: water.lineWidth }
  const input = levelInput(options)
  if (!input) return
  const { result, cancel } = buildLevelInWorker(input, input.grid, input.grid.spacing)
  stop = cancel
  result.then((level) => {
    stop = undefined
    replaceLevel(input.of, level)
  }).catch((e: unknown) => {
    stop = undefined
    failedFor.value = options
    waterError.value = `Water: ${e instanceof Error ? e.message : String(e)}`
  })
}

// Detached: lives with the module
effectScope(true).run(() => {
  let timer: ReturnType<typeof setTimeout> | undefined
  watch([shownWaterOptions, () => water.thinWater, () => water.waterLines, () => water.lineWidth], () => {
    clearTimeout(timer)
    stop?.()
    stop = undefined
    if (levelPending.value) timer = setTimeout(update, WAIT_MS)
  })
})
