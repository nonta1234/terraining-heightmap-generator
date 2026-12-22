/**
 * Pixel ratio of the preview while the camera moves: lower as long as the GPU cannot keep up, and the full one again once the
 * camera rests. Decided from the time between the frames of the browser, not between the drawn ones: those also come
 * far apart when a mouse wheel turns slowly. No DOM, no three.js (TerrainView calls it)
 */

/** Shares of the full ratio, tried one after the other; never below one pixel per CSS pixel */
const STEPS = [1, 0.75, 0.5]
/** Mean time (ms) between frames from which a move counts as slow: below about 55 frames per second (60 Hz is 16.7 ms) */
const SLOW_MS = 18
/** The same over the time between the frames at rest, for browsers that draw less often (on a low battery: 30 per second) */
const SLOW_SHARE = 1.3
/** From this time (ms) after the last move on, nothing is left to draw: the frames come as often as the browser lets them */
const IDLE_MS = 80
/** Frames for one mean */
const FRAMES = 4
/** Frames left out after a change of the ratio: they still belong to the one before */
const SKIP = 2
/** The camera rests after this time (ms) without a move */
const REST_MS = 200
/** Longer gaps (ms) are no frames: the page was hidden */
const GAP_MS = 1000
/** A lower ratio has to shorten the frames at least to this share, else something other than the pixels holds them up */
const GAIN = 0.9

export class MotionRatio {
  private step = 0
  private movedAt = -Infinity
  private lastFrame = 0
  private sum = 0
  private count = 0
  private skip = 0
  /** Mean of the step before, to see whether this one helps */
  private before = 0
  /** A lower ratio did not help: the full one until the camera rests */
  private off = false
  /** Shortest time between frames when the camera last came to rest */
  private refresh = 0
  private idle = Infinity

  /** Share of the full ratio to draw with now */
  share(full: number) {
    return Math.max(STEPS[this.step]!, Math.min(1 / full, 1))
  }

  /** The camera has moved. True when a move begins: frame() is to be called from the next frame of the browser on */
  moved(now: number) {
    const begins = !this.moving
    this.movedAt = now
    if (begins) {
      this.lastFrame = now
      this.restart(0)
    }
    this.idle = Infinity
    return begins
  }

  /** At every frame of the browser during a move. False once the camera rests: the full ratio applies again */
  frame(now: number, full: number) {
    const time = now - this.lastFrame
    const idle = this.lastFrame - this.movedAt >= IDLE_MS
    this.lastFrame = now
    if (idle) this.idle = Math.min(this.idle, time)
    if (now - this.movedAt >= REST_MS) {
      if (this.idle < GAP_MS) this.refresh = this.idle
      this.movedAt = -Infinity
      this.step = 0
      this.before = 0
      this.off = false
      return false
    }
    if (idle) return true
    if (time > GAP_MS) this.restart(0)
    else if (this.skip > 0) this.skip--
    else {
      this.sum += time
      if (++this.count === FRAMES) this.judge(this.sum / FRAMES, full)
    }
    return true
  }

  private get moving() {
    return this.movedAt > -Infinity
  }

  private judge(mean: number, full: number) {
    this.restart(0)
    if (this.before && mean > this.before * GAIN) {
      this.step = 0
      this.before = 0
      this.off = true
      return
    }
    this.before = 0
    if (this.off || mean < Math.max(SLOW_MS, SLOW_SHARE * this.refresh) || this.step === STEPS.length - 1) return
    const share = this.share(full)
    this.step++
    if (this.share(full) >= share) {
      this.step--
      return
    }
    this.before = mean
    this.restart(SKIP)
  }

  private restart(skip: number) {
    this.sum = 0
    this.count = 0
    this.skip = skip
  }
}
