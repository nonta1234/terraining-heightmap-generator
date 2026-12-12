/**
 * Distance fields from the water type mask and the polygon edges (ADR 0005 §16 / §18 / §19 / §21 / §22).
 *
 * Exact version (§18):
 * 1. Shoreline segments: polygon edges with water on one side and land on the other (shared edges,
 *    river mouths and tile cuts have water on both sides and drop out)
 * 2. Seeds: samples next to the other class. Each seed takes its nearest shoreline segment
 * 3. The nearest seed of every sample is found with a distance transform that also returns the seed,
 *    and the distance is measured to that seed's segment (perpendicular to the shoreline, round at corners)
 * 4. A refinement pass also tries the segments of the 8 neighbors
 * Samples without a usable segment fall back to the binary-mask distance (shoreline halfway between samples).
 * Computed by wasm/pipeline_lib/src/water_fields.rs (buildWaterFieldsWasm in distanceWasm.ts); this file holds the
 * result type.
 */

export interface WaterFields {
  /** Signed distance to the shoreline (m): land +, water − (union of ocean and fresh water) */
  sdf: Float32Array
  /**
   * Distance to ocean (m); 0 on ocean samples, 1e6 m without ocean.
   * Exact on land (land side of ocean slopes); binary on fresh water (estuary distance, §19)
   */
  toOcean: Float32Array
  /** Distance to fresh water (m); same as toOcean with the classes swapped */
  toFresh: Float32Array
  /**
   * Estuary distance d_m (m, §19): distance within water to the boundary between ocean and fresh water samples,
   * up to the ocean water-side profile width (PROFILE_LIMITS.ocean.water); 1e6 m elsewhere (land, unreachable water, or farther).
   * Measured through water only, so a lake behind a strip of land does not blend into the sea.
   */
  estuary: Float32Array
}
