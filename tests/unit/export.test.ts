import { Blob as NodeBlob, File as NodeFile } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { roundPixels } from '../../src/lib/image/dimensions'
import {
  DEFAULT_EXPORT_OPTIONS, EXPORT_SCALES, MAX_EXPORT_EDGE, MAX_EXPORT_PIXELS,
  exportDimensions, exportFilename, validateExportCanvas, verifyExportFormat,
} from '../../src/lib/image/export'
import type { ExportFormat, ExportRequest, ExportScale } from '../../src/lib/image/export'
import { iAmSloganStyle } from '../../src/styles/i-am-slogan/definition'
import { poetryOfNatureStyle } from '../../src/styles/poetry-of-nature/definition'
import { computePoetryOfNatureLayout } from '../../src/styles/poetry-of-nature/layout'
import type { WatermarkRenderer } from '../../src/styles/types'

const signatures = {
  'image/jpeg': [255, 216, 255, 224, 0, 16, 74, 70],
  'image/png': [137, 80, 78, 71, 13, 10, 26, 10],
} as const
function encodedBlob(format: ExportFormat = 'image/jpeg', mime: string = format, bytes: readonly number[] = signatures[format]): Blob {
  return new NodeBlob([new Uint8Array(bytes)], { type: mime }) as unknown as Blob
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((success, failure) => { resolve = success; reject = failure })
  return { promise, resolve, reject }
}
interface ContextRequest { type: string; settings: CanvasRenderingContext2DSettings | undefined }
function makeContext(canvas: HTMLCanvasElement | MockCanvas) {
  return {
    canvas, contextRequests: [] as ContextRequest[], contextArgumentCounts: [] as number[], fillStyle: '', fillRect: vi.fn(),
    getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) })),
  }
}
function acquireContext(context: ReturnType<typeof makeContext>, type: string, settings?: CanvasRenderingContext2DSettings) {
  expect(type).toBe('2d')
  // Snapshot at acquisition: later calls or mutations must not repair the first request.
  context.contextRequests.push({ type, settings: settings && { ...settings } })
  return context as unknown as CanvasRenderingContext2D
}
function expectReadbackContext(context: ReturnType<typeof makeContext>) {
  expect(context.contextRequests).toEqual([{ type: '2d', settings: { willReadFrequently: true } }])
  expect(context.contextArgumentCounts).toEqual([2])
}
function expectDefaultContext(context: ReturnType<typeof makeContext>) {
  expect(context.contextRequests).toEqual([{ type: '2d', settings: undefined }])
  // getContext('2d', undefined) is NOT the original one-argument call.
  expect(context.contextArgumentCounts).toEqual([1])
}
const offscreenCanvases: MockCanvas[] = []
const htmlCanvases: HTMLCanvasElement[] = []
const htmlContexts: ReturnType<typeof makeContext>[] = []
const encodingSizes: { width: number; height: number; closed: boolean }[] = []
let decoded: { width: number; height: number; close: ReturnType<typeof vi.fn> }
let encodeOffscreen: ReturnType<typeof vi.fn<(options: ImageEncodeOptions) => Promise<Blob>>>
let encodeHTML: ReturnType<typeof vi.fn<(callback: BlobCallback, type?: string, quality?: number) => void>>
class MockCanvas {
  width: number
  height: number
  readonly initialSize: readonly number[]
  readonly context = makeContext(this)
  readonly contextSizes: number[][] = []
  constructor(width: number, height: number) {
    this.width = width; this.height = height
    this.initialSize = [width, height]
    offscreenCanvases.push(this)
  }
  getContext(type: string, settings?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D | null {
    this.context.contextArgumentCounts.push(arguments.length)
    this.contextSizes.push([this.width, this.height])
    return acquireContext(this.context, type, settings)
  }
  // Must live on the prototype: production probes this before allocation.
  convertToBlob(options: ImageEncodeOptions) {
    encodingSizes.push({ width: this.width, height: this.height, closed: decoded.close.mock.calls.length === 1 })
    return encodeOffscreen(options)
  }
}
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
const face = { family: 'Inter' } as FontFace
let loadFonts: ReturnType<typeof vi.fn<(font: string) => Promise<FontFace[]>>>
let renderExport: typeof import('../../src/lib/image/export').renderExport
let downloadExport: typeof import('../../src/lib/image/export').downloadExport
let previewFonts: typeof import('../../src/lib/image/preview').previewFonts
let style: typeof poetryOfNatureStyle & {
  render: ReturnType<typeof vi.fn<WatermarkRenderer>>
  computeLayout: ReturnType<typeof vi.fn<typeof computePoetryOfNatureLayout>>
}
let request: ExportRequest
function setFonts(value: unknown) {
  Object.defineProperty(document, 'fonts', { configurable: true, value })
}
function usePath(path: 'offscreen' | 'html-canvas') {
  if (path === 'html-canvas') vi.stubGlobal('OffscreenCanvas', undefined)
}
function expectNoWork() {
  expect(createImageBitmap).not.toHaveBeenCalled()
  expect(style.render).not.toHaveBeenCalled()
  expect(offscreenCanvases).toHaveLength(0)
  expect(htmlCanvases).toHaveLength(0)
  expect(encodeOffscreen).not.toHaveBeenCalled()
  expect(encodeHTML).not.toHaveBeenCalled()
}
function expectNoEncoding() {
  expect(encodeOffscreen).not.toHaveBeenCalled()
  expect(encodeHTML).not.toHaveBeenCalled()
}

beforeEach(async () => {
  vi.resetModules()
  ;({ renderExport, downloadExport } = await import('../../src/lib/image/export'))
  ;({ previewFonts } = await import('../../src/lib/image/preview'))
  offscreenCanvases.length = 0; htmlCanvases.length = 0; htmlContexts.length = 0; encodingSizes.length = 0
  decoded = { width: 4033, height: 3025, close: vi.fn() }
  loadFonts = vi.fn<(font: string) => Promise<FontFace[]>>().mockResolvedValue([face])
  setFonts({ load: loadFonts, ready: Promise.resolve() })
  encodeOffscreen = vi.fn(async (options: ImageEncodeOptions) => encodedBlob(options.type as ExportFormat))
  encodeHTML = vi.fn((callback: BlobCallback, type?: string) => { callback(encodedBlob(type as ExportFormat)) })
  vi.stubGlobal('OffscreenCanvas', MockCanvas)
  vi.stubGlobal('createImageBitmap', vi.fn(async () => decoded as unknown as ImageBitmap))
  vi.stubGlobal('Image', vi.fn())
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:export-test')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const createElement = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tag, options) => {
    const element = createElement(tag, options)
    if (element instanceof HTMLCanvasElement) htmlCanvases.push(element)
    return element
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, type, settings) {
    let context = htmlContexts.find((entry) => entry.canvas === this)
    if (!context) { context = makeContext(this); htmlContexts.push(context) }
    context.contextArgumentCounts.push(arguments.length)
    return acquireContext(context, type, settings)
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback, type, quality) {
    encodingSizes.push({ width: this.width, height: this.height, closed: decoded.close.mock.calls.length === 1 })
    encodeHTML(callback, type, quality)
  })
  style = {
    ...poetryOfNatureStyle,
    computeLayout: vi.fn(computePoetryOfNatureLayout),
    render: vi.fn<WatermarkRenderer>().mockResolvedValue(undefined),
  }
  request = {
    file: new NodeFile([new Uint8Array(signatures['image/jpeg'])], 'original.jpg', { type: 'image/jpeg' }) as unknown as File,
    original: { width: 4033, height: 3025 }, style,
    content: { ...style.defaultContent, title: 'Export original' },
    palette: Object.freeze(['#345344', '#8b997a', '#c5c1a5', '#e6e0c9']),
    options: { ...DEFAULT_EXPORT_OPTIONS },
  }
})
afterEach(() => {
  try {
    for (const canvas of [...offscreenCanvases, ...htmlCanvases]) {
      expect([canvas.width, canvas.height]).toEqual([0, 0])
    }
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
    else Reflect.deleteProperty(document, 'fonts')
  }
})

const scaleCases = [
  { scale: 100, width: 4033, height: 3025 },
  { scale: 75, width: 3025, height: 2269 },
  { scale: 50, width: 2017, height: 1513 },
  { scale: 25, width: 1008, height: 756 },
] as const

const exportCases = scaleCases.flatMap((size) => (['image/jpeg', 'image/png'] as const).map((format) => ({ ...size, format })))

describe('integer export dimensions and safety bounds', () => {
  it('exposes exactly four scales and the JPEG 92 / 100% defaults', () => {
    expect(EXPORT_SCALES).toEqual([100, 75, 50, 25])
    expect(DEFAULT_EXPORT_OPTIONS).toEqual({ scale: 100, format: 'image/jpeg', quality: 92 })
    expect(MAX_EXPORT_EDGE).toBe(32767)
    expect(MAX_EXPORT_PIXELS).toBe(64_000_000)
  })
  it.each(scaleCases)('rounds odd original dimensions at $scale% independently', ({ scale, width, height }) => {
    const original = Object.freeze({ width: 4033, height: 3025 })
    expect(exportDimensions(original, scale)).toEqual({ width, height })
    expect(original).toEqual({ width: 4033, height: 3025 })
  })
  it.each(EXPORT_SCALES)('keeps one-pixel dimensions positive at %i%%', (scale) => {
    expect(exportDimensions({ width: 1, height: 1 }, scale)).toEqual({ width: 1, height: 1 })
    expect(exportDimensions({ width: 1, height: 4033 }, scale).width).toBe(1)
  })
  it.each([
    [1, 1, 2, 1], [3, 1, 2, 2], [5, 1, 2, 3],
    [6, 75, 100, 5], [6, 25, 100, 2], [4033, 50, 100, 2017],
    [1500, 185, 1000, 278], [1500, 197, 1000, 296],
    [4500, 197, 1000, 887], [1, 1, 4, 0], [7, 1, 4, 2],
  ])('roundPixels(%i, %i, %i) is %i with ties upward', (value, numerator, denominator, expected) => {
    expect(roundPixels(value, numerator, denominator)).toBe(expected)
  })
  it('rounds photo, padding and final canvas in the same integer coordinate space', () => {
    const photo = exportDimensions({ width: 6001, height: 4001 }, 25)
    expect(photo).toEqual({ width: 1500, height: 1000 })
    const layout = computePoetryOfNatureLayout(photo.width, photo.height)
    expect(layout.photo).toEqual({ x: 45, y: 278, width: 1500, height: 1000 })
    expect(layout.canvas).toEqual({ width: 1590, height: 1574 })
    const original = computePoetryOfNatureLayout(6001, 4001)
    expect(layout.canvas.height).not.toBe(roundPixels(original.canvas.height, 25, 100))
  })
  it.each([0, 1, 33, 99, 101, 50.5, NaN])('rejects an unsupported scale %s rather than rounding it', (scale) => {
    expect(() => exportDimensions({ width: 100, height: 100 }, scale as ExportScale)).toThrow('尺寸比例仅支持')
  })
  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid ratio arguments and original dimensions: %s', (invalid) => {
    expect(() => roundPixels(invalid, 1, 2)).toThrow(RangeError)
    expect(() => roundPixels(1, invalid, 2)).toThrow(RangeError)
    expect(() => roundPixels(1, 1, invalid)).toThrow(RangeError)
    expect(() => exportDimensions({ width: invalid, height: 1 }, 100)).toThrow(RangeError)
    expect(() => exportDimensions({ width: 1, height: invalid }, 100)).toThrow(RangeError)
  })
  it('accepts the last safe intermediate integer and rejects arithmetic overflow', () => {
    const lastSafe = (Number.MAX_SAFE_INTEGER - 1) / 2
    expect(roundPixels(lastSafe, 1, 1)).toBe(lastSafe)
    expect(() => roundPixels(lastSafe + 1, 1, 1)).toThrow('安全整数范围')
    expect(() => roundPixels(Number.MAX_SAFE_INTEGER, 100, 100)).toThrow(RangeError)
  })
  it.each([{ width: 8000, height: 8000 }, { width: 32767, height: 1 }, { width: 1, height: 32767 }])('allows the inclusive safety boundary $width × $height', (size) => {
    expect(() => validateExportCanvas(size)).not.toThrow()
  })
  it.each([
    { width: 8000, height: 8001 }, { width: 8001, height: 8000 },
    { width: 32768, height: 1 }, { width: 1, height: 32768 },
    ...[0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1].flatMap((value) => [
      { width: value, height: 1 }, { width: 1, height: value },
    ]),
  ])('rejects unsafe canvas $width × $height with an explicit non-downscale error', (size) => {
    expect(() => validateExportCanvas(size)).toThrow('未降低尺寸')
    expect(() => validateExportCanvas(size)).toThrow('64,000,000')
    expect(() => validateExportCanvas(size)).toThrow('32767')
    expect(() => validateExportCanvas(size)).toThrow(new Error(
      `无法创建或编码 ${size.width} × ${size.height} 的导出画布：可能超出 Canvas 尺寸或内存限制。未降低尺寸。 本工具安全上限为单边 32767 像素、总计 64,000,000 像素。`,
    ))
  })
})

describe.each(['offscreen', 'html-canvas'] as const)('%s export pipeline', (path) => {
  beforeEach(() => usePath(path))
  it.each(exportCases)('requests readback on the first 2D acquisition before drawing $format at $scale%', async ({ scale, width, height, format }) => {
    style.render.mockImplementation(async ({ context }) => {
      const allocated = path === 'offscreen' ? offscreenCanvases[0]!.context : htmlContexts[0]!
      expect(context).toBe(allocated)
      expectReadbackContext(allocated)
      expectNoEncoding()
    })
    const result = await renderExport({ ...request, style: { ...style, exportRaster: 'readback' }, options: { scale, format, quality: 92 } }, new AbortController().signal)
    const context = path === 'offscreen' ? offscreenCanvases[0]!.context : htmlContexts[0]!
    expectReadbackContext(context)
    expect(style.render).toHaveBeenCalledOnce()
    expect(result).toMatchObject({ path, format, layout: computePoetryOfNatureLayout(width, height) })
    expect(encodingSizes).toEqual([{ ...result.layout.canvas, closed: true }])
    if (path === 'offscreen') {
      expect(offscreenCanvases).toHaveLength(1)
      expect(offscreenCanvases[0]!.contextSizes).toEqual([[1, 1]])
      expect(htmlCanvases).toHaveLength(0)
      expect(encodeOffscreen).toHaveBeenCalledExactlyOnceWith(format === 'image/jpeg' ? { type: format, quality: 0.92 } : { type: format })
      expect(encodeHTML).not.toHaveBeenCalled()
    } else {
      expect(htmlCanvases).toHaveLength(1)
      expect(offscreenCanvases).toHaveLength(0)
      expect(encodeHTML).toHaveBeenCalledExactlyOnceWith(expect.any(Function), format, format === 'image/jpeg' ? 0.92 : undefined)
      expect(encodeOffscreen).not.toHaveBeenCalled()
    }
  })
  it.each(exportCases.flatMap((options) => (['omitted', 'empty', 'false', 'late'] as const).map((mode) => ({ ...options, mode }))))(
    'the readback assertion catches $mode settings for $format at $scale%', async ({ scale, format, mode }) => {
      // Deliberately corrupt only the platform boundary, not production code.
      // This is a negative control for the assertion, NOT a model of GPU behavior
      // or a claim that browsers reject these otherwise valid context requests.
      const firstSettings = mode === 'empty' ? {} : mode === 'false' ? { willReadFrequently: false } : undefined
      if (path === 'offscreen') {
        const getContext = MockCanvas.prototype.getContext
        vi.spyOn(MockCanvas.prototype, 'getContext').mockImplementation(function (this: MockCanvas, type, settings) {
          const context = getContext.call(this, type, firstSettings)
          if (mode === 'late') expect(getContext.call(this, type, settings)).toBe(context)
          return context
        })
      } else {
        const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext).getMockImplementation()!
        vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement, type, settings) {
          const context = getContext.call(this, type, firstSettings)
          if (mode === 'late') expect(getContext.call(this, type, settings)).toBe(context)
          return context
        })
      }
      const result = await renderExport({ ...request, style: { ...style, exportRaster: 'readback' }, options: { scale, format, quality: 92 } }, new AbortController().signal)
      const context = path === 'offscreen' ? offscreenCanvases[0]!.context : htmlContexts[0]!
      expect(result).toMatchObject({ path, format })
      expect(context.contextRequests[0]).toEqual({ type: '2d', settings: firstSettings })
      if (mode === 'late') expect(context.contextRequests[1]).toEqual({ type: '2d', settings: { willReadFrequently: true } })
      expect(() => expectReadbackContext(context)).toThrow()
    },
  )
  it.each(exportCases)('preserves Poetry one-argument getContext before drawing $format at $scale%', async ({ scale, width, height, format }) => {
    expect(poetryOfNatureStyle).not.toHaveProperty('exportRaster')
    expect(style).not.toHaveProperty('exportRaster')
    const offscreenContext = vi.spyOn(MockCanvas.prototype, 'getContext')
    style.render.mockImplementation(async ({ context }) => {
      const allocated = path === 'offscreen' ? offscreenCanvases[0]!.context : htmlContexts[0]!
      expect(context).toBe(allocated)
      expectDefaultContext(allocated)
      expectNoEncoding()
    })
    const result = await renderExport({ ...request, options: { scale, format, quality: 92 } }, new AbortController().signal)
    expect(result).toMatchObject({ path, format, layout: computePoetryOfNatureLayout(width, height) })
    expect(style.render).toHaveBeenCalledOnce()
    expectDefaultContext(path === 'offscreen' ? offscreenCanvases[0]!.context : htmlContexts[0]!)
    expect(path === 'offscreen' ? offscreenContext : HTMLCanvasElement.prototype.getContext).toHaveBeenCalledExactlyOnceWith('2d')
    expect(encodingSizes).toEqual([{ ...result.layout.canvas, closed: true }])
    expect(decoded.close).toHaveBeenCalledOnce()
    if (path === 'offscreen') {
      expect(offscreenCanvases).toHaveLength(1)
      expect(offscreenCanvases[0]!.contextSizes).toEqual([[1, 1]])
      expect(htmlCanvases).toHaveLength(0)
      expect(encodeHTML).not.toHaveBeenCalled()
    } else {
      expect(htmlCanvases).toHaveLength(1)
      expect(offscreenContext).not.toHaveBeenCalled()
      expect(offscreenCanvases).toHaveLength(0)
      expect(encodeOffscreen).not.toHaveBeenCalled()
    }
  })
  it.each(exportCases)('does not leak I AM readback into Poetry before or after $format at $scale%', async ({ scale, width, height, format }) => {
    const offscreenContext = vi.spyOn(MockCanvas.prototype, 'getContext')
    // Keep the real I AM definition/opt-in/layout; only its renderer is stubbed
    // here. The I AM pixel suite separately exercises the actual renderer.
    const iAmStyle = { ...iAmSloganStyle, render: vi.fn<WatermarkRenderer>().mockResolvedValue(undefined) }
    const decodes: typeof decoded[] = []
    for (const selectedStyle of [style, iAmStyle, style]) {
      decoded = { ...request.original, close: vi.fn() }
      decodes.push(decoded)
      const result = await renderExport({ ...request, style: selectedStyle, content: selectedStyle.defaultContent,
        options: { scale, format, quality: 92 } }, new AbortController().signal)
      expect(result).toMatchObject({ path, format, layout: selectedStyle.computeLayout(width, height) })
      const context = path === 'offscreen' ? offscreenCanvases.at(-1)!.context : htmlContexts.at(-1)!
      if (selectedStyle === iAmStyle) expectReadbackContext(context)
      else expectDefaultContext(context)
      expect(decoded.close).toHaveBeenCalledOnce()
    }
    expect(iAmSloganStyle.exportRaster).toBe('readback')
    expect(poetryOfNatureStyle).not.toHaveProperty('exportRaster')
    expect(style).not.toHaveProperty('exportRaster')
    const expectedCalls = [['2d'], ['2d', { willReadFrequently: true }], ['2d']]
    expect((path === 'offscreen' ? offscreenContext : vi.mocked(HTMLCanvasElement.prototype.getContext)).mock.calls).toEqual(expectedCalls)
    expect(style.render).toHaveBeenCalledTimes(2)
    expect(iAmStyle.render).toHaveBeenCalledOnce()
    expect(createImageBitmap).toHaveBeenCalledTimes(3)
    for (const bitmap of decodes) expect(bitmap.close).toHaveBeenCalledOnce()
    expect(encodingSizes).toEqual([
      { ...computePoetryOfNatureLayout(width, height).canvas, closed: true },
      { width, height, closed: true },
      { ...computePoetryOfNatureLayout(width, height).canvas, closed: true },
    ])
    expect(path === 'offscreen' ? offscreenCanvases : htmlCanvases).toHaveLength(3)
    expect(path === 'offscreen' ? htmlCanvases : offscreenCanvases).toHaveLength(0)
    expect(path === 'offscreen' ? encodeOffscreen : encodeHTML).toHaveBeenCalledTimes(3)
    expect(path === 'offscreen' ? encodeHTML : encodeOffscreen).not.toHaveBeenCalled()
  })
  it.each([
    { mode: 'undefined', settings: undefined }, { mode: 'empty', settings: {} },
    { mode: 'false', settings: { willReadFrequently: false } }, { mode: 'readback', settings: { willReadFrequently: true } },
  ])('the Poetry assertion rejects an explicit $mode second argument', async ({ settings }) => {
    if (path === 'offscreen') {
      const getContext = MockCanvas.prototype.getContext
      vi.spyOn(MockCanvas.prototype, 'getContext').mockImplementation(function (this: MockCanvas, type) {
        return getContext.call(this, type, settings)
      })
    } else {
      const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext).getMockImplementation()!
      vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement, type) {
        return getContext.call(this, type, settings)
      })
    }
    await expect(renderExport(request, new AbortController().signal)).resolves.toMatchObject({ path })
    const context = path === 'offscreen' ? offscreenCanvases[0]!.context : htmlContexts[0]!
    expect(context.contextRequests).toEqual([{ type: '2d', settings }])
    expect(context.contextArgumentCounts).toEqual([2])
    expect(() => expectDefaultContext(context)).toThrow()
  })
  it.each(scaleCases)('re-decodes the File at full size, not the preview, at $scale%', async ({ scale, width, height }) => {
    vi.stubGlobal('devicePixelRatio', 3)
    const preview = { width: 2048, height: 1536, close: vi.fn() }
    const progress = vi.fn()
    const controller = new AbortController()
    const result = await renderExport({
      ...request, options: { ...request.options, scale },
      // Extra runtime fields must not become an export input, even if a caller passes a LoadedPhoto-like object.
      ...{ bitmap: preview, preview: { width: 2048, height: 1536 }, url: 'blob:preview' },
    }, controller.signal, progress)
    const layout = computePoetryOfNatureLayout(width, height)
    expect(createImageBitmap).toHaveBeenCalledExactlyOnceWith(request.file, { imageOrientation: 'from-image' })
    expect(style.computeLayout).toHaveBeenCalledExactlyOnceWith(width, height)
    const context = path === 'offscreen' ? offscreenCanvases[0]!.context : htmlContexts[0]!
    expect(style.render).toHaveBeenCalledExactlyOnceWith({
      context, bitmap: decoded, content: request.content, palette: request.palette,
      layout, fonts: previewFonts(), signal: controller.signal,
    })
    expect(context.fillRect).toHaveBeenCalledExactlyOnceWith(layout.canvas.width - 1, layout.canvas.height - 1, 1, 1)
    expect(context.getImageData).toHaveBeenCalledExactlyOnceWith(layout.canvas.width - 1, layout.canvas.height - 1, 1, 1)
    expect(encodingSizes).toEqual([{ ...layout.canvas, closed: true }])
    expect(result).toMatchObject({ layout, path, format: 'image/jpeg', elapsedMs: expect.any(Number) })
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0)
    expect(result.blob.size).toBeGreaterThan(0)
    expect(progress.mock.calls).toEqual([['decoding'], ['drawing'], ['encoding']])
    expect(decoded.close).toHaveBeenCalledOnce()
    expect(preview.close).not.toHaveBeenCalled()
    expect(Image).not.toHaveBeenCalled()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    if (path === 'offscreen') {
      expect(offscreenCanvases).toHaveLength(1)
      expect(offscreenCanvases[0]!.initialSize).toEqual([1, 1])
      expect(offscreenCanvases[0]!.contextSizes).toEqual([[1, 1]])
      expect(htmlCanvases).toHaveLength(0)
      expect(encodeHTML).not.toHaveBeenCalled()
    } else {
      expect(htmlCanvases).toHaveLength(1)
      expect(encodeOffscreen).not.toHaveBeenCalled()
    }
  })
  it.each([10, 92, 100])('maps JPEG quality %i to 0..1 without changing dimensions', async (quality) => {
    const result = await renderExport({ ...request, options: { ...request.options, quality } }, new AbortController().signal)
    if (path === 'offscreen') expect(encodeOffscreen).toHaveBeenCalledExactlyOnceWith({ type: 'image/jpeg', quality: quality / 100 })
    else expect(encodeHTML).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 'image/jpeg', quality / 100)
    expect(style.computeLayout).toHaveBeenCalledExactlyOnceWith(4033, 3025)
    expect(result.layout.photo).toMatchObject({ width: 4033, height: 3025 })
    expect(encodingSizes).toEqual([{ width: 4275, height: 4566, closed: true }])
  })
  it('encodes PNG without a numeric quality option, independent of JPEG quality validation', async () => {
    const result = await renderExport({ ...request, options: { scale: 100, format: 'image/png', quality: NaN } }, new AbortController().signal)
    if (path === 'offscreen') expect(encodeOffscreen).toHaveBeenCalledExactlyOnceWith({ type: 'image/png' })
    else expect(encodeHTML).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 'image/png', undefined)
    expect(result).toMatchObject({ path, format: 'image/png' })
    expect(result.blob.type).toBe('image/png')
    expect(encodingSizes).toEqual([{ width: 4275, height: 4566, closed: true }])
  })
  it.each(['mime', 'signature', 'empty'] as const)('rejects an encoded %s error without trying another encoder or scale', async (mode) => {
    const blob = mode === 'mime' ? encodedBlob('image/jpeg', 'image/png')
      : mode === 'signature' ? encodedBlob('image/png', 'image/jpeg') : encodedBlob('image/jpeg', 'image/jpeg', [])
    encodeOffscreen.mockResolvedValue(blob)
    encodeHTML.mockImplementation((callback) => { callback(blob) })
    await expect(renderExport(request, new AbortController().signal)).rejects.toThrow('未改用其他格式')
    expect(style.computeLayout).toHaveBeenCalledOnce()
    expect(encodingSizes).toEqual([{ width: 4275, height: 4566, closed: true }])
    expect(decoded.close).toHaveBeenCalledOnce()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    if (path === 'offscreen') {
      expect(encodeOffscreen).toHaveBeenCalledOnce()
      expect(encodeHTML).not.toHaveBeenCalled()
      expect(htmlCanvases).toHaveLength(0)
    } else {
      expect(encodeHTML).toHaveBeenCalledOnce()
      expect(encodeOffscreen).not.toHaveBeenCalled()
    }
  })
  it('reports encoder rejection or synchronous exception and releases resources without fallback', async () => {
    const cause = new Error('encoder out of memory')
    if (path === 'offscreen') encodeOffscreen.mockRejectedValue(cause)
    else encodeHTML.mockImplementation(() => { throw cause })
    const result = renderExport(request, new AbortController().signal)
    await expect(result).rejects.toThrow('JPEG 编码失败')
    await expect(result).rejects.toThrow('4275 × 4566')
    await expect(result).rejects.toThrow('未降低尺寸')
    await expect(result).rejects.toMatchObject({
      cause, message: '所选 JPEG 编码失败。无法创建或编码 4275 × 4566 的导出画布：可能超出 Canvas 尺寸或内存限制。未降低尺寸。',
    })
    expect(encodingSizes).toHaveLength(1)
    expect(decoded.close).toHaveBeenCalledOnce()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    if (path === 'offscreen') expect(htmlCanvases).toHaveLength(0)
  })
  it.each(['fill', 'read', 'transparent'] as const)('detects an unusable backing buffer at the %s probe', async (mode) => {
    const context = makeContext({} as HTMLCanvasElement)
    if (mode === 'fill') context.fillRect.mockImplementation(() => { throw new Error('allocation failed') })
    if (mode === 'read') context.getImageData.mockImplementation(() => { throw new Error('readback failed') })
    if (mode === 'transparent') context.getImageData.mockReturnValue({ data: new Uint8ClampedArray([0, 0, 0, 0]) })
    if (path === 'offscreen') vi.spyOn(MockCanvas.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
    else vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(context as unknown as CanvasRenderingContext2D)
    await expect(renderExport(request, new AbortController().signal)).rejects.toMatchObject({
      message: '无法创建或编码 4275 × 4566 的导出画布：可能超出 Canvas 尺寸或内存限制。未降低尺寸。',
    })
    expect(style.render).not.toHaveBeenCalled()
    expectNoEncoding()
    expect(decoded.close).toHaveBeenCalledOnce()
    if (path === 'offscreen') expect(htmlCanvases).toHaveLength(0)
  })
  it('releases the original and canvas when the renderer throws', async () => {
    const cause = new Error('renderer failed')
    style.render.mockRejectedValue(cause)
    await expect(renderExport(request, new AbortController().signal)).rejects.toBe(cause)
    expect(decoded.close).toHaveBeenCalledOnce()
    expectNoEncoding()
  })
  it.each(['resolve', 'reject'] as const)('releases resources when an aborted renderer later %s', async (outcome) => {
    const entered = deferred<void>()
    const pending = deferred<void>()
    const controller = new AbortController()
    const failure = new Error('late rendering failure')
    style.render.mockImplementation(async () => { entered.resolve(); await pending.promise })
    const result = renderExport(request, controller.signal)
    const rejected = outcome === 'resolve' ? expect(result).rejects.toMatchObject({ name: 'AbortError' }) : expect(result).rejects.toBe(failure)
    await entered.promise
    expect(decoded.close).not.toHaveBeenCalled()
    controller.abort()
    if (outcome === 'resolve') pending.resolve()
    else pending.reject(failure)
    await rejected
    expect(decoded.close).toHaveBeenCalledOnce()
    expectNoEncoding()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })
  it.each(['blob', 'failure'] as const)('clears the canvas when encoding finishes late with %s after cancellation', async (outcome) => {
    const entered = deferred<void>()
    const pending = deferred<Blob>()
    let htmlCallback!: BlobCallback
    const controller = new AbortController()
    encodeOffscreen.mockImplementation(() => { entered.resolve(); return pending.promise })
    encodeHTML.mockImplementation((callback) => { htmlCallback = callback; entered.resolve() })
    const result = renderExport(request, controller.signal)
    const rejected = outcome === 'blob' ? expect(result).rejects.toMatchObject({ name: 'AbortError' }) : expect(result).rejects.toThrow('编码失败')
    await entered.promise
    expect(decoded.close).toHaveBeenCalledOnce()
    controller.abort()
    if (path === 'offscreen') {
      if (outcome === 'blob') pending.resolve(encodedBlob())
      else pending.reject(new Error('late encoder failure'))
    } else htmlCallback(outcome === 'blob' ? encodedBlob() : null)
    await rejected
    expect(decoded.close).toHaveBeenCalledOnce()
    expect(encodingSizes).toHaveLength(1)
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })
})

describe.each([
  { name: 'Poetry default', definition: poetryOfNatureStyle, contextArgs: ['2d'] as const },
  { name: 'I AM readback', definition: iAmSloganStyle, contextArgs: ['2d', { willReadFrequently: true }] as const },
])('$name context fallback contract', ({ definition, contextArgs }) => {
  beforeEach(() => { request = { ...request, style: { ...definition, render: style.render }, content: definition.defaultContent } })
  it.each(exportCases.flatMap((options) => (['null', 'throw'] as const).map((mode) => ({ ...options, mode }))))(
    'retains style arguments after Offscreen $mode for $format at $scale%', async ({ scale, format, width, height, mode }) => {
      const offscreenContext = vi.spyOn(MockCanvas.prototype, 'getContext').mockImplementation(() => {
        if (mode === 'throw') throw new Error('Offscreen 2D unsupported')
        return null
      })
      const layout = definition.computeLayout(width, height)
      const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext).getMockImplementation()!
      vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement, ...args) {
        expect([offscreenCanvases[0]!.width, offscreenCanvases[0]!.height]).toEqual([0, 0])
        expect([this.width, this.height]).toEqual([layout.canvas.width, layout.canvas.height])
        return getContext.apply(this, args)
      })
      const result = await renderExport({ ...request, options: { scale, format, quality: 92 } }, new AbortController().signal)
      // Check recorded calls outside the swallowed Offscreen failure, including arity.
      expect(offscreenContext.mock.calls).toEqual([contextArgs])
      expect(vi.mocked(HTMLCanvasElement.prototype.getContext).mock.calls).toEqual([contextArgs])
      expect(result).toMatchObject({ path: 'html-canvas', format, layout })
      expect(htmlContexts[0]!.contextArgumentCounts).toEqual([contextArgs.length])
      if (contextArgs.length === 2) expectReadbackContext(htmlContexts[0]!)
      else expectDefaultContext(htmlContexts[0]!)
      expect(style.render).toHaveBeenCalledOnce()
      expect(style.render.mock.calls[0]![0].context).toBe(htmlContexts[0])
      expect(offscreenCanvases).toHaveLength(1)
      expect(htmlCanvases).toHaveLength(1)
      expect(encodingSizes).toEqual([{ ...layout.canvas, closed: true }])
      expect(encodeOffscreen).not.toHaveBeenCalled()
      expect(encodeHTML).toHaveBeenCalledExactlyOnceWith(expect.any(Function), format, format === 'image/jpeg' ? 0.92 : undefined)
      expect(decoded.close).toHaveBeenCalledOnce()
    },
  )
  it.each((['offscreen', 'html-canvas'] as const).flatMap((path) => (['null', 'throw'] as const).map((mode) => ({ path, mode }))))(
    'keeps style arguments and cleans up when $path reaches an HTML $mode context', async ({ path, mode }) => {
      usePath(path)
      const offscreenContext = vi.spyOn(MockCanvas.prototype, 'getContext').mockReturnValue(null)
      vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(() => {
        if (mode === 'throw') throw new Error('HTML 2D unsupported')
        return null
      })
      await expect(renderExport(request, new AbortController().signal)).rejects.toThrow('未降低尺寸')
      expect(offscreenContext.mock.calls).toEqual(path === 'offscreen' ? [contextArgs] : [])
      expect(vi.mocked(HTMLCanvasElement.prototype.getContext).mock.calls).toEqual([contextArgs])
      expect(offscreenCanvases).toHaveLength(path === 'offscreen' ? 1 : 0)
      expect(htmlCanvases).toHaveLength(1)
      expect(decoded.close).toHaveBeenCalledOnce()
      expect(style.render).not.toHaveBeenCalled()
      expectNoEncoding()
    },
  )
  it.each(['missing-encoder', 'constructor-throw'] as const)('retains style arguments when Offscreen has %s', async (mode) => {
    const constructed = vi.fn()
    class UnavailableCanvas {
      constructor() { constructed(); throw new Error('Offscreen constructor unsupported') }
      convertToBlob() { return Promise.resolve(encodedBlob()) }
    }
    if (mode === 'missing-encoder') Object.defineProperty(UnavailableCanvas.prototype, 'convertToBlob', { value: undefined })
    vi.stubGlobal('OffscreenCanvas', UnavailableCanvas)
    await expect(renderExport(request, new AbortController().signal)).resolves.toMatchObject({ path: 'html-canvas' })
    expect(constructed).toHaveBeenCalledTimes(mode === 'missing-encoder' ? 0 : 1)
    expect(vi.mocked(HTMLCanvasElement.prototype.getContext).mock.calls).toEqual([contextArgs])
    if (contextArgs.length === 2) expectReadbackContext(htmlContexts[0]!)
    else expectDefaultContext(htmlContexts[0]!)
    expect(offscreenCanvases).toHaveLength(0)
    expect(htmlCanvases).toHaveLength(1)
    expect(encodeOffscreen).not.toHaveBeenCalled()
    expect(encodeHTML).toHaveBeenCalledOnce()
    expect(decoded.close).toHaveBeenCalledOnce()
  })
})

describe('capability fallback, preconditions and font ownership', () => {
  it.each(['missing', 'non-function'] as const)('does not allocate OffscreenCanvas when convertToBlob is %s', async (mode) => {
    const constructed = vi.fn()
    class WithoutEncoder { constructor() { constructed() } }
    Object.defineProperty(WithoutEncoder.prototype, 'convertToBlob', { value: mode === 'missing' ? undefined : true })
    vi.stubGlobal('OffscreenCanvas', WithoutEncoder)
    await expect(renderExport(request, new AbortController().signal)).resolves.toMatchObject({ path: 'html-canvas' })
    expect(constructed).not.toHaveBeenCalled()
    expect(encodingSizes).toEqual([{ width: 4275, height: 4566, closed: true }])
  })
  it.each(['null', 'throw'] as const)('resets an OffscreenCanvas with %s context before HTML fallback', async (mode) => {
    const offscreenContext = vi.spyOn(MockCanvas.prototype, 'getContext').mockImplementation((type, settings) => {
      expect([type, settings]).toEqual(['2d', { willReadFrequently: true }])
      if (mode === 'throw') throw new Error('Offscreen 2D unsupported')
      return null
    })
    const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext).getMockImplementation()!
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement, ...args) {
      expect([offscreenCanvases[0]!.width, offscreenCanvases[0]!.height]).toEqual([0, 0])
      expect([this.width, this.height]).toEqual([4275, 4566])
      return getContext.apply(this, args)
    })
    await expect(renderExport({ ...request, style: { ...style, exportRaster: 'readback' } }, new AbortController().signal)).resolves.toMatchObject({ path: 'html-canvas' })
    expect(offscreenContext).toHaveBeenCalledExactlyOnceWith('2d', { willReadFrequently: true })
    expectReadbackContext(htmlContexts[0]!)
    expect(encodeOffscreen).not.toHaveBeenCalled()
    expect(encodingSizes).toEqual([{ width: 4275, height: 4566, closed: true }])
  })
  it('uses HTML at the exact requested size if the Offscreen constructor throws', async () => {
    class BrokenCanvas {
      constructor() { throw new Error('constructor unavailable') }
      convertToBlob() { return Promise.resolve(encodedBlob()) }
    }
    vi.stubGlobal('OffscreenCanvas', BrokenCanvas)
    await expect(renderExport(request, new AbortController().signal)).resolves.toMatchObject({ path: 'html-canvas' })
    expect(offscreenCanvases).toHaveLength(0)
    expect(encodingSizes).toEqual([{ width: 4275, height: 4566, closed: true }])
  })
  it.each(['null', 'throw'] as const)('reports capacity and resets both canvases if HTML context is %s too', async (mode) => {
    vi.spyOn(MockCanvas.prototype, 'getContext').mockReturnValue(null)
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(() => {
      if (mode === 'throw') throw new Error('Canvas context unavailable')
      return null
    })
    await expect(renderExport(request, new AbortController().signal)).rejects.toMatchObject({
      message: '无法创建或编码 4275 × 4566 的导出画布：可能超出 Canvas 尺寸或内存限制。未降低尺寸。',
    })
    expect(offscreenCanvases).toHaveLength(1)
    expect(htmlCanvases).toHaveLength(1)
    expect(decoded.close).toHaveBeenCalledOnce()
    expect(style.render).not.toHaveBeenCalled()
    expectNoEncoding()
  })
  it('reports a missing HTML Blob encoder and clears its canvas', async () => {
    usePath('html-canvas')
    const createElement = vi.mocked(document.createElement).getMockImplementation()!
    vi.mocked(document.createElement).mockImplementation((tag, options) => {
      const element = createElement(tag, options)
      if (tag === 'canvas') Object.defineProperty(element, 'toBlob', { value: undefined })
      return element
    })
    await expect(renderExport(request, new AbortController().signal)).rejects.toMatchObject({ cause: expect.objectContaining({ message: '当前浏览器没有可用的 Blob 图片编码接口。' }) })
    expect(decoded.close).toHaveBeenCalledOnce()
    expectNoEncoding()
  })
  it('rejects a null HTML toBlob callback, not just an empty Blob', async () => {
    usePath('html-canvas')
    encodeHTML.mockImplementation((callback) => { callback(null) })
    await expect(renderExport(request, new AbortController().signal)).rejects.toMatchObject({
      message: expect.stringContaining('JPEG 编码失败'), cause: expect.objectContaining({ message: '编码器未返回图片。' }),
    })
    expect(decoded.close).toHaveBeenCalledOnce()
    expect(encodingSizes).toHaveLength(1)
  })
  it.each([9, 101, 10.5, NaN, Infinity])('rejects invalid JPEG quality %s before loading fonts or decoding', async (quality) => {
    await expect(renderExport({ ...request, options: { ...request.options, quality } }, new AbortController().signal)).rejects.toThrow('JPEG 质量必须为 10–100%')
    expectNoWork()
    expect(loadFonts).not.toHaveBeenCalled()
    expect(style.computeLayout).not.toHaveBeenCalled()
  })
  it('rejects unsupported formats before any work', async () => {
    await expect(renderExport({ ...request, options: { ...request.options, format: 'image/webp' as ExportFormat } }, new AbortController().signal)).rejects.toThrow('不支持的导出格式')
    expectNoWork()
    expect(loadFonts).not.toHaveBeenCalled()
  })
  it('applies the 64M limit to the complete framed canvas, not just the photo', async () => {
    const original = { width: 8000, height: 6000 }
    expect(original.width * original.height).toBeLessThan(MAX_EXPORT_PIXELS)
    const canvas = computePoetryOfNatureLayout(original.width, original.height).canvas
    expect(canvas.width * canvas.height).toBeGreaterThan(MAX_EXPORT_PIXELS)
    await expect(renderExport({ ...request, original }, new AbortController().signal)).rejects.toThrow('64,000,000')
    expect(style.computeLayout).toHaveBeenCalledExactlyOnceWith(8000, 6000)
    expectNoWork()
    expect(loadFonts).not.toHaveBeenCalled()
  })
  it.each([{ width: 3025, height: 4033 }, { width: 2048, height: 1536 }, { width: 4033, height: 3024 }])('rejects changed decoder dimensions $width × $height without rescaling', async (size) => {
    Object.assign(decoded, size)
    await expect(renderExport(request, new AbortController().signal)).rejects.toMatchObject({
      message: '原图方向或尺寸与导入时不一致，已停止导出。',
    })
    expect(decoded.close).toHaveBeenCalledOnce()
    expect(style.render).not.toHaveBeenCalled()
    expect(offscreenCanvases).toHaveLength(0)
    expect(htmlCanvases).toHaveLength(0)
    expectNoEncoding()
  })
  it.each(['unavailable', 'load rejection', 'ready rejection', 'empty Light', 'empty Regular'] as const)('stops before decoding if fonts have %s', async (mode) => {
    if (mode === 'unavailable') setFonts(undefined)
    if (mode === 'load rejection') loadFonts.mockRejectedValue(new Error('font download failed'))
    if (mode === 'ready rejection') setFonts({ load: loadFonts, ready: Promise.reject(new Error('font readiness failed')) })
    if (mode === 'empty Light') loadFonts.mockImplementation(async (font) => font.startsWith('300') ? [] : [face])
    if (mode === 'empty Regular') loadFonts.mockImplementation(async (font) => font.startsWith('400') ? [] : [face])
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const progress = vi.fn()
    const result = renderExport(request, controller.signal, progress)
    if (mode === 'unavailable') await expect(result).rejects.toThrow('无法确认 Inter 字体已加载')
    else await expect(result).rejects.toMatchObject({ message: 'Inter Light / Regular 字体加载失败，已停止绘制预览或导出。' })
    expectNoWork()
    expect(progress).not.toHaveBeenCalled()
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]![1])
  })
  it('waits for fonts.ready before decoding, drawing or allocating either canvas', async () => {
    const ready = deferred<void>()
    setFonts({ load: loadFonts, ready: ready.promise })
    const result = renderExport(request, new AbortController().signal)
    await Promise.resolve()
    await Promise.resolve()
    expectNoWork()
    expect(loadFonts.mock.calls).toEqual([['300 32px Inter'], ['400 16px Inter']])
    ready.resolve()
    await expect(result).resolves.toMatchObject({ path: 'offscreen' })
    expect(style.render).toHaveBeenCalledOnce()
  })
})

describe('cancellation across asynchronous boundaries', () => {
  it('does no resource work for an already cancelled export', async () => {
    const controller = new AbortController()
    const reason = new DOMException('cancel before export', 'AbortError')
    controller.abort(reason)
    await expect(renderExport(request, controller.signal)).rejects.toBe(reason)
    expectNoWork()
    expect(loadFonts).not.toHaveBeenCalled()
  })
  it.each(['load', 'ready'] as const)('cancels immediately while font %s is pending and ignores its late completion', async (phase) => {
    const ready = deferred<void>()
    const load = deferred<FontFace[]>()
    if (phase === 'load') loadFonts.mockReturnValue(load.promise)
    else setFonts({ load: loadFonts, ready: ready.promise })
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const result = renderExport(request, controller.signal)
    const shared = previewFonts().ready
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expectNoWork()
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]![1])
    load.resolve([face]); ready.resolve()
    await shared
    expectNoWork()
  })
  it('consumes a late font failure after cancellation and permits a clean retry', async () => {
    const pending = deferred<FontFace[]>()
    loadFonts.mockReturnValue(pending.promise)
    const controller = new AbortController()
    const result = renderExport(request, controller.signal)
    const shared = previewFonts().ready
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    pending.reject(new Error('late font failure'))
    await expect(shared).rejects.toThrow('字体加载失败')
    expectNoWork()
    loadFonts.mockResolvedValue([face])
    await expect(renderExport(request, new AbortController().signal)).resolves.toMatchObject({ path: 'offscreen' })
    expect(decoded.close).toHaveBeenCalledOnce()
  })
  it.each(['resolve', 'reject'] as const)('does not fall back or draw when original decode later %s after abort', async (outcome) => {
    const entered = deferred<void>()
    const pending = deferred<ImageBitmap>()
    vi.mocked(createImageBitmap).mockImplementation(() => { entered.resolve(); return pending.promise })
    const controller = new AbortController()
    const result = renderExport(request, controller.signal)
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    await entered.promise
    controller.abort()
    if (outcome === 'resolve') pending.resolve(decoded as unknown as ImageBitmap)
    else pending.reject(new Error('late decoder failure'))
    await rejected
    expect(decoded.close).toHaveBeenCalledTimes(outcome === 'resolve' ? 1 : 0)
    expect(Image).not.toHaveBeenCalled()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(style.render).not.toHaveBeenCalled()
    expect(offscreenCanvases).toHaveLength(0)
    expect(htmlCanvases).toHaveLength(0)
    expectNoEncoding()
  })
  it('rechecks cancellation after asynchronous signature verification and clears the canvas', async () => {
    const entered = deferred<void>()
    const pending = deferred<ArrayBuffer>()
    const blob = encodedBlob()
    const header = encodedBlob()
    vi.spyOn(blob, 'slice').mockReturnValue(header)
    vi.spyOn(header, 'arrayBuffer').mockImplementation(() => { entered.resolve(); return pending.promise })
    encodeOffscreen.mockResolvedValue(blob)
    const controller = new AbortController()
    const result = renderExport(request, controller.signal)
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    await entered.promise
    expect(blob.slice).toHaveBeenCalledExactlyOnceWith(0, 8)
    controller.abort()
    pending.resolve(new Uint8Array(signatures['image/jpeg']).buffer)
    await rejected
    expect(decoded.close).toHaveBeenCalledOnce()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })
})

describe('encoded MIME and signature verification', () => {
  it.each(['image/jpeg', 'image/png'] as const)('accepts matching %s MIME and bytes', async (format) => {
    await expect(verifyExportFormat(encodedBlob(format), format)).resolves.toBeUndefined()
  })
  it.each(['image/jpeg', 'image/png'] as const)('requires both %s MIME and signature, including truncated and empty blobs', async (format) => {
    const other = format === 'image/jpeg' ? 'image/png' : 'image/jpeg'
    for (const blob of [
      encodedBlob(format, other), encodedBlob(other, format), encodedBlob(other),
      encodedBlob(format, ''), encodedBlob(format, format, []),
      encodedBlob(format, format, signatures[format].slice(0, format === 'image/jpeg' ? 2 : 7)),
      encodedBlob(format, format, [0, ...signatures[format].slice(1)]),
    ]) {
      await expect(verifyExportFormat(blob, format)).rejects.toThrow('已停止下载，未改用其他格式')
    }
  })
  it('propagates unreadable Blob bytes rather than accepting the MIME alone', async () => {
    const blob = encodedBlob()
    const header = encodedBlob()
    const failure = new Error('Blob read failed')
    vi.spyOn(blob, 'slice').mockReturnValue(header)
    vi.spyOn(header, 'arrayBuffer').mockRejectedValue(failure)
    await expect(verifyExportFormat(blob, 'image/jpeg')).rejects.toBe(failure)
  })
})

describe('download filenames', () => {
  it.each(['image/jpeg', 'image/png'] as const)('uses source basename, style and scale with the %s extension', (format) => {
    const file = new NodeFile([], 'photo.original.WEBP') as unknown as File
    expect(exportFilename(file, 'poetry-of-nature', { scale: 75, format, quality: 10 })).toBe(`photo.original-poetry-of-nature-75pct.${format === 'image/jpeg' ? 'jpg' : 'png'}`)
  })
  it('sanitizes unsafe filename characters and handles an empty basename', () => {
    const file = new NodeFile([], 'a<>:"/\\|?*\u0000\u001fb.jpg') as unknown as File
    expect(exportFilename(file, 'style', DEFAULT_EXPORT_OPTIONS)).toBe('a___________b-style-100pct.jpg')
    expect(exportFilename(new NodeFile([], '.jpg') as unknown as File, 'style', DEFAULT_EXPORT_OPTIONS)).toBe('photo-style-100pct.jpg')
    expect(exportFilename(new NodeFile([], 'no-extension') as unknown as File, 'style', DEFAULT_EXPORT_OPTIONS)).toBe('no-extension-style-100pct.jpg')
  })
})

describe('one download URL ownership', () => {
  let links: HTMLAnchorElement[]
  beforeEach(() => {
    vi.useFakeTimers()
    links = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      links.push(this)
      expect(this.isConnected).toBe(true)
    })
  })
  afterEach(() => {
    for (const link of links) {
      expect(link.isConnected).toBe(false)
      link.remove()
    }
    expect(vi.getTimerCount()).toBe(0)
  })
  it('keeps the URL for one second, then removes the link, timer and abort listener on success', async () => {
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const blob = encodedBlob()
    const result = downloadExport(blob, 'photo.jpg', controller.signal)
    expect(URL.createObjectURL).toHaveBeenCalledExactlyOnceWith(blob)
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce()
    expect(links[0]).toMatchObject({ href: 'blob:export-test', download: 'photo.jpg' })
    await vi.advanceTimersByTimeAsync(999)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    expect(links[0]!.isConnected).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    await expect(result).resolves.toBeUndefined()
    expect(links[0]!.isConnected).toBe(false)
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:export-test')
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]![1])
    controller.abort()
    await vi.runAllTimersAsync()
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce()
  })
  it('does not allocate a URL or anchor if already cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(downloadExport(encodedBlob(), 'photo.jpg', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    expect(document.createElement).not.toHaveBeenCalledWith('a')
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
  })
  it.each(['during-click', 'during-grace-period'] as const)('revokes exactly once when cancelled %s', async (phase) => {
    const controller = new AbortController()
    const reason = new DOMException('download cancelled', 'AbortError')
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    if (phase === 'during-click') {
      vi.mocked(HTMLAnchorElement.prototype.click).mockImplementation(function (this: HTMLAnchorElement) {
        links.push(this); controller.abort(reason)
      })
    }
    const result = downloadExport(encodedBlob(), 'photo.jpg', controller.signal)
    const rejected = expect(result).rejects.toBe(reason)
    if (phase === 'during-grace-period') {
      await vi.advanceTimersByTimeAsync(250)
      controller.abort(reason)
    }
    await rejected
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:export-test')
    expect(links[0]!.isConnected).toBe(false)
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]![1])
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2000)
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce()
  })
  it('revokes the URL and removes the attached anchor if click throws', async () => {
    const cause = new Error('download blocked')
    vi.mocked(HTMLAnchorElement.prototype.click).mockImplementation(function (this: HTMLAnchorElement) {
      links.push(this)
      expect(this.isConnected).toBe(true)
      throw cause
    })
    await expect(downloadExport(encodedBlob(), 'photo.jpg', new AbortController().signal)).rejects.toBe(cause)
    expect(URL.createObjectURL).toHaveBeenCalledOnce()
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:export-test')
    expect(links[0]!.isConnected).toBe(false)
  })
  it('releases the URL when appending the anchor fails before click', async () => {
    const cause = new Error('document body unavailable')
    vi.spyOn(document.body, 'append').mockImplementation(() => { throw cause })
    await expect(downloadExport(encodedBlob(), 'photo.jpg', new AbortController().signal)).rejects.toBe(cause)
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:export-test')
  })
  it('propagates URL allocation failure without creating an anchor or attempting revocation', async () => {
    const cause = new Error('URL allocation failed')
    vi.mocked(URL.createObjectURL).mockImplementation(() => { throw cause })
    await expect(downloadExport(encodedBlob(), 'photo.jpg', new AbortController().signal)).rejects.toBe(cause)
    expect(document.createElement).not.toHaveBeenCalledWith('a')
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })
})
