//! Fixed pipeline stages (ADR 0015) for the download and the preview workers.
//!
//! The stages follow the preview shaders' formulas (f64 arithmetic, f32 storage, the same integer hash as the
//! shaders); the parameters and the methods are described in `app/core`.
//! Single-threaded: the download runs several workers in parallel instead (ADR 0010).

pub mod blur;
pub mod erosion;
pub mod gbs;
pub mod hash;
pub mod noise;
pub mod resample;
pub mod slope_limit;
pub mod unstep;
pub mod water;
pub mod water_fields;
pub mod water_level;
