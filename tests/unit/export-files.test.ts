import { Blob as NodeBlob, Buffer, File as NodeFile } from 'node:buffer'
import { parse } from 'exifr'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EXIF_OPTIONS, formatExif } from '../../src/lib/image/exif'
import type { ExportFormat, ExportOptions } from '../../src/lib/image/export'
import type { PalettePixels } from '../../src/lib/palette/extractor'
import { poetryOfNatureStyle } from '../../src/styles/poetry-of-nature/definition'
import { computePoetryOfNatureLayout } from '../../src/styles/poetry-of-nature/layout'
import {
  decodeSyntheticPixels, encodeSyntheticImage, SYNTHETIC_COLORS, SYNTHETIC_PRIVATE_MARKER,
} from '../fixtures/synthetic-images'

function jpegSize(bytes: Uint8Array): [number, number] {
  let offset = 2
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  while (offset < bytes.length) {
    expect(bytes[offset]).toBe(0xff)
    const marker = bytes[offset + 1]
    const length = view.getUint16(offset + 2)
    if (marker === 0xc0 || marker === 0xc2) return [view.getUint16(offset + 7), view.getUint16(offset + 5)]
    if (marker === 0xda || length < 2) break
    offset += 2 + length
  }
  throw new Error('No JPEG frame header')
}

interface PixelBitmap extends PalettePixels {
  close: ReturnType<typeof vi.fn>
}
class HardStopGradient {
  readonly stops: Array<{ offset: number; color: string }> = []
  constructor(readonly x0: number, readonly x1: number) {}
  addColorStop(offset: number, color: string) { this.stops.push({ offset, color }) }
  colorAt(x: number) {
    const position = (x - this.x0) / (this.x1 - this.x0)
    let color = this.stops[0]!.color
    for (const stop of this.stops) if (stop.offset <= position) color = stop.color
    return color
  }
}
function rgba(hex: string) {
  if (!/^#[\da-f]{6}$/iu.test(hex)) throw new Error(`Unsupported test canvas color: ${hex}`)
  return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16), 255]
}

/** Only the browser platform boundary is simulated. Rectangles, gradients and
 * drawImage copy real pixels; sharp encodes that backing buffer, never the source
 * container. Glyph metrics are approximate and fillText is recorded, not a font
 * rasterizer: this is a pipeline/privacy test, not a browser visual acceptance. */
class PixelContext {
  fillStyle: string | HardStopGradient = '#000000'
  font = '10px sans-serif'
  private data = new Uint8ClampedArray()
  constructor(readonly canvas: { width: number; height: number }) {}
  get pixels() {
    const size = this.canvas.width * this.canvas.height * 4
    if (this.data.length !== size) this.data = new Uint8ClampedArray(size)
    return this.data
  }
  save = vi.fn()
  restore = vi.fn()
  setTransform = vi.fn((...matrix: number[]) => { expect(matrix).toEqual([1, 0, 0, 1, 0, 0]) })
  measureText = vi.fn((text: string) => {
    const size = Number.parseFloat(/([\d.]+)px/u.exec(this.font)![1]!)
    return { width: text.length * size * 0.5, actualBoundingBoxAscent: size * 0.8, actualBoundingBoxDescent: size * 0.2 }
  })
  fillText = vi.fn()
  createLinearGradient = vi.fn((x0: number, y0: number, x1: number, y1: number) => {
    expect(y0).toBe(y1)
    return new HardStopGradient(x0, x1)
  })
  fillRect = vi.fn((x: number, y: number, width: number, height: number) => {
    const pixels = this.pixels
    for (let row = Math.max(0, Math.floor(y)); row < Math.min(this.canvas.height, Math.ceil(y + height)); row++) {
      for (let column = Math.max(0, Math.floor(x)); column < Math.min(this.canvas.width, Math.ceil(x + width)); column++) {
        const color = typeof this.fillStyle === 'string' ? this.fillStyle : this.fillStyle.colorAt(column + 0.5)
        pixels.set(rgba(color), (row * this.canvas.width + column) * 4)
      }
    }
  })
  getImageData = vi.fn((x: number, y: number, width: number, height: number) => {
    expect([width, height]).toEqual([1, 1])
    const offset = (y * this.canvas.width + x) * 4
    return { data: this.pixels.slice(offset, offset + 4) }
  })
  drawImage = vi.fn((bitmap: PixelBitmap, x: number, y: number, width: number, height: number) => {
    expect(bitmap.close).not.toHaveBeenCalled()
    const pixels = this.pixels
    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        const source = (Math.floor(row * bitmap.height / height) * bitmap.width + Math.floor(column * bitmap.width / width)) * 4
        pixels.set(bitmap.data.subarray(source, source + 4), ((y + row) * this.canvas.width + x + column) * 4)
      }
    }
  })
  async encode(type: string, quality?: number): Promise<Blob> {
    expect(type === 'image/jpeg' || type === 'image/png').toBe(true)
    expect(this.drawImage).toHaveBeenCalledOnce()
    expect(this.fillText).toHaveBeenCalled()
    expect(bitmaps).toHaveLength(1)
    expect(bitmaps[0]!.close).toHaveBeenCalledOnce()
    encoded.push({ type, quality, width: this.canvas.width, height: this.canvas.height })
    const image = sharp(Buffer.from(this.pixels), { raw: { width: this.canvas.width, height: this.canvas.height, channels: 4 } })
    const bytes = type === 'image/jpeg'
      ? await image.jpeg({ quality: Math.round(quality! * 100), chromaSubsampling: '4:4:4' }).toBuffer()
      : await image.png().toBuffer()
    return new NodeBlob([bytes], { type }) as unknown as Blob
  }
}
const contexts: PixelContext[] = []
const bitmaps: PixelBitmap[] = []
const encoded: Array<{ type: string; quality: number | undefined; width: number; height: number }> = []
class PixelCanvas {
  readonly context = new PixelContext(this)
  constructor(public width: number, public height: number) { contexts.push(this.context) }
  getContext(type: string) { expect(type).toBe('2d'); return this.context }
  convertToBlob({ type = 'image/png', quality }: ImageEncodeOptions) { return this.context.encode(type, quality) }
}
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
let renderExport: typeof import('../../src/lib/image/export').renderExport

beforeEach(async () => {
  contexts.length = 0; bitmaps.length = 0; encoded.length = 0
  vi.resetModules()
  ;({ renderExport } = await import('../../src/lib/image/export'))
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { load: vi.fn(async () => [{ family: 'Inter' }]), ready: Promise.resolve() },
  })
  vi.stubGlobal('OffscreenCanvas', PixelCanvas)
  vi.stubGlobal('createImageBitmap', vi.fn(async (source: File, options: ImageBitmapOptions) => {
    expect(options).toEqual({ imageOrientation: 'from-image' })
    const pixels = await decodeSyntheticPixels(new Uint8Array(await source.arrayBuffer()))
    const bitmap = { ...pixels, close: vi.fn(() => { bitmap.data.fill(0) }) }
    bitmaps.push(bitmap)
    return bitmap
  }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let context = contexts.find((entry) => entry.canvas === this)
    if (!context) { context = new PixelContext(this); contexts.push(context) }
    return context as unknown as CanvasRenderingContext2D
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback, type, quality) {
    const context = contexts.find((entry) => entry.canvas === this)!
    void context.encode(type!, quality).then(callback, () => callback(null))
  })
})
afterEach(() => {
  try {
    for (const { canvas } of contexts) expect([canvas.width, canvas.height]).toEqual([0, 0])
    for (const bitmap of bitmaps) expect(bitmap.close).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
    else Reflect.deleteProperty(document, 'fonts')
  }
})

const exportCases = [
  { name: 'export-100-q92.jpg', scale: 100, quality: 92, format: 'image/jpeg' },
  { name: 'export-50-q92.jpg', scale: 50, quality: 92, format: 'image/jpeg' },
  { name: 'export-50-q10.jpg', scale: 50, quality: 10, format: 'image/jpeg' },
  { name: 'export-50.png', scale: 50, quality: 92, format: 'image/png' },
] as const satisfies ReadonlyArray<ExportOptions & { name: string }>
const orientations = [
  { orientation: 1, width: 96, height: 64, corners: [0, 1, 2, 3] },
  { orientation: 3, width: 96, height: 64, corners: [3, 2, 1, 0] },
  { orientation: 6, width: 64, height: 96, corners: [2, 0, 3, 1] },
  { orientation: 8, width: 64, height: 96, corners: [1, 3, 0, 2] },
] as const

function expectPrivateSource(bytes: Uint8Array) {
  return parse(bytes).then((metadata: Record<string, unknown>) => {
    expect(metadata).toMatchObject({ latitude: 12.345, longitude: 67.89, ImageDescription: SYNTHETIC_PRIVATE_MARKER })
    expect(metadata.Orientation).toBeDefined()
    expect(metadata.Model).toBe('SYNTHETIC CAMERA')
  })
}
async function expectPrivateExport(bytes: Uint8Array, format: ExportFormat, width: number, height: number) {
  if (format === 'image/jpeg') {
    expect([...bytes.slice(0, 3)]).toEqual([255, 216, 255])
    expect(jpegSize(bytes)).toEqual([width, height])
  } else {
    expect([...bytes.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([width, height])
  }
  const metadata = await parse(bytes) as Record<string, unknown> | undefined
  // exifr also reports PNG's required IHDR fields; these are not original EXIF.
  if (format === 'image/jpeg') expect(metadata).toBeUndefined()
  else expect(metadata).toEqual({ ImageWidth: width, ImageHeight: height,
    BitDepth: 8, ColorType: 'RGB with Alpha', Compression: 'Deflate/Inflate', Filter: 'Adaptive', Interlace: 'Noninterlaced' })
  const content = Buffer.from(bytes)
  for (const marker of ['Exif\0\0', 'eXIf', 'P04-PRIVATE-METADATA', SYNTHETIC_PRIVATE_MARKER, 'http://ns.adobe.com/xap/1.0/']) {
    expect(content.includes(Buffer.from(marker))).toBe(false)
  }
  const decoded = await sharp(bytes).metadata()
  expect([decoded.width, decoded.height]).toEqual([width, height])
  for (const key of ['exif', 'xmp', 'iptc', 'orientation'] as const) expect(decoded[key]).toBeUndefined()
}

describe('synthetic source containers', () => {
  it.each(['jpeg', 'png'] as const)('starts from a small rotated %s with real EXIF, synthetic GPS and XMP', async (format) => {
    const bytes = new Uint8Array(await encodeSyntheticImage({ format, orientation: 6 }))
    const metadata = await sharp(bytes).metadata()
    expect(metadata).toMatchObject({ format, width: 96, height: 64, orientation: 6 })
    if (format === 'jpeg') expect(jpegSize(bytes)).toEqual([96, 64])
    expect(metadata.exif).toBeDefined()
    expect(metadata.xmp?.toString()).toContain(SYNTHETIC_PRIVATE_MARKER)
    await expectPrivateSource(bytes)
  })
})

describe.each(['offscreen', 'html-canvas'] as const)('production renderExport via %s: encoded size, pixels and metadata privacy', (path) => {
  it.each(['jpeg', 'png'].flatMap((sourceFormat) => orientations.flatMap((oriented) => exportCases.map((options) => ({
    sourceFormat: sourceFormat as 'jpeg' | 'png', ...oriented, ...options,
  })))))('$sourceFormat Orientation $orientation → $name has exact layout dimensions and no original EXIF/GPS/XMP', async ({ sourceFormat, orientation, width, height, corners, name, ...options }) => {
    if (path === 'html-canvas') vi.stubGlobal('OffscreenCanvas', undefined)
    const source = await encodeSyntheticImage({ format: sourceFormat, orientation })
    await expectPrivateSource(new Uint8Array(source))
    const file = new NodeFile([source], `synthetic-${orientation}.${sourceFormat}`, { type: `image/${sourceFormat}` }) as unknown as File
    const safeExif = await parse(new Uint8Array(source), EXIF_OPTIONS)
    const progress = vi.fn()
    const palette = ['#306090', '#30b050', '#e03040', '#e0c030']
    // No application module is mocked: decodeOriginal, layout, renderer, quality
    // handling, format verification and resource release all execute in production.
    const result = await renderExport({
      file, original: { width, height }, style: poetryOfNatureStyle,
      content: { ...poetryOfNatureStyle.defaultContent, ...formatExif(safeExif), title: 'SYNTHETIC EXPORT' },
      palette, options,
    }, new AbortController().signal, progress)
    const layout = computePoetryOfNatureLayout(width * options.scale / 100, height * options.scale / 100)
    expect(result).toMatchObject({ layout, path, format: options.format })
    expect(result.blob.type).toBe(options.format)
    expect(result.blob.size).toBeGreaterThan(0)
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0)
    expect(createImageBitmap).toHaveBeenCalledExactlyOnceWith(file, { imageOrientation: 'from-image' })
    expect(progress.mock.calls).toEqual([['decoding'], ['drawing'], ['encoding']])
    expect(encoded).toEqual([{ type: options.format, quality: options.format === 'image/jpeg' ? options.quality / 100 : undefined, ...layout.canvas }])
    expect(contexts).toHaveLength(1)
    const context = contexts[0]!
    expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(bitmaps[0], layout.photo.x, layout.photo.y, layout.photo.width, layout.photo.height)
    expect(context.fillText.mock.calls.flat().join(' ')).toContain('SYNTHETIC EXPORT')
    expect(context.fillText.mock.calls.flat().join(' ')).toContain('SYNTHETIC CAMERA')
    expect(context.createLinearGradient).toHaveBeenCalledOnce()
    expect(context.restore).toHaveBeenCalledOnce()
    const bytes = new Uint8Array(await result.blob.arrayBuffer())
    await expectPrivateExport(bytes, options.format, layout.canvas.width, layout.canvas.height)
    const output = await decodeSyntheticPixels(bytes)
    // Independent corner oracle: fail on a blank export, a missing source draw,
    // wrong placement, downscaled preview input, or duplicate/missing rotation.
    const points = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]] as const
    points.forEach(([x, y], index) => {
      const offset = ((layout.photo.y + Math.floor(y * layout.photo.height)) * output.width + layout.photo.x + Math.floor(x * layout.photo.width)) * 4
      const expected = SYNTHETIC_COLORS[corners[index]!]!
      for (let channel = 0; channel < 3; channel++) {
        expect(Math.abs(output.data[offset + channel]! - expected[channel]!), `${name}: corner ${index}, channel ${channel}`).toBeLessThanOrEqual(options.format === 'image/png' ? 2 : 35)
      }
      expect(output.data[offset + 3]).toBe(255)
    })
    if (options.format === 'image/png') {
      expect([...output.data.slice(0, 4)]).toEqual([252, 252, 250, 255])
      palette.forEach((color, index) => {
        const x = Math.floor(layout.palette.x + (index + 0.5) * layout.palette.width * (0.333 / 0.437) / palette.length)
        const y = Math.floor(layout.palette.y + layout.palette.height / 2)
        const offset = (y * output.width + x) * 4
        expect([...output.data.slice(offset, offset + 4)]).toEqual(rgba(color))
      })
    }
  })
})
