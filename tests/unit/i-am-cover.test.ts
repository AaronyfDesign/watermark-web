import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

const path = resolve('src/styles/i-am-slogan/cover.webp')
const originalDimensions = { width: 2300, height: 1534 }

// Pin the reviewed full photograph, original I AM THE ONLY WITNESS artwork and credit.
// The private source PNG and the style definition are deliberately not test dependencies.
const approvedSha256 = '3319582f5e81a41639cd9f455b1afc7a6e725296e204ee113db058aea34e8cdb'
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

describe('authorized I AM static cover', () => {
  it('keeps the original dimensions and aspect ratio within the 100–200 KB budget', async () => {
    const bytes = await readFile(path)
    expect(bytes.length).toBeGreaterThanOrEqual(100_000)
    expect(bytes.length).toBeLessThanOrEqual(200_000)
    expect(bytes.length).toBe(192_230)
    expect(sha256(bytes)).toBe(approvedSha256)

    const metadata = await sharp(bytes).metadata()
    expect(metadata).toMatchObject({
      format: 'webp',
      ...originalDimensions,
      channels: 3,
      hasAlpha: false,
      hasProfile: false,
    })
    const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
    expect(info).toMatchObject({ ...originalDimensions, channels: 3 })
    expect(info.width / info.height).toBe(originalDimensions.width / originalDimensions.height)
    expect(data.length).toBe(originalDimensions.width * originalDimensions.height * 3)
  })

  it('contains only one VP8 image chunk, with no metadata, animation or trailing payload', async () => {
    const bytes = await readFile(path)
    expect(bytes.toString('ascii', 0, 4)).toBe('RIFF')
    expect(bytes.toString('ascii', 8, 12)).toBe('WEBP')
    expect(bytes.readUInt32LE(4) + 8).toBe(bytes.length)

    const chunks: string[] = []
    let offset = 12
    while (offset < bytes.length) {
      expect(offset + 8).toBeLessThanOrEqual(bytes.length)
      const size = bytes.readUInt32LE(offset + 4)
      expect(size).toBeGreaterThan(0)
      chunks.push(bytes.toString('ascii', offset, offset + 4))
      const payloadEnd = offset + 8 + size
      expect(payloadEnd).toBeLessThanOrEqual(bytes.length)
      if (size % 2) expect(bytes[payloadEnd]).toBe(0)
      offset = payloadEnd + (size % 2)
      expect(offset).toBeLessThanOrEqual(bytes.length)
    }
    expect(offset).toBe(bytes.length)
    // An allowlist also rejects unknown metadata chunks, not just EXIF/XMP/ICCP.
    expect(chunks).toEqual(['VP8 '])
  })

  it('exposes no EXIF, GPS, serial, XMP, IPTC, ICC, orientation or comments', async () => {
    const bytes = await readFile(path)
    const metadata = await sharp(bytes).metadata()
    for (const key of ['exif', 'xmp', 'iptc', 'icc', 'orientation', 'comments'] as const) {
      expect(metadata[key], key).toBeUndefined()
    }
    for (const marker of [
      'Exif\0\0', 'GPSLatitude', 'GPSLongitude', 'SerialNumber', 'MakerNote',
      'http://ns.adobe.com', 'Photoshop',
    ]) {
      expect(bytes.includes(Buffer.from(marker)), marker).toBe(false)
    }
  })

  it('preserves the reviewed bottom-right credit pixels inside the complete photograph', async () => {
    const signature = { left: 2025, top: 1445, width: 240, height: 60 }
    expect(signature.left).toBeGreaterThan(originalDimensions.width * 0.8)
    expect(signature.top).toBeGreaterThan(originalDimensions.height * 0.9)
    expect(signature.left + signature.width).toBeLessThan(originalDimensions.width)
    expect(signature.top + signature.height).toBeLessThan(originalDimensions.height)

    const pixels = await sharp(path).extract(signature).removeAlpha().raw().toBuffer()
    expect(sha256(pixels)).toBe('2110b6bfb9c3bff725564f298f33daee792443e5f88b320b34b7f8dc75b15fb3')
  })
})
