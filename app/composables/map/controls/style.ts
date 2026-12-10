// Map control: the map style menu (a separate Vue app with components/map/MapStyleMenu.vue)
import { createApp } from 'vue'
import type { Map, IControl } from 'mapbox-gl'
import { styleList } from '~/utils/const'
import MapStyleMenu from '~/components/map/MapStyleMenu.vue'

const getStyleUrl = (value: string) => `mapbox://styles/${value}?optimize=true`

export class StyleButton implements IControl {
  private container: HTMLElement | undefined
  private vueApp: ReturnType<typeof createApp> | undefined
  private map?: Map

  constructor() {
    this.container = document.createElement('div')
    this.container.className = 'mapboxgl-ctrl mapboxgl-ctrl-group'
  }

  private handleStyleUpdate(value: string | number) {
    this.map?.setStyle(getStyleUrl(value.toString()))
  }

  onAdd(map: Map) {
    this.map = map
    // A style outside the list (none is offered) leaves the menu without a selection
    const initialValue = styleList[this.map.getStyle()!.name!]?.value ?? ''

    this.vueApp = createApp(MapStyleMenu, {
      'modelValue': initialValue,
      'onUpdate:modelValue': this.handleStyleUpdate.bind(this),
    })
    this.vueApp.mount(this.container!)

    this.container!.addEventListener('contextmenu', e => e.preventDefault())

    return this.container!
  }

  onRemove() {
    if (this.vueApp) {
      this.vueApp.unmount()
    }
    if (this.container) {
      this.container.remove()
    }
    this.map = undefined
    this.container = undefined
  }
}
