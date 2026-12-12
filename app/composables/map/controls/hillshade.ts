// Map control: hillshade on / off
import type { IControl } from 'mapbox-gl'
import { setHillshadeVisible } from '../layers'

/** Hillshade on / off (app settings map.hillshade); the icon is dimmed while it is off */
export class HillshadeButton implements IControl {
  private div: HTMLDivElement | undefined
  private _visibility: boolean

  constructor(visibility: boolean) {
    this._visibility = visibility
  }

  onAdd() {
    this.div = document.createElement('div')
    const svgFillColor = this._visibility ? '#F1F3F4' : '#86888A'
    this.div.className = 'mapboxgl-ctrl mapboxgl-ctrl-group'
    this.div.innerHTML = `<button type="button" class="hillshade-button" aria-label="Show hillshade" aria-disabled="false" title="Show hillshade" style="padding-bottom:2px">
      <svg xmlns="http://www.w3.org/2000/svg" id="hillshade-svg" height="17px" viewBox="0 0 640 512" fill="${svgFillColor}"><!--! Font Awesome Free 6.4.2 by @fontawesome - https://fontawesome.com License - https://fontawesome.com/license (Commercial License) Copyright 2023 Fonticons, Inc. --><path d="M560 160A80 80 0 1 0 560 0a80 80 0 1 0 0 160zM55.9 512H381.1h75H578.9c33.8 0 61.1-27.4 61.1-61.1c0-11.2-3.1-22.2-8.9-31.8l-132-216.3C495 196.1 487.8 192 480 192s-15 4.1-19.1 10.7l-48.2 79L286.8 81c-6.6-10.6-18.3-17-30.8-17s-24.1 6.4-30.8 17L8.6 426.4C3 435.3 0 445.6 0 456.1C0 487 25 512 55.9 512z"/></svg>
      </button>`
    this.div.addEventListener('contextmenu', e => e.preventDefault())
    this.div.addEventListener('click', () => {
      this._visibility = !this._visibility
      const mapbox = useMapbox()
      document.getElementById('hillshade-svg')?.setAttribute('fill', this._visibility ? '#F1F3F4' : '#86888A')
      setHillshadeVisible(mapbox.value.map, this._visibility)
      useMapView().hillshade = this._visibility
    })
    return this.div
  }

  onRemove() {
    while (this.div?.firstChild) {
      this.div.removeChild(this.div.firstChild)
    }
    this.div?.parentNode?.removeChild(this.div)
  }
}
