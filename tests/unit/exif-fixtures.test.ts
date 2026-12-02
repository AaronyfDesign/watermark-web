import { Blob as NodeBlob } from 'node:buffer'
import { parse } from 'exifr'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { EXIF_FIELDS, EXIF_OPTIONS, exifInput, formatExif } from '../../src/lib/image/exif'
import { encodeSyntheticImage, SYNTHETIC_ORIENTATIONS, SYNTHETIC_PRIVATE_MARKER } from '../fixtures/synthetic-images'

// Actual codecs + exifr parser: metadata is embedded in generated image bytes,
// not returned by a parser mock or copied from a photographer's image.
const formatted = {
  photographedAt: '2026.01.02 03:04:05', equipment: 'SYNTHETIC CAMERA',
  focalLength: '50mm', aperture: 'f/1.2', shutterSpeed: '1/800', iso: 'ISO800',
}
function expectSafeMetadata(metadata: Record<string, unknown>, orientation: number) {
  expect(metadata).toEqual({
    Orientation: orientation, DateTimeOriginal: '2026:01:02 03:04:05',
    Make: 'SYNTHETIC', Model: 'SYNTHETIC CAMERA',
    FocalLength: 50, FNumber: 1.2, ExposureTime: 1 / 800, ISO: 800,
  })
  expect(Object.keys(metadata).every((key) => EXIF_FIELDS.includes(key as typeof EXIF_FIELDS[number]))).toBe(true)
  expect(formatExif(metadata).photographedAt).toMatch(/^2026\./u)
  expect(formatExif(metadata)).toEqual(formatted)
  for (const key of ['GPSLatitude', 'GPSLongitude', 'latitude', 'longitude', 'ImageDescription', 'Copyright']) {
    expect(metadata).not.toHaveProperty(key)
  }
}

describe('real exifr 7.1.3 with synthetic image fixtures', () => {
  it.each(SYNTHETIC_ORIENTATIONS)('reads numeric Orientation %i and all photographic fields using only the whitelist', async (orientation) => {
    const bytes = await encodeSyntheticImage({ orientation })
    const source = await sharp(bytes).metadata()
    expect(source).toMatchObject({ format: 'jpeg', width: 96, height: 64, orientation })
    expect(source.exif).toBeDefined()
    expect(source.xmp?.toString()).toContain(SYNTHETIC_PRIVATE_MARKER)
    // Establish that excluded fields really exist, avoiding vacuous privacy checks.
    expect(await parse(new Uint8Array(bytes))).toMatchObject({
      latitude: 12.345, longitude: 67.89, ImageDescription: SYNTHETIC_PRIVATE_MARKER,
    })
    const metadata = await parse(new Uint8Array(bytes), EXIF_OPTIONS) as Record<string, unknown>
    expectSafeMetadata(metadata, orientation)
  })

  it.each(SYNTHETIC_ORIENTATIONS)('extracts a WebP EXIF chunk with Orientation %i then uses the same actual exifr whitelist', async (orientation) => {
    const bytes = await encodeSyntheticImage({ format: 'webp', orientation })
    expect(await sharp(bytes).metadata()).toMatchObject({ format: 'webp', width: 96, height: 64, orientation })
    const chunk = await exifInput(new NodeBlob([bytes]) as unknown as Blob)
    expect(chunk).toBeDefined()
    const metadata = await parse(new Uint8Array(await chunk!.arrayBuffer()), EXIF_OPTIONS) as Record<string, unknown>
    expectSafeMetadata(metadata, orientation)
  })

  it.each(['png', 'jpeg', 'webp'] as const)('returns no invented metadata for the no-EXIF %s', async (format) => {
    const bytes = await encodeSyntheticImage({ format, metadata: false })
    const source = await sharp(bytes).metadata()
    expect(source.exif).toBeUndefined()
    expect(source.xmp).toBeUndefined()
    const chunk = await exifInput(new NodeBlob([bytes]) as unknown as Blob)
    if (format === 'webp') expect(chunk).toBeUndefined()
    else expect(await parse(new Uint8Array(await chunk!.arrayBuffer()), EXIF_OPTIONS)).toBeUndefined()
    expect(formatExif({})).toEqual({ photographedAt: '', equipment: '', focalLength: '', aperture: '', shutterSpeed: '', iso: '' })
  })
})
