import * as Comlink from 'comlink'
import { decode as decodeWebp } from '@jsquash/webp'
import initPng, { decode_png } from '~~/wasm/png_lib/pkg'
import { decodeByEncoding } from '~/core/sources/elevation'
import type { DemEncoding, ImageFormat } from '~/types/sources'
import type { DecodeWorkerApi } from '~/types/workers'

/**
 * Resident tile decoder (ADR 0010 preview side, ADR 0012 §1).
 * Wasm is initialized once per worker.
 */
class DecodeWorker implements DecodeWorkerApi {
  private pngReady: Promise<unknown> | undefined

  private ensurePng() {
    this.pngReady ??= initPng()
    return this.pngReady
  }

  /** Decode one tile image into elevations (m). The returned array is transferred. */
  public async decode(bytes: ArrayBuffer, options: { format: ImageFormat, encoding: DemEncoding }) {
    let rgba: Uint8ClampedArray
    if (options.format === 'png') {
      await this.ensurePng()
      // Always 8-bit RGBA, whatever the PNG's color type
      const image = decode_png(new Uint8Array(bytes))
      rgba = new Uint8ClampedArray(image.buffer, image.byteOffset, image.byteLength)
    } else {
      const image = await decodeWebp(bytes)
      rgba = new Uint8ClampedArray(image.data.buffer, image.data.byteOffset, image.data.byteLength)
    }
    const elevations = decodeByEncoding(rgba, options.encoding)
    return Comlink.transfer(elevations, [elevations.buffer])
  }
}

Comlink.expose(new DecodeWorker())
