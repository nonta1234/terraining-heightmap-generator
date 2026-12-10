// Saved settings (ADR 0022): the app settings (`terraining-app`) and the last project (`terraining-project`) are loaded
// before the app mounts and auto-saved from then on. The Ver2 `map-settings` is read here once, for a first start;
// it is never written
import { readStored } from '~/core/storage/persist'
import { initLastProject } from '~/composables/project/lastProject'

export default defineNuxtPlugin(() => {
  const ver2 = readStored('map-settings')
  initAppSettings(ver2)
  initLastProject(ver2)
})
