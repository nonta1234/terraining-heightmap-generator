// Map control: turn the area back to north (click) or the map to the area's angle (long press / right click)
import type { IControl } from 'mapbox-gl'
import { ease } from './ease'

export class ResetGridDirection implements IControl {
  private div: HTMLDivElement | undefined
  /** Where the long press started (iOS); undefined when none is pending */
  private pressPosition: [number, number] | undefined
  private pressTimer: string | number | NodeJS.Timeout | undefined
  private _isIos: boolean
  /** Frame of the running turn back to north (0: none) */
  private rotateFrame = 0

  private clearTimer(force: boolean, e?: TouchEvent) {
    if (force) {
      clearTimeout(this.pressTimer)
    } else if (this.pressPosition && e?.touches[0]) {
      const [x, y] = this.pressPosition
      const { clientX, clientY } = e.touches[0]
      // Moved more than 20 px: not a long press
      if (x > clientX + 20 || x < clientX - 20 || y > clientY + 20 || y < clientY - 20) {
        this.pressPosition = undefined
        clearTimeout(this.pressTimer)
      }
    }
  }

  private longPress() {
    const mapbox = useMapbox()
    mapbox.value.map?.easeTo({
      bearing: useArea().angle,
      easing: ease,
      duration: 1000,
    })
  }

  /** isIos: from useDevice in the component's setup (iOS has no contextmenu on long press, it is made here) */
  constructor({ isIos }: { isIos: boolean }) {
    this.pressPosition = undefined
    this.pressTimer = undefined
    this._isIos = isIos
  }

  onAdd() {
    this.div = document.createElement('div')
    this.div.className = 'mapboxgl-ctrl mapboxgl-ctrl-group'
    this.div.innerHTML = `<button type="button" aria-label="Reset grid direction" aria-disabled="false" title="Reset grid direction">
      <svg xmlns="http://www.w3.org/2000/svg" height="19px" viewBox="0 0 448 512" fill="#F1F3F4"><!--! Font Awesome Free 6.4.2 by @fontawesome - https://fontawesome.com License - https://fontawesome.com/license (Commercial License) Copyright 2023 Fonticons, Inc. --><path d="M384 96V224H256V96H384zm0 192V416H256V288H384zM192 224H64V96H192V224zM64 288H192V416H64V288zM64 32C28.7 32 0 60.7 0 96V416c0 35.3 28.7 64 64 64H384c35.3 0 64-28.7 64-64V96c0-35.3-28.7-64-64-64H64z"/></svg>
      </button>`
    this.div.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      this.longPress()
    })

    if (this._isIos) {
      this.div.addEventListener('touchstart', (e) => {
        this.clearTimer(true)
        const touch = e.touches[0]
        if (!touch) return
        this.pressPosition = [touch.clientX, touch.clientY]
        this.pressTimer = setTimeout(() => {
          this.pressPosition = undefined
          e.preventDefault()
          this.longPress()
        }, 1000)
      })
      this.div.addEventListener('touchend', () => {
        this.clearTimer(true)
      }, false)
      this.div.addEventListener('touchcancel', () => {
        this.clearTimer(true)
      }, false)
      this.div.addEventListener('touchmove', (e) => {
        this.clearTimer(false, e)
      }, false)
    }

    this.div.addEventListener('click', () => {
      // A second click restarts from where the first one is: one animation at a time
      cancelAnimationFrame(this.rotateFrame)
      this.rotateFrame = 0
      const startAngle = getGridAngle()
      if (startAngle === 0) { return }
      const startTime = Date.now()
      const duration = 1000

      // The angle eases from the start to 0, ending at 0 exactly
      const rotateAnimation = () => {
        const progress = Math.min(1, (Date.now() - startTime) / duration)
        useArea().angle = progress < 1 ? startAngle * (1 - ease(progress)) : 0
        setGrid([useArea().lng, useArea().lat], false)
        this.rotateFrame = progress < 1 ? requestAnimationFrame(rotateAnimation) : 0
      }

      rotateAnimation()
    })
    return this.div
  }

  onRemove() {
    cancelAnimationFrame(this.rotateFrame)
    this.rotateFrame = 0
    this.pressPosition = undefined
    this.pressTimer = undefined
    while (this.div?.firstChild) {
      this.div.removeChild(this.div.firstChild)
    }
    this.div?.parentNode?.removeChild(this.div)
  }
}
