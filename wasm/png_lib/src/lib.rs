use serde::{Deserialize, Serialize};
use std::io::Cursor;
use wasm_bindgen::prelude::*;
// use web_sys::console;
extern crate png;
// extern crate console_error_panic_hook;

#[derive(Serialize, Deserialize)]
pub struct ImageData {
    #[serde(with = "serde_bytes")]
    data: Vec<u8>,
}

#[wasm_bindgen]
pub fn encode_png(
    data: JsValue,
    width: u32,
    height: u32,
    color_type: &str,
    bit_depth: &str,
    compression_type: &str,
) -> Result<JsValue, JsValue> {
    let image_data: ImageData = serde_wasm_bindgen::from_value(data)
        .map_err(|err| JsError::new(&format!("encode_png: Failed to deserialize data: {}", err)))?;

    let color = match color_type {
        "Grayscale" => png::ColorType::Grayscale,
        "Rgb" => png::ColorType::Rgb,
        "Indexed" => png::ColorType::Indexed,
        "GrayscaleAlpha" => png::ColorType::GrayscaleAlpha,
        "Rgba" => png::ColorType::Rgba,
        _ => return Err(JsError::new("encode_png: Invalid color type").into()),
    };

    let depth = match bit_depth {
        "Eight" => png::BitDepth::Eight,
        "Sixteen" => png::BitDepth::Sixteen,
        _ => return Err(JsError::new("encode_png: Invalid bit depth").into()),
    };

    let compression = match compression_type {
        "Default" => png::Compression::Default,
        "Fast" => png::Compression::Fast,
        "Best" => png::Compression::Best,
        _ => return Err(JsError::new("encode_png: Invalid compression type").into()),
    };

    let mut png_data = ImageData { data: Vec::new() };
    {
        let mut encoder = png::Encoder::new(&mut png_data.data, width, height);
        encoder.set_color(color);
        encoder.set_depth(depth);
        encoder.set_compression(compression);

        let mut writer = encoder.write_header().map_err(|err| {
            JsError::new(&format!("encode_png: Failed to write PNG header: {}", err))
        })?;

        let byte_data: Vec<u8> = if depth == png::BitDepth::Sixteen {
            image_data
                .data
                .chunks(2)
                .flat_map(|chunk| {
                    let value: u16 = u16::from_be_bytes(chunk.try_into().unwrap_or([0, 0]));
                    value.to_be_bytes()
                })
                .collect()
        } else {
            image_data
                .data
                .iter()
                .flat_map(|&value| value.to_be_bytes())
                .collect()
        };

        writer.write_image_data(&byte_data).map_err(|err| {
            JsError::new(&format!(
                "encode_png: Failed to write PNG image data: {}",
                err
            ))
        })?;
    }

    Ok(serde_wasm_bindgen::to_value(&png_data).map_err(|err| {
        JsError::new(&format!(
            "encode_png: Failed to serialize png_data: {}",
            err
        ))
    })?)
}

#[wasm_bindgen]
pub fn decode_png(data: JsValue) -> Result<JsValue, JsValue> {
    let image_data: ImageData = serde_wasm_bindgen::from_value(data)
        .map_err(|err| JsError::new(&format!("decode_png: Failed to deserialize data: {}", err)))?;
    let cursor = Cursor::new(image_data.data);

    let decoder = png::Decoder::new(cursor);
    let mut reader = decoder.read_info().map_err(|err| {
        JsError::new(&format!(
            "decode_png: Failed to read PNG image data: {}",
            err
        ))
    })?;
    let mut buf = vec![0; reader.output_buffer_size()];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|err| JsError::new(&format!("decode_png: Failed to decode PNG frame: {}", err)))?;
    let bytes = &buf[..info.buffer_size()];
    let decoded_data = ImageData {
        data: bytes.to_vec(),
    };

    Ok(serde_wasm_bindgen::to_value(&decoded_data).map_err(|err| {
        JsError::new(&format!(
            "decode_png: Failed to serialize decoded data: {}",
            err
        ))
    })?)
}

/// Bytes written by the encoder, drained by the caller after each push
#[derive(Clone, Default)]
struct SharedBuf(std::rc::Rc<std::cell::RefCell<Vec<u8>>>);

impl std::io::Write for SharedBuf {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.borrow_mut().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Row-streaming encoder for 16-bit grayscale PNG (Terraining DL, ADR 0013): push big-endian rows in order,
/// write each returned piece to the file, then finish. Memory stays at the deflate window plus one push
#[wasm_bindgen]
pub struct PngStream {
    writer: Option<png::StreamWriter<'static, SharedBuf>>,
    out: SharedBuf,
}

#[wasm_bindgen]
impl PngStream {
    /// compression: "Default" | "Fast" | "Best"
    #[wasm_bindgen(constructor)]
    pub fn new(width: u32, height: u32, compression: &str) -> Result<PngStream, JsValue> {
        let out = SharedBuf::default();
        let mut encoder = png::Encoder::new(out.clone(), width, height);
        encoder.set_color(png::ColorType::Grayscale);
        encoder.set_depth(png::BitDepth::Sixteen);
        encoder.set_compression(match compression {
            "Fast" => png::Compression::Fast,
            "Best" => png::Compression::Best,
            _ => png::Compression::Default,
        });
        let writer = encoder
            .write_header()
            .and_then(|w| w.into_stream_writer())
            .map_err(|err| JsError::new(&format!("PngStream: {}", err)))?;
        Ok(PngStream {
            writer: Some(writer),
            out,
        })
    }

    fn drain(&self) -> Vec<u8> {
        std::mem::take(&mut *self.out.0.borrow_mut())
    }

    /// Whole rows of 16-bit big-endian samples; returns the PNG bytes produced so far
    pub fn push(&mut self, rows: &[u8]) -> Result<Vec<u8>, JsValue> {
        use std::io::Write;
        let w = self
            .writer
            .as_mut()
            .ok_or_else(|| JsError::new("PngStream: finished"))?;
        w.write_all(rows)
            .map_err(|err| JsError::new(&format!("PngStream: {}", err)))?;
        Ok(self.drain())
    }

    /// Ends the image (all rows must have been pushed); returns the last bytes
    pub fn finish(&mut self) -> Result<Vec<u8>, JsValue> {
        let w = self
            .writer
            .take()
            .ok_or_else(|| JsError::new("PngStream: finished"))?;
        w.finish()
            .map_err(|err| JsError::new(&format!("PngStream: {}", err)))?;
        Ok(self.drain())
    }
}
