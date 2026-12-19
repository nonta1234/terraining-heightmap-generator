use std::io::Cursor;
use wasm_bindgen::prelude::*;

/// PNG of the given samples (8 bit: one byte each; 16 bit: big-endian pairs), all rows at once.
/// The bytes cross as plain arrays: one copy in, one copy out
#[wasm_bindgen]
pub fn encode_png(
    data: &[u8],
    width: u32,
    height: u32,
    color_type: &str,
    bit_depth: &str,
    compression_type: &str,
) -> Result<Vec<u8>, JsValue> {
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

    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(color);
        encoder.set_depth(depth);
        encoder.set_compression(compression);

        let mut writer = encoder.write_header().map_err(|err| {
            JsError::new(&format!("encode_png: Failed to write PNG header: {}", err))
        })?;
        // A length that does not match width × height × sample size is refused here
        writer.write_image_data(data).map_err(|err| {
            JsError::new(&format!(
                "encode_png: Failed to write PNG image data: {}",
                err
            ))
        })?;
    }
    Ok(out)
}

/// Decodes the first frame as 8-bit RGBA, whatever the PNG's color type: palette, gray and RGB are expanded
/// (alpha 255 where the PNG has none, or from its tRNS). 16-bit PNGs are refused: the DEM encodings are 8 bit
#[wasm_bindgen]
pub fn decode_png(data: &[u8]) -> Result<Vec<u8>, JsValue> {
    let mut decoder = png::Decoder::new(Cursor::new(data));
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info().map_err(|err| {
        JsError::new(&format!(
            "decode_png: Failed to read PNG image data: {}",
            err
        ))
    })?;
    let (color, depth) = reader.output_color_type();
    if depth != png::BitDepth::Eight {
        return Err(JsError::new("decode_png: Only 8-bit PNGs are supported").into());
    }
    let mut buf = vec![0; reader.output_buffer_size()];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|err| JsError::new(&format!("decode_png: Failed to decode PNG frame: {}", err)))?;
    buf.truncate(info.buffer_size());
    let rgba = match color {
        png::ColorType::Rgba => buf,
        png::ColorType::Rgb => buf
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|p| [p[0], p[1], p[2], 255])
            .collect(),
        png::ColorType::GrayscaleAlpha => buf
            .as_chunks::<2>()
            .0
            .iter()
            .flat_map(|p| [p[0], p[0], p[0], p[1]])
            .collect(),
        png::ColorType::Grayscale => buf.iter().flat_map(|&g| [g, g, g, 255]).collect(),
        // EXPAND turns a palette into RGB or RGBA
        png::ColorType::Indexed => {
            return Err(JsError::new("decode_png: Palette not expanded").into())
        }
    };
    Ok(rgba)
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
