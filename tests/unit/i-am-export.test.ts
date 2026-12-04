import { Blob as NodeBlob, Buffer, File as NodeFile } from 'node:buffer'
import { parse } from 'exifr'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoadedPhoto } from '../../src/lib/image/decode'
import { EXPORT_SCALES, renderExport } from '../../src/lib/image/export'
import type { ExportFormat, ExportRequest } from '../../src/lib/image/export'
import { renderPreview } from '../../src/lib/image/preview'
import { iAmSloganStyle } from '../../src/styles/i-am-slogan/definition'
import { createIAmInitialContent } from '../../src/styles/i-am-slogan/content'
import { renderIAmSlogan } from '../../src/styles/i-am-slogan/render'
import type { StyleContent } from '../../src/styles/types'
import { decodeSyntheticPixels, encodeSyntheticImage, SYNTHETIC_COLORS, SYNTHETIC_PRIVATE_MARKER } from '../fixtures/synthetic-images'

interface Pixels { width: number; height: number; data: Uint8ClampedArray }
interface Bitmap extends Pixels { close: ReturnType<typeof vi.fn> }
interface CanvasSize { width: number; height: number }
interface Operation { kind: string; args: (string | number)[]; color?: string; font?: string; spacing?: string }
const contexts: PixelContext[] = []
const bitmaps: Bitmap[] = []
const previewBitmaps: Bitmap[] = []
const encoded: { type: string; quality: number | undefined; width: number; height: number }[] = []
let target: HTMLCanvasElement
let onMeasure: (() => void) | undefined
let drawingFailure: Error | undefined
let encodingFailure: Error | undefined
let onEncode: (() => void) | undefined

function colorChannels(color: string): number[] {
  if (/^#[\da-f]{6}$/iu.test(color)) return [Number.parseInt(color.slice(1, 3), 16), Number.parseInt(color.slice(3, 5), 16), Number.parseInt(color.slice(5, 7), 16), 255]
  const rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/u.exec(color)
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4]) * 255]
  throw new Error(`Unsupported test color: ${color}`)
}

/** Platform boundary only: real source pixels are copied, overlaid and encoded.
 * Text calls/metrics are recorded, NOT rasterized into fake glyphs. This proves
 * pipeline, geometry, privacy and ownership, not browser font/antialias fidelity.
 * No production application function (decode/layout/render/export/preview) is mocked. */
class PixelContext {
  font = '10px sans-serif'
  fillStyle = '#000000'
  strokeStyle = '#000000'
  lineWidth = 1
  letterSpacing = '0px'
  wordSpacing = '0px'
  globalAlpha = 1
  globalCompositeOperation = 'source-over'
  readonly contextRequests: { type: string; settings: CanvasRenderingContext2DSettings | undefined }[] = []
  readonly contextArgumentCounts: number[] = []
  encodedPixels: Pixels | undefined
  readonly operations: Operation[] = []
  readonly stack: { font: string; fillStyle: string; strokeStyle: string; lineWidth: number; letterSpacing: string; wordSpacing: string; globalAlpha: number; globalCompositeOperation: string }[] = []
  private data = new Uint8ClampedArray()
  constructor(readonly canvas: CanvasSize) {}
  acquire(type: string, settings?: CanvasRenderingContext2DSettings) {
    expect(type).toBe('2d')
    // Record the first request by value, so later requests cannot repair it.
    this.contextRequests.push({ type, settings: settings && { ...settings } })
    return this
  }
  get pixels() {
    const length = this.canvas.width * this.canvas.height * 4
    if (this.data.length !== length) this.data = new Uint8ClampedArray(length)
    return this.data
  }
  save = vi.fn(() => {
    this.stack.push({ font: this.font, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth,
      letterSpacing: this.letterSpacing, wordSpacing: this.wordSpacing, globalAlpha: this.globalAlpha, globalCompositeOperation: this.globalCompositeOperation })
  })
  restore = vi.fn(() => {
    const state = this.stack.pop()
    if (!state) throw new Error('Unbalanced Canvas restore')
    Object.assign(this, state)
  })
  setTransform = vi.fn((...matrix: number[]) => { expect(matrix).toEqual([1, 0, 0, 1, 0, 0]) })
  setLineDash = vi.fn((dash: number[]) => { expect(dash).toEqual([]) })
  measureText = vi.fn((text: string): TextMetrics => {
    onMeasure?.()
    const size = Number(/([\d.e+-]+)px/u.exec(this.font)![1])
    const count = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)).length
    const width = count * size * 0.55 + Math.max(0, count - 1) * Number.parseFloat(this.letterSpacing)
    return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: size * 0.8, actualBoundingBoxDescent: size * 0.2 } as TextMetrics
  })
  fillText = vi.fn((text: string, x: number, y: number) => {
    if (drawingFailure) throw drawingFailure
    this.operations.push({ kind: 'text', args: [text, x, y], font: this.font, color: this.fillStyle, spacing: this.letterSpacing })
  })
  clearRect = vi.fn((x: number, y: number, width: number, height: number) => {
    this.operations.push({ kind: 'clear', args: [x, y, width, height] })
    this.paintRect(x, y, width, height, [0, 0, 0, 0], true)
  })
  fillRect = vi.fn((x: number, y: number, width: number, height: number) => {
    this.operations.push({ kind: 'fill', args: [x, y, width, height], color: this.fillStyle })
    this.paintRect(x, y, width, height, colorChannels(this.fillStyle))
  })
  strokeRect = vi.fn((x: number, y: number, width: number, height: number) => {
    this.operations.push({ kind: 'stroke', args: [x, y, width, height, this.lineWidth], color: this.strokeStyle })
    const half = this.lineWidth / 2
    const color = colorChannels(this.strokeStyle)
    this.paintRect(x - half, y - half, width + this.lineWidth, this.lineWidth, color)
    this.paintRect(x - half, y + height - half, width + this.lineWidth, this.lineWidth, color)
    this.paintRect(x - half, y + half, this.lineWidth, Math.max(0, height - this.lineWidth), color)
    this.paintRect(x + width - half, y + half, this.lineWidth, Math.max(0, height - this.lineWidth), color)
  })
  private paintRect(x: number, y: number, width: number, height: number, color: number[], replace = false) {
    const pixels = this.pixels
    for (let row = Math.max(0, Math.ceil(y - 0.5)); row < Math.min(this.canvas.height, Math.ceil(y + height - 0.5)); row++) {
      for (let column = Math.max(0, Math.ceil(x - 0.5)); column < Math.min(this.canvas.width, Math.ceil(x + width - 0.5)); column++) {
        const offset = (row * this.canvas.width + column) * 4
        if (replace || color[3] === 255) pixels.set(color, offset)
        else {
          const alpha = color[3]! / 255
          const oldAlpha = pixels[offset + 3]! / 255
          const resultAlpha = alpha + oldAlpha * (1 - alpha)
          for (let channel = 0; channel < 3; channel++) pixels[offset + channel] = resultAlpha ? (color[channel]! * alpha + pixels[offset + channel]! * oldAlpha * (1 - alpha)) / resultAlpha : 0
          pixels[offset + 3] = resultAlpha * 255
        }
      }
    }
  }
  getImageData = vi.fn((x: number, y: number, width: number, height: number) => {
    // The export capacity probe is legitimate; palette extraction is not.
    expect([x, y, width, height]).toEqual([this.canvas.width - 1, this.canvas.height - 1, 1, 1])
    const offset = (y * this.canvas.width + x) * 4
    return { data: this.pixels.slice(offset, offset + 4) }
  })
  drawImage = vi.fn((source: Bitmap | CanvasSize, x: number, y: number, width = source.width, height = source.height) => {
    const sourceContext = contexts.find((context) => context.canvas === source)
    const data = sourceContext ? sourceContext.pixels : (source as Bitmap).data
    if ('close' in source) expect(source.close).not.toHaveBeenCalled()
    expect(data).toBeDefined()
    this.operations.push({ kind: 'image', args: [x, y, width, height] })
    const pixels = this.pixels
    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        const offset = (Math.floor(row * source.height / height) * source.width + Math.floor(column * source.width / width)) * 4
        pixels.set(data.subarray(offset, offset + 4), ((y + row) * this.canvas.width + x + column) * 4)
      }
    }
  })
  async encode(type: string, quality?: number): Promise<Blob> {
    // Contract guard for this test boundary, not a simulation of browser GPU/CPU
    // rasterization. Sharp alone would remain deterministic if the hint vanished.
    expect(this.contextRequests).toEqual([{ type: '2d', settings: { willReadFrequently: true } }])
    expect(this.contextArgumentCounts).toEqual([2])
    expect(this.drawImage).toHaveBeenCalledOnce()
    expect(this.fillText).toHaveBeenCalled()
    for (const bitmap of bitmaps) expect(bitmap.close).toHaveBeenCalledOnce()
    onEncode?.()
    if (encodingFailure) throw encodingFailure
    encoded.push({ type, quality, width: this.canvas.width, height: this.canvas.height })
    this.encodedPixels = { width: this.canvas.width, height: this.canvas.height, data: this.pixels.slice() }
    const image = sharp(Buffer.from(this.encodedPixels.data), { raw: { width: this.canvas.width, height: this.canvas.height, channels: 4 } })
    const bytes = type === 'image/jpeg' ? await image.jpeg({ quality: Math.round(quality! * 100), chromaSubsampling: '4:4:4' }).toBuffer() : await image.png().toBuffer()
    return new NodeBlob([bytes], { type }) as unknown as Blob
  }
}

class PixelCanvas {
  readonly context = new PixelContext(this)
  constructor(public width: number, public height: number) { contexts.push(this.context) }
  getContext(type: string, settings?: CanvasRenderingContext2DSettings) {
    this.context.contextArgumentCounts.push(arguments.length)
    return this.context.acquire(type, settings)
  }
  convertToBlob({ type = 'image/png', quality }: ImageEncodeOptions) { return this.context.encode(type, quality) }
}

const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
const localFontLoad = vi.fn(() => { throw new Error('I AM must not load Poetry fonts') })
const forbiddenExternal = vi.fn(() => { throw new Error('No network, Worker, or remote font work') })
const releasePreview = vi.fn()
const decodeBitmap = vi.fn(async (file: File, options: ImageBitmapOptions) => {
  expect(options).toEqual({ imageOrientation: 'from-image' })
  const pixels = await decodeSyntheticPixels(new Uint8Array(await file.arrayBuffer()))
  const originalPixels = pixels.data.slice()
  const bitmap = Object.freeze({ ...pixels, close: vi.fn(() => {
    // Detect any in-place edits to the original and make use-after-close visible.
    expect(bitmap.data).toEqual(originalPixels)
    bitmap.data.fill(0)
  }) })
  bitmaps.push(bitmap)
  return bitmap as unknown as ImageBitmap
})

function setFonts(ready: Promise<void>) {
  Object.defineProperty(document, 'fonts', { configurable: true, value: { ready, load: localFontLoad } })
}
function contextFor(canvas: CanvasSize) {
  const context = contexts.find((entry) => entry.canvas === canvas)
  if (!context) throw new Error('Missing test canvas context')
  return context
}
function buffers() { return contexts.filter(({ canvas }) => canvas !== target) }
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function guardedContent(statement = 'SLOGAN', extra: StyleContent = {}): StyleContent {
  const content = { statement, position: 'center', watermarkScale: 100, backing: false, backingOpacity: 50, ...extra }
  for (const key of ['photographedAt', 'equipment', 'focalLength', 'aperture', 'shutterSpeed', 'iso', 'gps', 'latitude', 'longitude', 'paletteCount']) {
    Object.defineProperty(content, key, { get: () => { throw new Error(`Unexpected metadata read: ${key}`) } })
  }
  return Object.freeze(content)
}
const palette = new Proxy([] as string[], { get: () => { throw new Error('I AM must not inspect palette data') } })
function requestFor(file: File, width = 96, height = 64): ExportRequest {
  expect(iAmSloganStyle.exportRaster).toBe('readback')
  return Object.freeze({ file, original: Object.freeze({ width, height }), style: iAmSloganStyle, content: guardedContent(), palette,
    options: Object.freeze({ scale: 100, format: 'image/png', quality: 92 }) })
}
async function sourceFile(orientation: 1 | 3 | 6 | 8 = 1, format: 'jpeg' | 'png' = 'jpeg') {
  return new NodeFile([await encodeSyntheticImage({ orientation, format })], 'synthetic-private-photo.jpg', { type: `image/${format}` }) as unknown as File
}
async function loadedPhoto(file: File, width = 48, height = 32): Promise<LoadedPhoto> {
  const { data, info } = await sharp(Buffer.from(await file.arrayBuffer())).autoOrient().resize(width, height, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const bitmap = Object.freeze({ width: info.width, height: info.height, data: new Uint8ClampedArray(data), close: vi.fn() })
  previewBitmaps.push(bitmap)
  const photo: LoadedPhoto = { file, original: Object.freeze({ width: 96, height: 64 }), preview: Object.freeze({ width, height }),
    bitmap: bitmap as unknown as ImageBitmap, metadata: {}, orientation: 1, decodeMs: 1, decodePath: 'bitmap-resize', release: releasePreview }
  Object.defineProperty(photo, 'metadata', { get: () => { throw new Error('Preview must not read EXIF content') } })
  return Object.freeze(photo)
}

beforeEach(() => {
  contexts.length = 0; bitmaps.length = 0; previewBitmaps.length = 0; encoded.length = 0
  onMeasure = undefined; drawingFailure = undefined; encodingFailure = undefined; onEncode = undefined
  setFonts(Promise.resolve())
  vi.stubGlobal('OffscreenCanvas', PixelCanvas)
  vi.stubGlobal('createImageBitmap', decodeBitmap)
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'Worker', 'FontFace']) vi.stubGlobal(name, forbiddenExternal)
  vi.spyOn(URL, 'createObjectURL')
  vi.spyOn(URL, 'revokeObjectURL')
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, type, settings) {
    let context = contexts.find((entry) => entry.canvas === this)
    if (!context) { context = new PixelContext(this); contexts.push(context) }
    context.contextArgumentCounts.push(arguments.length)
    return context.acquire(type, settings) as unknown as CanvasRenderingContext2D
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback, type, quality) {
    void contextFor(this).encode(type!, quality).then(callback, () => callback(null))
  })
  target = document.createElement('canvas')
  target.width = 0; target.height = 0
})

afterEach(() => {
  try {
    for (const context of buffers()) {
      expect([context.canvas.width, context.canvas.height]).toEqual([0, 0])
      expect(context.pixels).toHaveLength(0)
      expect(context.stack).toEqual([])
    }
    for (const bitmap of bitmaps) expect(bitmap.close).toHaveBeenCalledOnce()
    for (const bitmap of previewBitmaps) expect(bitmap.close).not.toHaveBeenCalled()
    expect(releasePreview).not.toHaveBeenCalled()
    expect(localFontLoad).not.toHaveBeenCalled()
    expect(forbiddenExternal).not.toHaveBeenCalled()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
    else Reflect.deleteProperty(document, 'fonts')
  }
})

const orientations = [
  { orientation: 1, width: 96, height: 64, corners: [0, 1, 2, 3] },
  { orientation: 3, width: 96, height: 64, corners: [3, 2, 1, 0] },
  { orientation: 6, width: 64, height: 96, corners: [2, 0, 3, 1] },
  { orientation: 8, width: 64, height: 96, corners: [1, 3, 0, 2] },
] as const

async function expectPrivateOutput(blob: Blob, format: ExportFormat, width: number, height: number) {
  const bytes = Buffer.from(await blob.arrayBuffer())
  expect(blob.type).toBe(format)
  const metadata = await sharp(bytes).metadata()
  expect([metadata.width, metadata.height]).toEqual([width, height])
  expect(metadata.format).toBe(format === 'image/jpeg' ? 'jpeg' : 'png')
  for (const key of ['exif', 'xmp', 'iptc', 'orientation'] as const) expect(metadata[key]).toBeUndefined()
  const parsed = await parse(new Uint8Array(bytes)) as Record<string, unknown> | undefined
  for (const key of ['GPSLatitude', 'GPSLongitude', 'latitude', 'longitude', 'Make', 'Model', 'ImageDescription', 'DateTimeOriginal', 'Orientation']) expect(parsed?.[key]).toBeUndefined()
  for (const marker of ['Exif\0\0', 'eXIf', 'http://ns.adobe.com/xap/1.0/', 'SYNTHETIC CAMERA', SYNTHETIC_PRIVATE_MARKER]) expect(bytes.includes(Buffer.from(marker))).toBe(false)
  return decodeSyntheticPixels(bytes)
}

function expectCorners(output: Pixels, corners: readonly number[], tolerance: number) {
  for (const [index, [x, y]] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].entries()) {
    const offset = (Math.floor(y! * output.height) * output.width + Math.floor(x! * output.width)) * 4
    for (let channel = 0; channel < 3; channel++) expect(Math.abs(output.data[offset + channel]! - SYNTHETIC_COLORS[corners[index]!]![channel]!)).toBeLessThanOrEqual(tolerance)
    expect(output.data[offset + 3]).toBe(255)
  }
}

const exportCases = EXPORT_SCALES.flatMap((scale) => (['image/png', 'image/jpeg'] as const).map((format) => ({ scale, format })))
const backingPhoto = { width: 384, height: 256 }
const backingPhotoColor = [80, 120, 160, 255] as const
async function backingSourceFile() {
  // Even at 25%, the right-hand interior contains actual pixels inside the border.
  const data = new Uint8ClampedArray(backingPhoto.width * backingPhoto.height * 4)
  for (let offset = 0; offset < data.length; offset += 4) data.set(backingPhotoColor, offset)
  return new NodeFile([await encodeSyntheticImage({ pixels: { ...backingPhoto, data }, format: 'png', metadata: false })], 'backing.png', { type: 'image/png' }) as unknown as File
}
async function exportSnapshot(request: ExportRequest) {
  const result = await renderExport(request, new AbortController().signal)
  const context = buffers().at(-1)!
  expect(context.encodedPixels).toBeDefined()
  const bytes = Buffer.from(await result.blob.arrayBuffer())
  const output = await decodeSyntheticPixels(bytes)
  expect([output.width, output.height]).toEqual([result.layout.canvas.width, result.layout.canvas.height])
  return { result, context, raw: context.encodedPixels!, bytes, output }
}
function expectExactPixels(actual: Pixels, expected: Pixels) {
  expect([actual.width, actual.height]).toEqual([expected.width, expected.height])
  expect(Buffer.from(actual.data).equals(Buffer.from(expected.data))).toBe(true)
}
function expectExactExport(actual: Awaited<ReturnType<typeof exportSnapshot>>, expected: Awaited<ReturnType<typeof exportSnapshot>>) {
  expectExactPixels(actual.raw, expected.raw)
  expect(actual.bytes.equals(expected.bytes)).toBe(true)
  expectExactPixels(actual.output, expected.output)
}

describe.each(['offscreen', 'html-canvas'] as const)('real I AM pipelines via %s', (path) => {
  beforeEach(() => { if (path === 'html-canvas') vi.stubGlobal('OffscreenCanvas', undefined) })

  it.each(orientations.flatMap((oriented) => (['image/jpeg', 'image/png'] as const).flatMap((format) => ([100, 75, 50, 25] as const).map((scale) => ({ ...oriented, format, scale })))))('exports orientation $orientation, $format, $scale% with original dimensions and no source metadata', async ({ orientation, width, height, corners, format, scale }) => {
    const file = await sourceFile(orientation, format === 'image/png' ? 'png' : 'jpeg')
    const sourceBytes = Buffer.from(await file.arrayBuffer())
    const sourceMetadata = await sharp(sourceBytes).metadata()
    expect(sourceMetadata.exif).toBeDefined()
    expect(sourceMetadata.xmp?.toString()).toContain(SYNTHETIC_PRIVATE_MARKER)
    expect(await parse(new Uint8Array(sourceBytes))).toMatchObject({ latitude: 12.345, longitude: 67.89, Model: 'SYNTHETIC CAMERA' })
    const renderer = vi.spyOn(iAmSloganStyle, 'render') // Call-through, never a no-op substitute.
    const request = requestFor(file, width, height)
    const progress = vi.fn()
    const extraPreview = Object.freeze({ width: 12, height: 8, close: vi.fn() })
    const result = await renderExport({ ...request, options: { scale, format, quality: 92 },
      ...{ bitmap: extraPreview, preview: { width: 12, height: 8 }, url: 'blob:wrong-preview' } }, new AbortController().signal, progress)
    const w = Math.max(1, Math.round(width * scale / 100))
    const h = Math.max(1, Math.round(height * scale / 100))
    expect(result.layout.canvas).toEqual({ width: w, height: h })
    expect(result.layout.photo).toEqual({ x: 0, y: 0, width: w, height: h })
    expect(result.path).toBe(path)
    expect(result.format).toBe(format)
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0)
    expect(decodeBitmap).toHaveBeenCalledExactlyOnceWith(file, { imageOrientation: 'from-image' })
    expect(renderer).toHaveBeenCalledOnce()
    expect(renderer.mock.calls[0]![0].bitmap).toBe(bitmaps[0])
    expect(renderer.mock.calls[0]![0].palette).toBe(palette)
    expect(renderer.mock.calls[0]![0].content).toBe(request.content)
    const context = buffers()[0]!
    expect(buffers()).toHaveLength(1)
    expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(bitmaps[0], 0, 0, w, h)
    expect(context.clearRect).toHaveBeenCalledExactlyOnceWith(0, 0, w, h)
    expect(context.getImageData).toHaveBeenCalledExactlyOnceWith(w - 1, h - 1, 1, 1)
    expect(context.operations.filter(({ kind }) => kind === 'text').map(({ args }) => args[0])).toEqual(['I AM', 'SLOGAN'])
    expect(context.save).toHaveBeenCalledOnce()
    expect(context.restore).toHaveBeenCalledOnce()
    expect(encoded).toEqual([{ type: format, quality: format === 'image/jpeg' ? 0.92 : undefined, width: w, height: h }])
    expect(progress.mock.calls).toEqual([['decoding'], ['drawing'], ['encoding']])
    expect(extraPreview.close).not.toHaveBeenCalled()
    expect(Buffer.from(await file.arrayBuffer())).toEqual(sourceBytes)
    const output = await expectPrivateOutput(result.blob, format, w, h)
    expectCorners(output, corners, format === 'image/png' ? 2 : 35)
    // Small metadata fixtures validate the pipeline, not the simultaneous
    // readability/2px-border/86%-width requirements at tiny output sizes.
  })

  it.each([
    { scale: 100, width: 193, height: 129 }, { scale: 75, width: 145, height: 97 },
    { scale: 50, width: 97, height: 65 }, { scale: 25, width: 48, height: 32 },
  ] as const)('rounds odd originals independently at $scale%, never from the preview or DPR', async ({ scale, width, height }) => {
    vi.stubGlobal('devicePixelRatio', 3)
    const data = new Uint8ClampedArray(193 * 129 * 4)
    for (let index = 0; index < data.length; index += 4) data.set([40, 80, 120, 255], index)
    const file = new NodeFile([await encodeSyntheticImage({ pixels: { width: 193, height: 129, data }, format: 'png' })], 'odd.png', { type: 'image/png' }) as unknown as File
    const result = await renderExport({ ...requestFor(file, 193, 129), options: { scale, format: 'image/png', quality: 92 } }, new AbortController().signal)
    expect(result.layout.canvas).toEqual({ width, height })
    await expectPrivateOutput(result.blob, 'image/png', width, height)
  })

  it.each([
    { statement: 'go', position: 'upper', watermarkScale: 50, backing: false, expected: 'GO' },
    { statement: '  ', position: 'center', watermarkScale: 150, backing: true, expected: '' },
    { statement: '山 e\u0301 👩‍💻', position: 'lower', watermarkScale: 150, backing: true, expected: '山 E\u0301 👩‍💻' },
    { statement: 'w'.repeat(120), position: 'center', watermarkScale: 100, backing: false, expected: 'W'.repeat(120) },
    ...[false, true].flatMap((backing) => [0, 50, 100].map((backingOpacity) => ({
      statement: 'go', position: 'center', watermarkScale: 100, backing, backingOpacity, expected: 'GO',
    }))),
  ])('uses the same live renderer and commands for matching preview/export pixels: $position / $expected', async ({ expected, ...content }) => {
    expect(iAmSloganStyle.render).toBe(renderIAmSlogan)
    const renderer = vi.spyOn(iAmSloganStyle, 'render')
    const file = await sourceFile()
    const photo = await loadedPhoto(file)
    const originalPreview = previewBitmaps[0]!.data.slice()
    const values = guardedContent(content.statement, content)
    const timings = await renderPreview(photo, iAmSloganStyle, values, new AbortController().signal, palette, target)
    expect([target.width, target.height]).toEqual([48, 32])
    for (const value of Object.values(timings)) expect(value).toBeGreaterThanOrEqual(0)
    expect(encoded).toEqual([])
    expect(decodeBitmap).not.toHaveBeenCalled()
    const preview = buffers()[0]!
    expect(preview.contextRequests).toEqual([{ type: '2d', settings: undefined }])
    expect(preview.contextArgumentCounts).toEqual([1])
    expect(contextFor(target).contextRequests).toEqual([{ type: '2d', settings: undefined }])
    expect(contextFor(target).contextArgumentCounts).toEqual([1])
    expect(preview.getImageData).not.toHaveBeenCalled()
    expect(contextFor(target).drawImage).toHaveBeenCalledExactlyOnceWith(preview.canvas, 0, 0)
    expect(contextFor(target).globalCompositeOperation).toBe('copy')
    const result = await renderExport({ ...requestFor(file), content: values, options: { scale: 50, format: 'image/png', quality: 92 } }, new AbortController().signal)
    const exported = buffers()[1]!
    expect(renderer).toHaveBeenCalledTimes(2)
    expect(renderer.mock.calls[0]![0].bitmap).toBe(photo.bitmap)
    expect(renderer.mock.calls[1]![0].bitmap).toBe(bitmaps[0])
    expect(renderer.mock.calls[0]![0].layout).toEqual(renderer.mock.calls[1]![0].layout)
    expect(renderer.mock.calls[0]![0].fonts.family).toBe(renderer.mock.calls[1]![0].fonts.family)
    expect(renderer.mock.calls[0]![0].fonts.family).toContain('sans-serif')
    // Ignore only the documented pre-render capacity probe; all renderer commands
    // (photo, clear, fills, stroke, fonts, spacing, text and coordinates) must match.
    expect(exported.operations.slice(exported.operations.findIndex(({ kind }) => kind === 'clear'))).toEqual(preview.operations)
    expect(preview.operations.filter(({ kind }) => kind === 'text').map(({ args }) => args[0])).toEqual(expected ? ['I AM', expected] : ['I AM'])
    const opacity = content.backing && expected ? Number(values.backingOpacity) / 100 : 0
    const backingColors = preview.operations.filter(({ kind, color }) => kind === 'fill' && color?.startsWith('rgba(')).map(({ color }) => color)
    expect(backingColors).toEqual(opacity > 0 ? [`rgba(0, 0, 0, ${opacity})`] : [])
    expect(previewBitmaps[0]!.data).toEqual(originalPreview)
    expect(result.layout.canvas).toEqual({ width: 48, height: 32 })
  })

  it.each(exportCases)('keeps disabled and zero-opacity backing exactly equivalent in raw pixels and $format bytes at $scale%', async ({ scale, format }) => {
    const file = await backingSourceFile()
    const request = { ...requestFor(file, backingPhoto.width, backingPhoto.height), options: { scale, format, quality: 92 } }
    const baseline = await exportSnapshot({ ...request, content: guardedContent('SLOGAN', { backing: false, backingOpacity: 50 }) })
    expect(baseline.result).toMatchObject({ path, format })
    expect(baseline.raw.data.slice(0, 4)).toEqual(new Uint8ClampedArray(backingPhotoColor))
    // Eight independent canvases, including repeated controls between settings.
    // Compare within one format/scale; JPEG is not expected to equal raw or PNG.
    const cases = [
      { backing: true, backingOpacity: 0 }, { backing: false, backingOpacity: 0 },
      { backing: false, backingOpacity: 100 }, { backing: false, backingOpacity: 50 },
      { backing: true, backingOpacity: 0 }, { backing: false, backingOpacity: 100 },
      { backing: false, backingOpacity: 50 },
    ]
    for (const content of cases) {
      const current = await exportSnapshot({ ...request, content: guardedContent('SLOGAN', content) })
      expect(current.context).not.toBe(baseline.context)
      expect(current.result).toMatchObject({ path, format, layout: baseline.result.layout })
      expect(current.context.operations.filter(({ kind, color }) => kind === 'fill' && color?.startsWith('rgba('))).toEqual([])
      expectExactExport(current, baseline)
    }
    expect(buffers()).toHaveLength(8)
    expect(encoded).toHaveLength(8)
    expect(new Set(buffers().map(({ canvas }) => canvas)).size).toBe(8)
  })

  it.each(exportCases)('changes real interior pixels at backing 50/100 and exactly restores $format at $scale%', async ({ scale, format }) => {
    const file = await backingSourceFile()
    const request = { ...requestFor(file, backingPhoto.width, backingPhoto.height), options: { scale, format, quality: 92 } }
    const baseline = await exportSnapshot({ ...request, content: guardedContent('SLOGAN', { backing: true, backingOpacity: 0 }) })
    const partial = await exportSnapshot({ ...request, content: guardedContent('SLOGAN', { backing: true, backingOpacity: 50 }) })
    const opaque = await exportSnapshot({ ...request, content: guardedContent('SLOGAN', { backing: true, backingOpacity: 100 }) })
    expect(partial.bytes).not.toEqual(baseline.bytes)
    expect(opaque.bytes).not.toEqual(baseline.bytes)
    expect(opaque.bytes).not.toEqual(partial.bytes)
    expect(partial.output.data).not.toEqual(baseline.output.data)
    expect(opaque.output.data).not.toEqual(baseline.output.data)
    expect(opaque.output.data).not.toEqual(partial.output.data)
    const fills = partial.context.operations.filter(({ kind, color }) => kind === 'fill' && color === 'rgba(0, 0, 0, 0.5)')
    expect(fills).toHaveLength(1)
    const [x, y, width, height] = fills[0]!.args.map(Number) as [number, number, number, number]
    const interior = new Set<number>()
    for (let row = Math.ceil(y - 0.5); row < Math.ceil(y + height - 0.5); row++) {
      for (let column = Math.ceil(x - 0.5); column < Math.ceil(x + width - 0.5); column++) {
        interior.add((row * baseline.raw.width + column) * 4)
      }
    }
    expect(interior.size).toBeGreaterThan(0) // Positive pixel coverage, not a noise tolerance.
    const expectedPartial = { ...baseline.raw, data: baseline.raw.data.slice() }
    const expectedOpaque = { ...baseline.raw, data: baseline.raw.data.slice() }
    for (const offset of interior) {
      expect(baseline.raw.data.slice(offset, offset + 4)).toEqual(new Uint8ClampedArray(backingPhotoColor))
      expectedPartial.data.set([40, 60, 80, 255], offset)
      expectedOpaque.data.set([0, 0, 0, 255], offset)
    }
    // Full-frame equality checks every channel, including unchanged outside pixels
    // and alpha. Do not apply JPEG tolerances to the pre-encode raster.
    expectExactPixels(partial.raw, expectedPartial)
    expectExactPixels(opaque.raw, expectedOpaque)
    if (format === 'image/png') {
      for (const snapshot of [baseline, partial, opaque]) expectExactPixels(snapshot.output, snapshot.raw)
    }
    for (const backingOpacity of [50, 100]) {
      const repeat = await exportSnapshot({ ...request, content: guardedContent('SLOGAN', { backing: true, backingOpacity }) })
      expectExactExport(repeat, backingOpacity === 50 ? partial : opaque)
      const disabled = await exportSnapshot({ ...request, content: guardedContent('SLOGAN', { backing: false, backingOpacity }) })
      expectExactExport(disabled, baseline)
    }
    const restored = await exportSnapshot({ ...request, content: guardedContent('SLOGAN', { backing: true, backingOpacity: 0 }) })
    expectExactExport(restored, baseline)
    expect(encoded).toHaveLength(8)
  })

  it.each(exportCases.flatMap((options) => (['omitted', 'false', 'late'] as const).map((mode) => ({ ...options, mode }))))(
    'the pixel boundary detects $mode initial readback settings for $format at $scale%', async ({ scale, format, mode }) => {
      const acquire = PixelContext.prototype.acquire
      vi.spyOn(PixelContext.prototype, 'acquire').mockImplementation(function (this: PixelContext, type, settings) {
        const context = acquire.call(this, type, mode === 'false' ? { willReadFrequently: false } : undefined)
        if (mode === 'late') expect(acquire.call(this, type, settings)).toBe(context)
        return context
      })
      const file = await sourceFile()
      // Intentional test-boundary failure: native Canvas accepts these requests;
      // our guard prevents a deterministic Sharp encoder from hiding a regression.
      await expect(renderExport({ ...requestFor(file), options: { scale, format, quality: 92 } }, new AbortController().signal)).rejects.toThrow('编码失败')
      expect(buffers()).toHaveLength(1)
      const context = buffers()[0]!
      expect(context.contextRequests[0]).toEqual({ type: '2d', settings: mode === 'false' ? { willReadFrequently: false } : undefined })
      if (mode === 'late') expect(context.contextRequests[1]).toEqual({ type: '2d', settings: { willReadFrequently: true } })
      expect(context.drawImage).toHaveBeenCalledOnce()
      expect(context.encodedPixels).toBeUndefined()
      expect(encoded).toEqual([])
    },
  )

  it.each(exportCases)('keeps preview context settings and committed pixels unchanged around a $format export at $scale%', async ({ scale, format }) => {
    const file = await sourceFile(1, 'png')
    const photo = await loadedPhoto(file)
    const content = guardedContent('SLOGAN', { backing: true, backingOpacity: 50 })
    await renderPreview(photo, iAmSloganStyle, content, new AbortController().signal, palette, target)
    const destination = contextFor(target)
    const before = { width: target.width, height: target.height, data: destination.pixels.slice() }
    const originalPreview = previewBitmaps[0]!.data.slice()
    const previewRequests = [{ type: '2d', settings: undefined }]
    expect(buffers()[0]!.contextRequests).toEqual(previewRequests)
    expect(buffers()[0]!.contextArgumentCounts).toEqual([1])
    expect(destination.contextRequests).toEqual(previewRequests)
    expect(destination.contextArgumentCounts).toEqual([1])
    expect(encoded).toEqual([])
    const exported = await exportSnapshot({ ...requestFor(file), content, options: { scale, format, quality: 92 } })
    expect(exported.result).toMatchObject({ path, format })
    expect(exported.context.contextRequests).toEqual([{ type: '2d', settings: { willReadFrequently: true } }])
    expect(exported.context.contextArgumentCounts).toEqual([2])
    expect(destination.contextRequests).toEqual(previewRequests)
    expect(destination.contextArgumentCounts).toEqual([1])
    expectExactPixels({ width: target.width, height: target.height, data: destination.pixels }, before)
    await renderPreview(photo, iAmSloganStyle, content, new AbortController().signal, palette, target)
    expect(buffers()).toHaveLength(3)
    for (const context of [buffers()[0]!, buffers()[2]!]) {
      expect(context.contextRequests).toEqual(previewRequests)
      expect(context.contextArgumentCounts).toEqual([1])
      expect(context.getImageData).not.toHaveBeenCalled()
      expect(context.encodedPixels).toBeUndefined()
    }
    expect(destination.contextRequests).toEqual([...previewRequests, ...previewRequests])
    expect(destination.contextArgumentCounts).toEqual([1, 1])
    expect(destination.getImageData).not.toHaveBeenCalled()
    expect(destination.drawImage).toHaveBeenCalledTimes(2)
    expectExactPixels({ width: target.width, height: target.height, data: destination.pixels }, before)
    expect(previewBitmaps[0]!.data).toEqual(originalPreview)
    expect(decodeBitmap).toHaveBeenCalledOnce()
    expect(encoded).toHaveLength(1)
  })

  it('passes a single initialized session unchanged through repeated preview and original-sized export', async () => {
    const random = vi.fn(() => 0.99)
    const content = Object.freeze(createIAmInitialContent(random))
    const initializer = vi.fn(() => { throw new Error('Rendering must not initialize content') })
    const style = { ...iAmSloganStyle, createInitialContent: initializer }
    const file = await sourceFile()
    const photo = await loadedPhoto(file)
    const renderer = vi.spyOn(style, 'render')
    for (let attempt = 0; attempt < 2; attempt++) {
      await renderPreview(photo, style, content, new AbortController().signal, palette, target)
    }
    const result = await renderExport({ ...requestFor(file), style, content }, new AbortController().signal)
    expect(result.layout.canvas).toEqual({ width: 96, height: 64 })
    expect(renderer).toHaveBeenCalledTimes(3)
    for (const [request] of renderer.mock.calls) {
      expect(request.content).toBe(content)
      expect(contextFor(request.context.canvas).operations.filter(({ kind }) => kind === 'text').map(({ args }) => args[0])).toEqual(['I AM', 'WHATEVER IT TAKES'])
    }
    expect(content.statement).toBe('whatever it takes')
    expect(random).toHaveBeenCalledOnce()
    expect(initializer).not.toHaveBeenCalled()
  })

  it('recomputes a 100% original-sized band rather than enlarging the preview raster', async () => {
    const file = await sourceFile()
    const photo = await loadedPhoto(file)
    const renderer = vi.spyOn(iAmSloganStyle, 'render')
    const content = guardedContent('GO', { position: 'lower', watermarkScale: 150 })
    await renderPreview(photo, iAmSloganStyle, content, new AbortController().signal, palette, target)
    const result = await renderExport({ ...requestFor(file), content }, new AbortController().signal)
    const preview = buffers()[0]!
    const exported = buffers()[1]!
    expect(renderer).toHaveBeenCalledTimes(2)
    expect([target.width, target.height]).toEqual([48, 32])
    expect(result.layout.canvas).toEqual({ width: 96, height: 64 })
    expect(exported.drawImage).toHaveBeenCalledExactlyOnceWith(bitmaps[0], 0, 0, 96, 64)
    expect(preview.drawImage).toHaveBeenCalledExactlyOnceWith(photo.bitmap, 0, 0, 48, 32)
    const smallLeft = preview.operations.find(({ kind, color }) => kind === 'fill' && color === '#FFE000')!
    const largeLeft = exported.operations.find(({ kind, color }) => kind === 'fill' && color === '#FFE000')!
    for (let index = 0; index < 4; index++) expect(largeLeft.args[index]).toBeCloseTo(Number(smallLeft.args[index]) * 2)
    const smallText = preview.operations.filter(({ kind }) => kind === 'text')
    const largeText = exported.operations.filter(({ kind }) => kind === 'text')
    expect(smallText.map(({ args }) => args[0])).toEqual(['I AM', 'GO'])
    for (const [index, large] of largeText.entries()) {
      const small = smallText[index]!
      expect(large.args[0]).toBe(small.args[0])
      expect(large.args[1]).toBeCloseTo(Number(small.args[1]) * 2)
      expect(large.args[2]).toBeCloseTo(Number(small.args[2]) * 2)
      expect(Number(/([\d.e+-]+)px/u.exec(large.font!)![1])).toBeCloseTo(Number(/([\d.e+-]+)px/u.exec(small.font!)![1]) * 2)
    }
    // The minimum is in OUTPUT pixels, not CSS or original pixels: it must
    // remain 2px here rather than becoming 4px when preview pixels are doubled.
    expect(preview.operations.find(({ kind }) => kind === 'stroke')!.args[4]).toBe(2)
    expect(exported.operations.find(({ kind }) => kind === 'stroke')!.args[4]).toBe(2)
  })

  it('preserves PNG transparency outside the band and clears the export allocation probe', async () => {
    const data = new Uint8ClampedArray(120 * 80 * 4)
    for (let index = 0; index < data.length; index += 4) data.set([20, 40, 60, 128], index)
    data.fill(0, data.length - 4)
    const file = new NodeFile([await encodeSyntheticImage({ pixels: { data, width: 120, height: 80 }, format: 'png', metadata: false })], 'alpha.png', { type: 'image/png' }) as unknown as File
    const result = await renderExport(requestFor(file, 120, 80), new AbortController().signal)
    const output = await decodeSyntheticPixels(new Uint8Array(await result.blob.arrayBuffer()))
    expect([...output.data.slice(0, 4)]).toEqual([20, 40, 60, 128])
    expect([...output.data.slice(-4)]).toEqual([0, 0, 0, 0])
  })

  it.each(['drawing', 'encoding', 'abort-measure', 'abort-encoding'] as const)('cleans the real export after %s without closing caller preview resources', async (phase) => {
    const file = await sourceFile()
    const photo = await loadedPhoto(file)
    const previewPixels = previewBitmaps[0]!.data.slice()
    const controller = new AbortController()
    const failure = new Error(`${phase} failure`)
    if (phase === 'drawing') drawingFailure = failure
    if (phase === 'encoding') encodingFailure = failure
    if (phase === 'abort-measure') onMeasure = () => controller.abort()
    if (phase === 'abort-encoding') onEncode = () => controller.abort()
    const result = renderExport({ ...requestFor(file), ...{ bitmap: photo.bitmap, preview: photo.preview } }, controller.signal)
    if (phase === 'drawing') await expect(result).rejects.toBe(failure)
    else if (phase === 'encoding') await expect(result).rejects.toThrow('编码失败')
    else await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    const context = buffers()[0]!
    expect(context.restore).toHaveBeenCalledOnce()
    expect(bitmaps[0]!.close).toHaveBeenCalledOnce()
    if (phase === 'drawing' || phase === 'abort-measure') expect(encoded).toEqual([])
    if (phase === 'abort-measure') expect(context.drawImage).not.toHaveBeenCalled()
    expect(previewBitmaps[0]!.data).toEqual(previewPixels)
    expect(previewBitmaps[0]!.close).not.toHaveBeenCalled()
  })

  it.each(['drawing', 'abort-measure'] as const)('keeps a committed preview intact after a real renderer %s failure', async (phase) => {
    const file = await sourceFile()
    const photo = await loadedPhoto(file)
    await renderPreview(photo, iAmSloganStyle, guardedContent(), new AbortController().signal, palette, target)
    const destination = contextFor(target)
    const previousPixels = destination.pixels.slice()
    const controller = new AbortController()
    if (phase === 'drawing') drawingFailure = new Error('Actual fillText failed')
    else onMeasure = () => controller.abort()
    // Copy descriptors, not values: spreading photo would itself read the
    // deliberately guarded metadata getter before production code is invoked.
    const changed = Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(photo),
      preview: { value: Object.freeze({ width: 24, height: 16 }), enumerable: true },
    }) as LoadedPhoto
    await expect(renderPreview(changed, iAmSloganStyle, guardedContent('NEW'), controller.signal, palette, target)).rejects.toThrow()
    expect([target.width, target.height]).toEqual([48, 32])
    expect(destination.pixels).toEqual(previousPixels)
    expect(destination.drawImage).toHaveBeenCalledOnce()
    expect(buffers()).toHaveLength(2)
    expect(buffers()[1]!.restore).toHaveBeenCalledOnce()
    expect(encoded).toEqual([])
    expect(decodeBitmap).not.toHaveBeenCalled()
  })
})

describe('I AM real pipeline readiness and cancellation', () => {
  it.each(['preview', 'export'] as const)('waits for local fonts before allocating/decoding %s, then uses the real renderer', async (mode) => {
    const pending = deferred<void>()
    setFonts(pending.promise)
    const file = await sourceFile()
    const photo = await loadedPhoto(file)
    const controller = new AbortController()
    const result = mode === 'preview' ? renderPreview(photo, iAmSloganStyle, guardedContent(), controller.signal, palette, target) : renderExport(requestFor(file), controller.signal)
    await Promise.resolve()
    expect(buffers()).toEqual([])
    expect(decodeBitmap).not.toHaveBeenCalled()
    pending.resolve()
    await result
    expect(buffers()[0]!.fillText).toHaveBeenCalled()
  })

  it.each((['preview', 'export'] as const).flatMap((mode) => (['rejected', 'abort-before', 'abort-pending'] as const).map((failure) => ({ mode, failure }))))('does no resource work on $mode font $failure and removes the listener', async ({ mode, failure }) => {
    const pending = deferred<void>()
    setFonts(pending.promise)
    const file = await sourceFile()
    const photo = await loadedPhoto(file)
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const reason = new Error('Local font failure')
    if (failure === 'abort-before') controller.abort()
    const result = mode === 'preview' ? renderPreview(photo, iAmSloganStyle, guardedContent(), controller.signal, palette, target) : renderExport(requestFor(file), controller.signal)
    const rejected = failure === 'rejected' ? expect(result).rejects.toBe(reason) : expect(result).rejects.toMatchObject({ name: 'AbortError' })
    if (failure === 'rejected') pending.reject(reason)
    if (failure === 'abort-pending') controller.abort()
    await rejected // Cancellation must finish before the font promise resolves.
    expect(buffers()).toEqual([])
    expect(decodeBitmap).not.toHaveBeenCalled()
    expect(encoded).toEqual([])
    for (const [event, handler] of add.mock.calls) expect(remove).toHaveBeenCalledWith(event, handler)
    if (failure !== 'rejected') { pending.resolve(); await pending.promise; await Promise.resolve() }
    expect(buffers()).toEqual([])
    expect([target.width, target.height]).toEqual([0, 0])
  })

  it('releases a late original decode after abort without allocating a drawing canvas', async () => {
    const file = await sourceFile()
    const entered = deferred<void>()
    const pending = deferred<ImageBitmap>()
    const bitmap = Object.freeze({ width: 96, height: 64, data: new Uint8ClampedArray(96 * 64 * 4), close: vi.fn() })
    bitmaps.push(bitmap)
    decodeBitmap.mockImplementationOnce(() => { entered.resolve(); return pending.promise })
    const controller = new AbortController()
    const result = renderExport(requestFor(file), controller.signal)
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    await entered.promise
    controller.abort()
    pending.resolve(bitmap as unknown as ImageBitmap)
    await rejected
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(buffers()).toEqual([])
    expect(encoded).toEqual([])
  })

  it('rejects orientation/size drift instead of stretching the original to remembered dimensions', async () => {
    const file = await sourceFile(6)
    await expect(renderExport(requestFor(file, 96, 64), new AbortController().signal)).rejects.toThrow('原图方向或尺寸与导入时不一致')
    expect(bitmaps[0]).toMatchObject({ width: 64, height: 96 })
    expect(bitmaps[0]!.close).toHaveBeenCalledOnce()
    expect(buffers()).toEqual([])
    expect(encoded).toEqual([])
  })
})
