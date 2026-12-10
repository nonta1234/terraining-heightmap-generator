//! Fixed pipeline stages (ADR 0015) for the download and the preview workers.
//!
//! Each module follows the preview shaders' formulas, and its TS implementation where one exists (erosion,
//! resampling, GBS) operation by operation (f64 arithmetic, f32 storage, the same integer hash), so that those results
//! can be compared bit for bit in Node.
//! Single-threaded: the download runs several workers in parallel instead (ADR 0010).

pub mod blur;
pub mod erosion;
pub mod gbs;
pub mod hash;
pub mod noise;
pub mod resample;
pub mod water;
pub mod water_fields;
