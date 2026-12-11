/**
 * Pipeline stage 4: hydraulic erosion with droplets (ADR 0021; method after Beyer 2015 / Lague), then thermal
 * erosion (talus relaxation). Each has its own toggle; the order is fixed. The stage runs in
 * wasm/pipeline_lib/src/erosion.rs (DropletEroder, ThermalRelaxer: the erosion worker and the DL chunks); this file
 * holds its parameters. The constants of the model are in erosion.rs.
 *
 * - Droplets start at positions from a PCG hash of (seed, index) over the whole grid (core + padding, so droplets
 *   from the padding flow into the core) and are processed in index order: the same input and parameters always
 *   give the same result. A DL chunk draws them over the whole output grid and runs those that start in the chunk
 *   (DropletEroder.set_frame), so the chunks run the droplets of the undivided grid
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

/** Grid spacing (m) where the model was calibrated; other grids are scaled to match it (REFERENCE_SPACING_M in erosion.rs) */
const REFERENCE_SPACING_M = 14
/** Thermal erosion: iterations at REFERENCE_SPACING_M (THERMAL_ITERATIONS_AT_REFERENCE in erosion.rs, ADR 0021) */
const THERMAL_ITERATIONS_AT_REFERENCE = 20
/** Thermal erosion: fewest iterations on any grid (THERMAL_MIN_ITERATIONS in erosion.rs) */
const THERMAL_MIN_ITERATIONS = 8
/** Reach of the thermal stage (m) on grids at least as fine as the reference: material moves at most one sample per iteration */
export const THERMAL_REACH_M = THERMAL_ITERATIONS_AT_REFERENCE * REFERENCE_SPACING_M

/**
 * Reach of the thermal stage (m) on a grid: its iterations (thermal_iterations in erosion.rs) times the spacing. At
 * least THERMAL_REACH_M; more on coarse grids, where the minimum iterations cover more than that
 */
export const thermalReachM = (spacing: number) =>
  Math.max(Math.ceil(THERMAL_ITERATIONS_AT_REFERENCE * REFERENCE_SPACING_M / spacing), THERMAL_MIN_ITERATIONS) * spacing

export interface ErosionGrid {
  side: number
  spacing: number
}
