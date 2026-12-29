// Saved settings (ADR 0022): the app settings (`terraining-app`) and the last project (`terraining-project`) are loaded
// before the app mounts and auto-saved from then on. The Ver2 `map-settings` is read here once, for a first start;
// it is never written. A center and rotation in the page URL go over the last project
import { readStored } from '~/core/storage/persist'
import { initLastProject } from '~/composables/project/lastProject'
import { applyUrlArea, clearUrlArea } from '~/composables/project/urlArea'

export default defineNuxtPlugin((nuxtApp) => {
  const ver2 = readStored('map-settings')
  const oversamplingSteps = savedOversamplingSteps()
  initAppSettings(ver2)
  initLastProject(ver2, oversamplingSteps)
  applyUrlArea()
  nuxtApp.hook('app:mounted', clearUrlArea)
})
