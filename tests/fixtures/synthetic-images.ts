import { Buffer } from 'node:buffer'
import sharp from 'sharp'
import type { PalettePixels } from '../../src/lib/palette/extractor'
import { rgbaPixels } from './palette-samples'
import type { Rgba } from './palette-samples'

// Deliberately fictional metadata: no user photos, device identifiers or locations.
export const SYNTHETIC_PRIVATE_MARKER = 'P06-SYNTHETIC-PRIVATE-METADATA'
export const SYNTHETIC_ORIENTATIONS = [1, 3, 6, 8] as const
export type SyntheticOrientation = typeof SYNTHETIC_ORIENTATIONS[number]
export type SyntheticFormat = 'jpeg' | 'png' | 'webp'
export const SYNTHETIC_COLORS: readonly Rgba[] = [
  [224, 48, 64, 255], [48, 176, 80, 255],
  [48, 96, 208, 255], [224, 192, 48, 255],
]
export const orientationPixels = rgbaPixels(96, 64, (x, y) =>
  SYNTHETIC_COLORS[(y < 32 ? 0 : 2) + (x < 48 ? 0 : 1)]!)

interface SyntheticImageOptions {
  readonly pixels?: PalettePixels
  readonly format?: SyntheticFormat
  readonly orientation?: SyntheticOrientation
  readonly metadata?: boolean
}

/** Encode small deterministic pixels in memory; never read or write image files. */
export async function encodeSyntheticImage({
  pixels = orientationPixels, format = 'jpeg', orientation = 1, metadata = true,
}: SyntheticImageOptions = {}): Promise<Buffer> {
  let image = sharp(Buffer.from(pixels.data), {
    raw: { width: pixels.width, height: pixels.height, channels: 4 },
  })
  if (metadata) {
    image = image.withMetadata({ orientation }).withExif({
      IFD0: {
        Make: 'SYNTHETIC', Model: 'SYNTHETIC CAMERA',
        ImageDescription: SYNTHETIC_PRIVATE_MARKER, Copyright: SYNTHETIC_PRIVATE_MARKER,
      },
      IFD2: {
        DateTimeOriginal: '2026:01:02 03:04:05', FocalLength: '50/1',
        FNumber: '12/10', ExposureTime: '1/800', ISOSpeedRatings: '800',
      },
      // Arbitrary test coordinates, unrelated to any source photo or person.
      IFD3: {
        GPSLatitudeRef: 'N', GPSLatitude: '12/1 20/1 42/1',
        GPSLongitudeRef: 'E', GPSLongitude: '67/1 53/1 24/1',
      },
    }).withXmp(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:description="${SYNTHETIC_PRIVATE_MARKER}"/></rdf:RDF></x:xmpmeta>`)
  }
  if (format === 'jpeg') return image.jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer()
  if (format === 'webp') return image.webp({ lossless: true }).toBuffer()
  return image.png().toBuffer()
}

/** Native codec boundary for jsdom; production orientation/ownership logic stays real. */
export async function decodeSyntheticPixels(bytes: Uint8Array): Promise<PalettePixels> {
  const { data, info } = await sharp(bytes, { failOn: 'warning' })
    .autoOrient().ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height }
}
