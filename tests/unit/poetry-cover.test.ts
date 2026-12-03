import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { poetryOfNatureStyle } from '../../src/styles/poetry-of-nature/definition'
import { computePoetryOfNatureLayout } from '../../src/styles/poetry-of-nature/layout'

const path = resolve('src/styles/poetry-of-nature/cover.webp')
const layout = computePoetryOfNatureLayout(1365, 2048)
const colors = ['#302015', '#6e756d', '#3a433e', '#c8bdb0', '#232328']

// Approved static artwork, not a dependency on the private source photograph.
// This pins the visually reviewed title, time, camera, parameters and credit.
const approvedSha256 = '542dae74f93b35a4ee41f8c138c0c9451ea0add24d466d32926205baef9e8fc3'
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

describe('authorized Poetry static cover', () => {
  it('resolves an existing optimized WebP with the full shared layout dimensions', async () => {
    expect(poetryOfNatureStyle.thumbnail).toMatch(/\/poetry-of-nature\/cover\.webp$/u)
    const bytes = await readFile(path)
    expect(bytes.length).toBeGreaterThan(100_000)
    expect(bytes.length).toBeLessThan(250_000)
    expect(sha256(bytes)).toBe(approvedSha256)
    const metadata = await sharp(bytes).metadata()
    expect(metadata).toMatchObject({ format: 'webp', ...layout.canvas, hasAlpha: false, hasProfile: false })
    expect(poetryOfNatureStyle.thumbnailDimensions).toEqual(layout.canvas)
    expect(layout.photo).toEqual({ x: 41, y: 253, width: 1365, height: 2048 })
    expect(Math.abs(1365 / 2048 - 5487 / 8230)).toBeLessThan(1 / 2048)
  })

  it('contains only a VP8 image chunk, with no EXIF, GPS, serial, XMP, IPTC, ICC or trailing payload', async () => {
    const bytes = await readFile(path)
    expect(bytes.toString('ascii', 0, 4)).toBe('RIFF')
    expect(bytes.toString('ascii', 8, 12)).toBe('WEBP')
    expect(bytes.readUInt32LE(4) + 8).toBe(bytes.length)
    let offset = 12
    const chunks: string[] = []
    while (offset < bytes.length) {
      expect(offset + 8).toBeLessThanOrEqual(bytes.length)
      const size = bytes.readUInt32LE(offset + 4)
      chunks.push(bytes.toString('ascii', offset, offset + 4))
      offset += 8 + size + (size % 2)
      expect(offset).toBeLessThanOrEqual(bytes.length)
    }
    expect(offset).toBe(bytes.length)
    expect(chunks).toEqual(['VP8 '])
    const metadata = await sharp(bytes).metadata()
    for (const key of ['exif', 'xmp', 'iptc', 'icc', 'orientation', 'comments'] as const) {
      expect(metadata[key]).toBeUndefined()
    }
    for (const marker of ['Exif\0\0', 'GPSLatitude', 'GPSLongitude', 'SerialNumber', 'MakerNote', 'http://ns.adobe.com', 'Photoshop']) {
      expect(bytes.includes(Buffer.from(marker))).toBe(false)
    }
  })

  it('retains five photo-derived swatches at the shared palette geometry', async () => {
    const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const strip = layout.palette
    colors.forEach((color, index) => {
      const x = Math.floor(strip.x + (index + 0.5) * strip.width / colors.length)
      const y = Math.floor(strip.y + strip.height / 2)
      const offset = (y * info.width + x) * info.channels
      const expected = color.match(/[a-f\d]{2}/giu)!.map((channel) => parseInt(channel, 16))
      expected.forEach((value, channel) => {
        expect(Math.abs(data[offset + channel]! - value)).toBeLessThanOrEqual(3)
      })
    })
  })

  it('preserves the reviewed ©️丁满 glyph pixels below parameters and outside the photograph', async () => {
    const signature = { left: 1325, top: 2515, width: 85, height: 36 }
    const parameters = layout.text.parameters!
    expect(signature.top).toBeGreaterThan(layout.photo.y + layout.photo.height)
    expect(signature.top).toBeGreaterThan(parameters.y + parameters.fontSize * 2)
    expect(signature.left + signature.width).toBeLessThan(layout.canvas.width)
    expect(signature.top + signature.height).toBeLessThan(layout.canvas.height)
    const pixels = await sharp(path).extract(signature).removeAlpha().raw().toBuffer()
    expect(sha256(pixels)).toBe('a38bb9c7b74ef0b516340ca9a727a2749260a351e6ec0ce34c2a0ff86ea96976')
    expect([...pixels].filter((value) => value < 180).length).toBeGreaterThan(500)
  })

  it('keeps the author and cover shooting data out of editable defaults and runtime modules', async () => {
    expect(poetryOfNatureStyle.defaultContent).toEqual({
      title: 'POETRY OF NATURE', photographedAt: '', equipment: '', focalLength: '',
      aperture: '', shutterSpeed: '', iso: '', paletteCount: 5,
    })
    for (const file of ['render.ts', 'layout.ts', 'content.ts', 'fields.ts']) {
      const source = await readFile(resolve('src/styles/poetry-of-nature', file), 'utf8')
      expect(source).not.toMatch(/丁满|©|2026\.11\.29|ISO640/u)
    }
  })
})
