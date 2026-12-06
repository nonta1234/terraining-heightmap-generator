//! Ver3 fixed pipeline stages (ADR 0015) for the download and the preview workers.
//!
//! Each module follows a TS reference implementation in `app/core/effects` operation by operation (f64 arithmetic,
//! f32 storage, the same integer hash), so that the results can be compared bit for bit in Node.
//! Single-threaded: the download runs several workers in parallel instead (ADR 0010).

pub mod blur;
pub mod erosion;
pub mod gbs;
pub mod hash;
pub mod noise;
pub mod resample;
pub mod water;
pub mod water_fields;
