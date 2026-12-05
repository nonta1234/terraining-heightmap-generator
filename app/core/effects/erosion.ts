/**
 * Pipeline stage 4: hydraulic erosion with droplets (ADR 0021; method after Beyer 2015 / Lague), then thermal
 * erosion (talus relaxation, ThermalRelaxer below). Each has its own toggle; the order is fixed.
 * Reference implementation in TS; wasm/pipeline_lib/src/erosion.rs follows it operation by operation (f64 arithmetic,
 * f32 storage, sqrt instead of hypot) so that both give bit-identical results.
 *
 * - Droplets start at positions from a PCG hash of (seed, index) over the whole grid (core + padding, so droplets
 *   from the padding flow into the core) and are processed in index order: the same input and parameters always
 *   give the same result
 * - Each step moves one sample spacing along the downhill direction (with inertia). Slopes are in m/m, so the
 *   behaviour does not depend on the height scale; the lifetime is maxTravel / spacing steps
 * - Erosion is spread over a brush (radius in m, at least 1 sample). Deposition goes to the 4 surrounding samples;
 *   on grids finer than REFERENCE_SPACING_M the surplus (not pit filling) goes over a cone of that radius, so one
 *   droplet's deposit is not a spike
 * - Resolution independence (ADR 0021): the model is calibrated at REFERENCE_SPACING_M and scaled to other grids so
 *   that the same area erodes the same: droplets per area, capacity as a volume, rates and gravity per meter of
 *   travel, and the erosion floor at the height REFERENCE_SPACING_M ahead
 * - Land only: droplets do not start in water and stop (their sediment is lost) when they reach water
 * - Sediment still carried at the end of life is lost (taken downstream): dropping it in place refilled the
 *   channels the droplet had just carved (ADR 0021)
 * Output: the change of height (m) per sample, added on top of the stage input (ADR 0015 §3)
 */
import { pcg } from './noise'

export interface ErosionParams {
  /** Hydraulic erosion (droplets) on/off */
  hydraulic: boolean
  /** Droplets per area in % (100 = one droplet per REFERENCE_SPACING_M² square), independent of the grid */
  rain: number
  /** Maximum travel distance of a droplet (m), at most 500 (ADR 0009) */
  maxTravel: number
  /** Erosion brush radius (m), at most 30 (padding, findings/erosion-padding.md) */
  brushRadius: number
  /** Erosion speed in % of the base rate */
  strength: number
  /** Sediment capacity in % of CAPACITY_M: more carries more, so channels get deeper */
  carry: number
  seed: number
  /** Thermal erosion (talus relaxation) on/off */
  thermal: boolean
  /** Talus angle (deg): slopes steeper than this collapse, unless the reference DEM is already that steep */
  talusAngle: number
}

export const EROSION_DEFAULTS: ErosionParams = {
  hydraulic: false,
  rain: 100,
  maxTravel: 200,
  brushRadius: 20,
  strength: 100,
  carry: 100,
  seed: 0,
  thermal: false,
  talusAngle: 35,
}

export const EROSION_LIMITS = {
  rain: 1000,
  maxTravel: 500,
  brushRadius: 30,
  strength: 300,
  carry: 300,
  seed: 65535,
  talusAngleMin: 10,
  talusAngleMax: 60,
} as const


/** Grid spacing (m) where the constants below were calibrated; other grids are scaled to match it */
export const REFERENCE_SPACING_M = 14
// Fixed constants at the reference spacing (Lague's defaults where they are dimensionless)
const INERTIA = 0.05
/** Sediment capacity (m of height on one reference cell) per unit of slope (m/m) × speed × water at Carry 100% */
export const CAPACITY_M = 4
/** Minimum capacity (m on one reference cell) */
const MIN_CAPACITY = 0.01
/** Erosion and deposition rates per reference step */
const ERODE_SPEED = 0.3
const DEPOSIT_SPEED = 0.3
/** Gain of speed² per unit of slope over one reference step */
const GRAVITY = 4
/** Evaporation per 10 m of travel; per step it is scaled by spacing / 10 m */
const EVAPORATION_PER_10M = 0.01

/** Thermal erosion: iterations at REFERENCE_SPACING_M; other grids scale them by reference / spacing (ADR 0021) */
export const THERMAL_ITERATIONS_AT_REFERENCE = 20
/** Fewest iterations on coarse grids (convergence) */
const THERMAL_MIN_ITERATIONS = 8
/** Share of the largest excess moved per iteration (Jacobi update, stable at 0.5) */
const THERMAL_FACTOR = 0.5
/** Reach of the thermal stage (m): material moves at most one sample per iteration */
export const THERMAL_REACH_M = THERMAL_ITERATIONS_AT_REFERENCE * REFERENCE_SPACING_M

export interface ErosionGrid {
  side: number
  spacing: number
}

export class DropletEroder {
  /** Heights being eroded (a copy of the input) */
  public readonly heights: Float32Array
  public readonly total: number
  private steps: number
  private evaporation: number
  private erodeSpeed: number
  private capacity: number
  private minCapacity: number
  private depositSpeed: number
  private gravity: number
  /** Distance of the erosion floor ahead, in steps (at least 1) */
  private floorSteps: number
  /** Samples along the grid edge that are never eroded (a fixed base level instead of a bottomless sink) */
  private border = 1
  private brushDx: Int32Array
  private brushDy: Int32Array
  private brushW: Float32Array

  constructor(input: Float32Array, private grid: ErosionGrid, private params: ErosionParams, private mask: Uint8Array | null) {
    this.heights = input.slice()
    const { side, spacing } = grid
    // k: this grid's spacing against the reference. Heights per cell carry k² less volume on finer grids
    const k = spacing / REFERENCE_SPACING_M
    this.total = Math.round((side - 1) * (side - 1) * k * k * params.rain / 100)
    this.steps = Math.max(1, Math.round(Math.min(params.maxTravel, EROSION_LIMITS.maxTravel) / spacing))
    this.evaporation = Math.min(EVAPORATION_PER_10M * spacing / 10, 0.5)
    this.erodeSpeed = Math.min(ERODE_SPEED * params.strength / 100 * k, 1)
    this.depositSpeed = Math.min(DEPOSIT_SPEED * k, 1)
    this.capacity = CAPACITY_M * params.carry / 100 / (k * k)
    this.minCapacity = MIN_CAPACITY / (k * k)
    this.gravity = GRAVITY * k
    this.floorSteps = Math.max(1 / k, 1)
    // Brush: weights max(0, r − d), normalized; radius at least 1 sample
    const r = Math.max(Math.min(params.brushRadius, EROSION_LIMITS.brushRadius) / spacing, 1)
    const reach = Math.ceil(r)
    this.border = reach + Math.ceil(this.floorSteps)
    const dx: number[] = []
    const dy: number[] = []
    const w: number[] = []
    let sum = 0
    for (let y = -reach; y <= reach; y++) {
      for (let x = -reach; x <= reach; x++) {
        const d = Math.sqrt(x * x + y * y)
        if (d >= r) continue
        dx.push(x)
        dy.push(y)
        w.push(r - d)
        sum += r - d
      }
    }
    this.brushDx = Int32Array.from(dx)
    this.brushDy = Int32Array.from(dy)
    this.brushW = Float32Array.from(w, v => v / sum)
  }

  /** Run droplets [from, to) */
  public run(from: number, to: number) {
    const { side, spacing } = this.grid
    const h = this.heights
    const mask = this.mask
    const max = side - 1
    const seed = pcg(this.params.seed >>> 0)
    const isWater = (i: number) => !!mask && (mask[i]! & 3) !== 0
    for (let n = from; n < to; n++) {
      const r1 = pcg((n ^ seed) >>> 0)
      const r2 = pcg(r1 ^ 0x9E3779B9)
      let x = (r1 / 4294967296) * max
      let y = (r2 / 4294967296) * max
      if (isWater(Math.round(y) * side + Math.round(x))) continue
      let dirX = 0
      let dirY = 0
      let speed = 1
      let water = 1
      let sediment = 0
      for (let step = 0; step < this.steps; step++) {
        const cx = Math.floor(x)
        const cy = Math.floor(y)
        const fx = x - cx
        const fy = y - cy
        const i = cy * side + cx
        if (isWater(i)) break
        // Height and gradient (per sample) by bilinear interpolation of the cell corners
        const h00 = h[i]!
        const h10 = h[i + 1]!
        const h01 = h[i + side]!
        const h11 = h[i + side + 1]!
        const gx = (h10 - h00) * (1 - fy) + (h11 - h01) * fy
        const gy = (h01 - h00) * (1 - fx) + (h11 - h10) * fx
        const height = h00 * (1 - fx) * (1 - fy) + h10 * fx * (1 - fy) + h01 * (1 - fx) * fy + h11 * fx * fy
        dirX = dirX * INERTIA - gx * (1 - INERTIA)
        dirY = dirY * INERTIA - gy * (1 - INERTIA)
        const len = Math.sqrt(dirX * dirX + dirY * dirY)
        if (len < 1e-12) break
        dirX /= len
        dirY /= len
        const nx = x + dirX
        const ny = y + dirY
        if (nx < 0 || ny < 0 || nx >= max || ny >= max) break
        const ncx = Math.floor(nx)
        const ncy = Math.floor(ny)
        const nfx = nx - ncx
        const nfy = ny - ncy
        const j = ncy * side + ncx
        const newHeight = h[j]! * (1 - nfx) * (1 - nfy) + h[j + 1]! * nfx * (1 - nfy) + h[j + side]! * (1 - nfx) * nfy + h[j + side + 1]! * nfx * nfy
        const dh = newHeight - height
        const slope = -dh / spacing
        const capacity = Math.max(slope * speed * water * this.capacity, this.minCapacity)
        if (sediment > capacity || dh > 0) {
          // Deposit: fill the pit up to the new height when going uphill, else a part of the surplus
          const amount = dh > 0 ? Math.min(dh, sediment) : (sediment - capacity) * this.depositSpeed
          sediment -= amount
          // Filling a pit stays local (spread wide, a one-sample pit would never fill and keeps deepening)
          if (dh <= 0 && spacing < REFERENCE_SPACING_M) {
            this.depositCone(x, y, amount)
          } else {
            h[i] = h00 + amount * (1 - fx) * (1 - fy)
            h[i + 1] = h10 + amount * fx * (1 - fy)
            h[i + side] = h01 + amount * (1 - fx) * fy
            h[i + side + 1] = h11 + amount * fx * fy
          }
        } else {
          // Erode over the brush, never below the height one reference step ahead (the next position on coarser grids)
          const drop = -dh * this.floorSteps
          const floor = height - drop
          const amount = Math.min((capacity - sediment) * this.erodeSpeed, drop)
          let taken = 0
          for (let b = 0; b < this.brushW.length; b++) {
            const bx = cx + this.brushDx[b]!
            const by = cy + this.brushDy[b]!
            if (bx < this.border || by < this.border || bx > max - this.border || by > max - this.border) continue
            const k = by * side + bx
            if (isWater(k)) continue
            // Never below the floor: otherwise droplets on a rim keep deepening a pit (runaway at the edge)
            const e = Math.min(amount * this.brushW[b]!, Math.max(h[k]! - floor, 0))
            h[k] = h[k]! - e
            taken += e
          }
          sediment += taken
        }
        // Speed from the slope (m/m) so that it does not depend on the height scale
        speed = Math.sqrt(Math.max(speed * speed + slope * this.gravity, 0))
        water *= 1 - this.evaporation
        x = nx
        y = ny
      }
    }
  }

  /** Deposit over a cone of radius REFERENCE_SPACING_M around (x, y) (weights normalized) */
  private depositCone(x: number, y: number, amount: number) {
    const { side, spacing } = this.grid
    const h = this.heights
    const rad = REFERENCE_SPACING_M / spacing
    const reach = Math.ceil(rad)
    const cx = Math.round(x)
    const cy = Math.round(y)
    const x0 = Math.max(cx - reach, 0)
    const x1 = Math.min(cx + reach, side - 1)
    const y0 = Math.max(cy - reach, 0)
    const y1 = Math.min(cy + reach, side - 1)
    let sum = 0
    for (let by = y0; by <= y1; by++) {
      for (let bx = x0; bx <= x1; bx++) sum += Math.max(rad - Math.sqrt((bx - x) * (bx - x) + (by - y) * (by - y)), 0)
    }
    if (sum <= 0) return
    const scale = amount / sum
    for (let by = y0; by <= y1; by++) {
      for (let bx = x0; bx <= x1; bx++) {
        const w = rad - Math.sqrt((bx - x) * (bx - x) + (by - y) * (by - y))
        if (w > 0) h[by * side + bx] = h[by * side + bx]! + w * scale
      }
    }
  }

  /** Change of height (m) per sample against the input */
  public delta(input: Float32Array): Float32Array {
    const out = new Float32Array(input.length)
    for (let i = 0; i < out.length; i++) out[i] = this.heights[i]! - input[i]!
    return out
  }
}

const NEIGHBOR_DX = [1, -1, 0, 0, 1, -1, 1, -1]
const NEIGHBOR_DY = [0, 0, 1, -1, 1, 1, -1, -1]

export const thermalIterations = (spacing: number) =>
  Math.max(Math.ceil(THERMAL_ITERATIONS_AT_REFERENCE * REFERENCE_SPACING_M / spacing), THERMAL_MIN_ITERATIONS)

/**
 * Thermal erosion by talus relaxation (ADR 0021). Each iteration, every land sample whose drop to a lower neighbour
 * (8 neighbours) exceeds the allowed difference moves THERMAL_FACTOR × its largest excess to those neighbours, in
 * proportion to each excess. All samples read the previous iteration (Jacobi), so the result does not depend on the
 * visiting order and stays deterministic.
 * Allowed difference = max(tan(talus) × distance, the same pair's difference in the reference DEM): steepness that
 * was already in the reference (real cliffs) stays; only steepness created by the pipeline collapses.
 * Water samples neither give nor receive.
 */
export class ThermalRelaxer {
  public readonly iterations: number
  private a: Float32Array
  private b: Float32Array
  private tan: number
  private dist: Float64Array

  constructor(heights: Float32Array, private reference: Float32Array, private grid: ErosionGrid, params: ErosionParams, private mask: Uint8Array | null) {
    this.a = heights.slice()
    this.b = new Float32Array(heights.length)
    this.iterations = thermalIterations(grid.spacing)
    const angle = Math.min(Math.max(params.talusAngle, EROSION_LIMITS.talusAngleMin), EROSION_LIMITS.talusAngleMax)
    this.tan = Math.tan(angle * Math.PI / 180)
    this.dist = Float64Array.from(NEIGHBOR_DX, (x, k) => Math.sqrt(x * x + NEIGHBOR_DY[k]! * NEIGHBOR_DY[k]!) * grid.spacing)
  }

  public get heights() {
    return this.a
  }

  /** One iteration */
  public step() {
    const { side } = this.grid
    const a = this.a
    const b = this.b
    const ref = this.reference
    const mask = this.mask
    b.set(a)
    const excess = new Float64Array(8)
    const offsets = NEIGHBOR_DX.map((x, k) => NEIGHBOR_DY[k]! * side + x)
    for (let y = 1; y < side - 1; y++) {
      for (let x = 1; x < side - 1; x++) {
        const i = y * side + x
        if (mask && (mask[i]! & 3) !== 0) continue
        const hi = a[i]!
        let sum = 0
        let largest = 0
        for (let k = 0; k < 8; k++) {
          const j = i + offsets[k]!
          let e = 0
          if (!mask || (mask[j]! & 3) === 0) {
            e = hi - a[j]! - Math.max(this.tan * this.dist[k]!, ref[i]! - ref[j]!)
            if (e < 0) e = 0
          }
          excess[k] = e
          sum += e
          if (e > largest) largest = e
        }
        if (largest <= 0) continue
        const move = THERMAL_FACTOR * largest
        b[i] = b[i]! - move
        for (let k = 0; k < 8; k++) {
          if (excess[k]! > 0) b[i + offsets[k]!] = b[i + offsets[k]!]! + move * excess[k]! / sum
        }
      }
    }
    this.a = b
    this.b = a
  }
}
