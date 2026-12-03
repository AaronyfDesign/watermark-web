import { Buffer } from 'node:buffer'
import sharp from 'sharp'
import { beforeAll, describe, expect, it } from 'vitest'
// @ts-expect-error The standalone browser pixel oracle intentionally has no TypeScript declaration.
import * as fixtures from '../browser/fixtures.mjs'

interface Size { width: number; height: number }
interface Raster extends Size { data: Buffer }
interface Point { x: number; y: number }
type Rgba = readonly [number, number, number, number]
type ExifKey = 'photographedAt' | 'equipment' | 'focalLength' | 'aperture' | 'shutterSpeed' | 'iso'
interface Difference {
  pixels: number; changed: number; substantive: number; ink: number; changedInk: number
  alphaChanged: number; alphaChangedPixelFraction: number; maxAlphaError: number; maxChannelError: number
  changedPixelFraction: number; meanChannelError: number; histogram: Record<string, number>
}
interface NoiseLimits {
  maxChannelError: number; maxChangedPixelFraction: number; maxAlphaError: number
  maxAlphaChangedPixelFraction?: number
}
type AlphaMode = 'exact' | 'scaled-rounding'
interface PngComparison {
  first: Size & { hash: string }; second: Size & { hash: string }; hashEqual: boolean; mode: string; alphaMode: AlphaMode
  pixels: Difference & { limits: NoiseLimits }
}
interface CropComparison {
  raw: PngComparison | null
  errors: { mean: number; maxTileMean: number; badPixelFraction: number }
  limits: { maxMeanError: number; maxTileMeanError: number; pixelThreshold: number; maxBadPixelFraction: number }
}
interface PixelOracles {
  verifyPoetryTextEdit(before: Buffer, after: Buffer, photo: Size, key: ExifKey): Promise<{
    key: ExifKey; changed: number; ink: number; inside: Difference
    outside: Difference & { limits: NoiseLimits }; beforeHash: string; afterHash: string
  }>
  comparePngReadback(before: Buffer, after: Buffer, options?: { premultiplied?: boolean; alphaMode?: AlphaMode }): Promise<PngComparison>
  comparePoetryTextRegions(before: Buffer, after: Buffer, photo: Size): Promise<Record<string, CropComparison>>
}
const { verifyPoetryTextEdit, comparePngReadback, comparePoetryTextRegions } = fixtures as PixelOracles

// Independent small coordinates, not imported application layout/rendering code.
// 400x300 photo + 12px sides + 74px header + 79px footer = 424x453 canvas.
// Marks are synthetic ink, not fonts/OCR or a claim of browser rendering fidelity.
const PHOTO = { width: 400, height: 300 }
const CANVAS = { width: 424, height: 453 }
const PAPER: Rgba = [252, 252, 250, 255]
const INK: Rgba = [24, 24, 24, 255]
const FIELD_POINTS: Record<ExifKey, Point> = {
  photographedAt: { x: 24, y: 52 }, equipment: { x: 230, y: 400 },
  focalLength: { x: 230, y: 425 }, aperture: { x: 260, y: 425 },
  shutterSpeed: { x: 290, y: 425 }, iso: { x: 320, y: 425 },
}
const CROP_POINTS = {
  title: { x: 24, y: 30 }, photographedAt: FIELD_POINTS.photographedAt,
  equipment: FIELD_POINTS.equipment, parameters: FIELD_POINTS.focalLength,
}
const FIELDS = Object.keys(FIELD_POINTS) as ExifKey[]
const CROPS = Object.entries(CROP_POINTS)
const NOISE_LIMITS = { maxChannelError: 2, maxChangedPixelFraction: 0.001, maxAlphaError: 0 }

function raster(size: Size, color: Rgba = PAPER): Raster {
  return { ...size, data: Buffer.alloc(size.width * size.height * 4).fill(Buffer.from(color)) }
}
function copy(image: Raster): Raster { return { width: image.width, height: image.height, data: Buffer.from(image.data) } }
function offset(image: Raster, { x, y }: Point): number {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) throw new RangeError('Synthetic pixel outside raster')
  return (y * image.width + x) * 4
}
function channel(image: Raster, point: Point, index: 0 | 1 | 2 | 3, value: number) {
  image.data[offset(image, point) + index] = value
}
function mark(image: Raster, point: Point, width = 3, height = 5, color: Rgba = INK) {
  for (let y = point.y; y < point.y + height; y++) {
    for (let x = point.x; x < point.x + width; x++) image.data.set(color, offset(image, { x, y }))
  }
}
function encode(image: Raster, compressionLevel: 0 | 9 = 9): Promise<Buffer> {
  return sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } })
    .png({ compressionLevel }).toBuffer()
}
function edited(key: ExifKey = 'photographedAt'): Raster {
  const image = copy(poetry), point = FIELD_POINTS[key]
  mark(image, { x: point.x + 6, y: point.y }, 4, 3) // Exactly 12 newly inked pixels.
  return image
}

const poetry = raster(CANVAS)
for (const point of [...Object.values(FIELD_POINTS), CROP_POINTS.title]) mark(poetry, point)
const plain = raster({ width: 100, height: 100 })
let poetryPng: Buffer, plainPng: Buffer
beforeAll(async () => {
  // Everything is encoded in memory; no original photos, files, browser or server.
  poetryPng = await encode(poetry)
  plainPng = await encode(plain)
})

describe('verifyPoetryTextEdit: real local ink versus bounded readback noise', () => {
  it.each(FIELDS)('accepts a real %s edit with sparse outside RGB1/RGB2 noise and exact alpha', async (key) => {
    const after = edited(key)
    channel(after, { x: 2, y: 2 }, 0, 253)
    channel(after, { x: 420, y: 450 }, 1, 254)
    const result = await verifyPoetryTextEdit(poetryPng, await encode(after), PHOTO, key)
    expect(result).toMatchObject({ key, changed: 12,
      inside: { substantive: 12, changedInk: 12, alphaChanged: 0, maxAlphaError: 0 },
      outside: { changed: 2, substantive: 0, maxChannelError: 2, alphaChanged: 0,
        histogram: { 1: 1, 2: 1 }, limits: NOISE_LIMITS } })
    expect(result.outside.changedPixelFraction).toBe(2 / result.outside.pixels)
    expect(result.outside.changedPixelFraction).toBeLessThan(0.001)
    expect(result.beforeHash).not.toBe(result.afterHash)
  })

  it('rejects an empty edit even when the existing text already contains ink', async () => {
    await expect(verifyPoetryTextEdit(poetryPng, poetryPng, PHOTO, 'photographedAt')).rejects.toThrow(/above the noise floor/u)
  })

  it('rejects noise-only edits to existing ink rather than counting RGB2 as edited text', async () => {
    const after = copy(poetry), point = FIELD_POINTS.photographedAt
    mark(after, point, 3, 5, [26, 24, 24, 255])
    channel(after, { x: 2, y: 2 }, 0, 253)
    await expect(verifyPoetryTextEdit(poetryPng, await encode(after), PHOTO, 'photographedAt')).rejects.toThrow(/above the noise floor/u)
  })

  it.each([4, 5])('requires at least five substantive changed-ink pixels (case %i)', async (count) => {
    const after = copy(poetry), point = FIELD_POINTS.photographedAt
    mark(after, { x: point.x + 6, y: point.y }, count, 1)
    const result = verifyPoetryTextEdit(poetryPng, await encode(after), PHOTO, 'photographedAt')
    if (count === 4) await expect(result).rejects.toThrow(/above the noise floor/u)
    else expect(await result).toMatchObject({ changed: 5, inside: { changedInk: 5 } })
  })

  it('rejects real RGB changes without changed ink, despite unchanged pre-existing ink', async () => {
    const after = copy(poetry), point = FIELD_POINTS.photographedAt
    mark(after, { x: point.x + 6, y: point.y }, 4, 3, [240, 240, 240, 255])
    await expect(verifyPoetryTextEdit(poetryPng, await encode(after), PHOTO, 'photographedAt')).rejects.toThrow(/no changed ink/u)
  })

  it('rejects a single outside RGB3 error even when the intended edit is valid', async () => {
    const after = edited()
    channel(after, { x: 2, y: 2 }, 0, 249)
    await expect(verifyPoetryTextEdit(poetryPng, await encode(after), PHOTO, 'photographedAt')).rejects.toThrow(/outside text region: RGB difference/u)
  })

  it('rejects dense outside RGB1 changes instead of treating unlimited low-bit errors as noise', async () => {
    const after = edited()
    for (let x = 0; x < 250; x++) channel(after, { x, y: 0 }, 0, 253)
    await expect(verifyPoetryTextEdit(poetryPng, await encode(after), PHOTO, 'photographedAt')).rejects.toThrow(/noise fraction exceeded/u)
  })

  it.each([['inside', FIELD_POINTS.photographedAt], ['outside', { x: 2, y: 2 }]] as const)(
    'rejects a one-level alpha change %s the edited region', async (_name, point) => {
      const after = edited()
      channel(after, point, 3, 254)
      await expect(verifyPoetryTextEdit(poetryPng, await encode(after), PHOTO, 'photographedAt')).rejects.toThrow(/transparent pixel/u)
    },
  )

  it('rejects a valid timestamp edit attributed to the wrong field', async () => {
    await expect(verifyPoetryTextEdit(poetryPng, await encode(edited()), PHOTO, 'equipment')).rejects.toThrow(/outside text region: RGB difference/u)
  })
})

describe('comparePngReadback: strict same-size visual equivalence', () => {
  it('accepts identical pixels even when PNG compression changes the encoded hash', async () => {
    const result = await comparePngReadback(plainPng, await encode(plain, 0))
    expect(result.hashEqual).toBe(false)
    expect(result.first.hash).not.toBe(result.second.hash)
    expect(result).toMatchObject({ mode: 'rgb-exact-alpha', pixels: {
      changed: 0, alphaChanged: 0, maxChannelError: 0, limits: NOISE_LIMITS,
    } })
  })

  it('accepts exactly 0.1% changed pixels with maximum RGB2 and retains noise statistics', async () => {
    const after = copy(plain)
    for (let x = 0; x < 10; x++) channel(after, { x, y: 0 }, 0, x % 2 ? 254 : 253)
    const result = await comparePngReadback(plainPng, await encode(after))
    expect(result.pixels).toMatchObject({ pixels: 10000, changed: 10, changedPixelFraction: 0.001,
      maxChannelError: 2, substantive: 0, alphaChanged: 0, histogram: { 0: 9990, 1: 5, 2: 5 } })
    expect(result.hashEqual).toBe(false)
  })

  it('rejects 11 low-bit changes in 10000 pixels (just beyond the fraction limit)', async () => {
    const after = copy(plain)
    for (let x = 0; x < 11; x++) channel(after, { x, y: 0 }, 0, 253)
    await expect(comparePngReadback(plainPng, await encode(after))).rejects.toThrow(/noise fraction exceeded/u)
  })

  it.each([false, true])('rejects a single RGB3 error with premultiplied=%s', async (premultiplied) => {
    const after = copy(plain)
    channel(after, { x: 0, y: 0 }, 0, 249)
    await expect(comparePngReadback(plainPng, await encode(after), { premultiplied })).rejects.toThrow(/exceeds readback noise/u)
  })

  it.each([0, 128, 255].flatMap((alpha) => [false, true].map((premultiplied) => ({ alpha, premultiplied }))))(
    'requires exact alpha=$alpha with premultiplied=$premultiplied', async ({ alpha, premultiplied }) => {
      const source = raster({ width: 100, height: 100 }, [80, 100, 120, alpha])
      const before = await encode(source), after = copy(source)
      expect((await comparePngReadback(before, before, { premultiplied })).pixels.alphaChanged).toBe(0)
      channel(after, { x: 0, y: 0 }, 3, alpha === 255 ? 254 : alpha + 1)
      await expect(comparePngReadback(before, await encode(after), { premultiplied })).rejects.toThrow(/alpha must remain exact/u)
    },
  )

  it('ignores hidden RGB only in premultiplied mode, without weakening alpha checks', async () => {
    const source = raster({ width: 100, height: 100 }, [80, 100, 120, 0]), after = copy(source)
    mark(after, { x: 0, y: 0 }, 1, 1, [200, 20, 0, 0])
    const before = await encode(source), changed = await encode(after)
    expect(await comparePngReadback(before, changed, { premultiplied: true })).toMatchObject({
      mode: 'premultiplied-rgb-exact-alpha', pixels: { changed: 0, alphaChanged: 0 },
    })
    await expect(comparePngReadback(before, changed)).rejects.toThrow(/exceeds readback noise/u)
  })

  it('does not round a premultiplied error just above 2 down into the allowed range', async () => {
    const source = raster({ width: 100, height: 100 }, [100, 100, 100, 128]), after = copy(source)
    channel(after, { x: 0, y: 0 }, 0, 104) // 4 * 128 / 255 > 2, not 2.
    await expect(comparePngReadback(await encode(source), await encode(after), { premultiplied: true })).rejects.toThrow(/exceeds readback noise/u)
  })

  it('rejects dimension changes rather than resizing away a geometry error', async () => {
    await expect(comparePngReadback(plainPng, await encode(raster({ width: 99, height: 100 })))).rejects.toMatchObject({ code: 'ERR_ASSERTION' })
  })

  it('rejects JPEG input rather than applying PNG readback tolerance to lossy pixels', async () => {
    const jpeg = await sharp(plainPng).jpeg().toBuffer()
    await expect(comparePngReadback(plainPng, jpeg)).rejects.toMatchObject({ code: 'ERR_ASSERTION' })
  })
})

describe('comparePngReadback: opt-in sparse alpha rounding for scaled I AM only', () => {
  // 100,000 pixels keeps these fixtures small while testing the exact 0.00001
  // fraction boundary: one alpha change is allowed, two must fail.
  const size = { width: 1000, height: 100 }
  const options = { premultiplied: true, alphaMode: 'scaled-rounding' } as const

  it.each([127, 129])('accepts one alpha=128→%i rounding pixel and preserves hashes/statistics', async (alpha) => {
    const source = raster(size, [0, 0, 0, 128]), after = copy(source)
    channel(after, { x: 0, y: 0 }, 3, alpha)
    const result = await comparePngReadback(await encode(source), await encode(after), options)
    expect(result).toMatchObject({ alphaMode: 'scaled-rounding', mode: 'premultiplied-rgb-scaled-alpha-rounding',
      hashEqual: false, pixels: { pixels: 100000, changed: 0, alphaChanged: 1,
        alphaChangedPixelFraction: 0.00001, maxAlphaError: 1,
        limits: { maxChannelError: 2, maxChangedPixelFraction: 0.001,
          maxAlphaError: 1, maxAlphaChangedPixelFraction: 0.00001 } } })
    expect(result.first.hash).not.toBe(result.second.hash)
    expect(result.pixels.histogram).toEqual({ 0: 100000 })
  })

  it('keeps default and explicit exact alpha strict even after a rounding-mode call', async () => {
    const source = raster(size, [0, 0, 0, 128]), after = copy(source)
    channel(after, { x: 0, y: 0 }, 3, 129)
    const before = await encode(source), changed = await encode(after)
    await expect(comparePngReadback(before, changed, options)).resolves.toMatchObject({ alphaMode: 'scaled-rounding' })
    await expect(comparePngReadback(before, changed)).rejects.toThrow(/alpha must remain exact/u)
    await expect(comparePngReadback(before, changed, { premultiplied: true })).rejects.toThrow(/alpha must remain exact/u)
    await expect(comparePngReadback(before, changed, { ...options, alphaMode: 'exact' })).rejects.toThrow(/alpha must remain exact/u)
  })

  it.each([126, 130])('rejects one alpha=128→%i error even with an acceptable changed fraction', async (alpha) => {
    const source = raster(size, [0, 0, 0, 128]), after = copy(source)
    channel(after, { x: 0, y: 0 }, 3, alpha)
    await expect(comparePngReadback(await encode(source), await encode(after), options)).rejects.toThrow(/alpha difference exceeds scaled rounding/u)
  })

  it.each([2, 1000])('rejects %i alpha-only changes despite RGB being identical', async (count) => {
    const source = raster(size, [0, 0, 0, 128]), after = copy(source)
    // The 1000-pixel case changes an entire row/region, not isolated roundoff.
    for (let x = 0; x < count; x++) channel(after, { x, y: 0 }, 3, 129)
    await expect(comparePngReadback(await encode(source), await encode(after), options)).rejects.toThrow(/alpha rounding fraction exceeded/u)
  })

  it('retains the existing RGB max=2 limit in rounding mode', async () => {
    const source = raster(size), after = copy(source)
    channel(after, { x: 0, y: 0 }, 3, 254)
    channel(after, { x: 10, y: 0 }, 0, 249) // RGB3 at an opaque pixel.
    await expect(comparePngReadback(await encode(source), await encode(after), options)).rejects.toThrow(/RGB difference exceeds readback noise/u)
  })

  it('retains the existing RGB fraction<=0.001 limit in rounding mode', async () => {
    const source = raster(size), after = copy(source)
    channel(after, { x: 0, y: 0 }, 3, 254)
    for (let x = 1; x <= 101; x++) channel(after, { x, y: 0 }, 0, 253)
    await expect(comparePngReadback(await encode(source), await encode(after), options)).rejects.toThrow(/noise fraction exceeded/u)
  })
})

describe('comparePoetryTextRegions: per-crop evidence cannot be diluted by the whole image', () => {
  it('accepts identical text and independently bounds sparse RGB2 noise in every text crop', async () => {
    const after = copy(poetry)
    for (const [, point] of CROPS) channel(after, { x: point.x + 10, y: point.y }, 0, 254)
    const result = await comparePoetryTextRegions(poetryPng, await encode(after), PHOTO)
    expect(Object.keys(result).sort()).toEqual(['equipment', 'parameters', 'photographedAt', 'title'])
    for (const crop of Object.values(result)) {
      expect(crop.raw).toMatchObject({ pixels: { changed: 1, maxChannelError: 2, alphaChanged: 0, limits: NOISE_LIMITS } })
      expect(crop.limits).toEqual({ maxMeanError: 0.01, maxTileMeanError: 0.1, pixelThreshold: 2, maxBadPixelFraction: 0 })
      expect(crop.errors.mean).toBeLessThanOrEqual(0.01)
      expect(crop.errors.maxTileMean).toBeLessThanOrEqual(0.1)
      expect(crop.errors.badPixelFraction).toBe(0)
    }
  })

  it.each(CROPS)('rejects stale or displaced %s ink in the actual PNG text crop', async (_name, point) => {
    const after = copy(poetry)
    mark(after, point, 3, 5, PAPER)
    mark(after, { x: point.x + 6, y: point.y })
    await expect(comparePoetryTextRegions(poetryPng, await encode(after), PHOTO)).rejects.toThrow(/exceeds readback noise/u)
  })

  it.each(CROPS)('rejects a one-level alpha change in the %s crop', async (_name, point) => {
    const after = copy(poetry)
    channel(after, point, 3, 254)
    await expect(comparePoetryTextRegions(poetryPng, await encode(after), PHOTO)).rejects.toThrow(/alpha must remain exact/u)
  })

  it('rejects concentrated crop noise even when its whole-frame fraction would pass', async () => {
    const after = copy(poetry), point = FIELD_POINTS.photographedAt
    // Timestamp crop has 404*28=11312 pixels: 12 is >0.1% of the crop,
    // yet only 0.00625% of the 424*453 canvas. No whole-image averaging escape.
    for (let x = point.x + 8; x < point.x + 20; x++) channel(after, { x, y: point.y }, 0, 253)
    const png = await encode(after)
    expect((await comparePngReadback(poetryPng, png)).pixels.changed).toBe(12)
    await expect(comparePoetryTextRegions(poetryPng, png, PHOTO)).rejects.toThrow(/noise fraction exceeded/u)
  })

  it('rejects mismatched preview/export dimensions before comparing crops', async () => {
    const smaller = await encode(raster({ width: CANVAS.width - 1, height: CANVAS.height }))
    await expect(comparePoetryTextRegions(poetryPng, smaller, PHOTO)).rejects.toThrow(/unscaled Poetry edit fixtures/u)
  })

  it('keeps JPEG text comparisons on their existing lossy thresholds, not PNG noise limits', async () => {
    const jpeg = await sharp(poetryPng).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer()
    const result = await comparePoetryTextRegions(poetryPng, jpeg, PHOTO)
    for (const crop of Object.values(result)) {
      expect(crop.raw).toBeNull()
      expect(crop.limits).toEqual({ maxMeanError: 8, maxTileMeanError: 18, pixelThreshold: 32, maxBadPixelFraction: 0.1 })
    }
  })
})
