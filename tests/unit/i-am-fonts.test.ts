import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeOriginal } from '../../src/lib/image/decode'
import type { LoadedPhoto } from '../../src/lib/image/decode'
import { DEFAULT_EXPORT_OPTIONS, renderExport } from '../../src/lib/image/export'
import { renderPreview } from '../../src/lib/image/preview'
import type { FontResources, WatermarkRenderer, WatermarkStyleDefinition } from '../../src/styles/types'
import { testStyle } from '../fixtures/test-style'

vi.mock('../../src/lib/image/decode', () => ({ decodeOriginal: vi.fn() }))
const content = Object.freeze({ statement: 'SLOGAN', position: 'center', watermarkScale: 100, backing: false, backingOpacity: 50 })
const palette: readonly string[] = Object.freeze([])
const photo: LoadedPhoto = {
  file: new File([], 'slogan.jpg'), bitmap: {} as ImageBitmap,
  original: { width: 96, height: 64 }, preview: { width: 32, height: 21 },
  orientation: 1, metadata: {}, decodeMs: 1, decodePath: 'bitmap-resize', release: vi.fn(),
}
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
const releaseOriginal = vi.fn()
let target: HTMLCanvasElement
let canvases: HTMLCanvasElement[]
function deferred() {
  let resolve!: () => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function definition(ready: Promise<void>) {
  const fonts: FontResources = { family: '"Helvetica Neue", "PingFang SC", sans-serif', lightWeight: 300, regularWeight: 400, ready }
  const style = { ...testStyle, createInitialContent: vi.fn(() => { throw new Error('Font work must not initialize content') }), renderingStatus: 'available', fonts: vi.fn(() => fonts), render: vi.fn<WatermarkRenderer>().mockResolvedValue(undefined) } satisfies WatermarkStyleDefinition
  return { style, fonts }
}
function start(path: 'preview' | 'export', style: WatermarkStyleDefinition, signal: AbortSignal) {
  return path === 'preview'
    ? renderPreview(photo, style, content, signal, palette, target)
    : renderExport({ file: photo.file, original: photo.original, style, content, palette, options: DEFAULT_EXPORT_OPTIONS }, signal)
}

beforeEach(() => {
  // A custom provider must work without touching Poetry's document FontFaceSet.
  Object.defineProperty(document, 'fonts', { configurable: true, value: undefined })
  vi.stubGlobal('OffscreenCanvas', undefined)
  target = document.createElement('canvas')
  target.width = 640; target.height = 480
  canvases = []
  vi.mocked(decodeOriginal).mockResolvedValue({ bitmap: {} as ImageBitmap, dimensions: photo.original, release: releaseOriginal })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (this !== target) canvases.push(this)
    return { canvas: this, drawImage: vi.fn(), fillRect: vi.fn(), getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) })) } as unknown as CanvasRenderingContext2D
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback, type) => {
    callback(new NodeBlob([new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70])], { type }) as unknown as Blob)
  })
})
afterEach(() => {
  for (const canvas of canvases) expect([canvas.width, canvas.height]).toEqual([0, 0])
  expect(photo.release).not.toHaveBeenCalled()
  target.width = 0; target.height = 0
  vi.unstubAllGlobals()
  if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
  else Reflect.deleteProperty(document, 'fonts')
})

describe('P08 style-owned preview/export fonts', () => {
  it('waits for the same style font resources in both services without falling back to Inter', async () => {
    const ready = deferred()
    const { style, fonts } = definition(ready.promise)
    const signal = new AbortController().signal
    const preview = start('preview', style, signal)
    const exported = start('export', style, signal)
    await Promise.resolve()
    expect(style.fonts).toHaveBeenCalledTimes(2)
    expect(style.render).not.toHaveBeenCalled()
    expect(canvases).toHaveLength(0)
    expect(decodeOriginal).not.toHaveBeenCalled()
    ready.resolve()
    await Promise.all([preview, exported])
    expect(style.render).toHaveBeenCalledTimes(2)
    expect(style.createInitialContent).not.toHaveBeenCalled()
    for (const [request] of style.render.mock.calls) {
      expect(request.fonts).toBe(fonts)
      expect(request.content).toBe(content)
      expect(request.palette).toBe(palette)
      expect(request.signal).toBe(signal)
    }
    expect([target.width, target.height]).toEqual([32, 21])
    expect(decodeOriginal).toHaveBeenCalledExactlyOnceWith(photo.file, signal)
    expect(releaseOriginal).toHaveBeenCalledOnce()
    expect(HTMLCanvasElement.prototype.toBlob).toHaveBeenCalledOnce()
  })

  describe.each(['preview', 'export'] as const)('%s custom font failure/cancellation', (path) => {
    it('propagates a rejected font readiness before allocating or decoding and allows retry', async () => {
      const failed = deferred()
      const { style } = definition(failed.promise)
      const result = start(path, style, new AbortController().signal)
      const error = new Error('Style font unavailable')
      const rejection = expect(result).rejects.toBe(error)
      failed.reject(error)
      await rejection
      expect(style.render).not.toHaveBeenCalled()
      expect(canvases).toHaveLength(0)
      expect(decodeOriginal).not.toHaveBeenCalled()
      expect([target.width, target.height]).toEqual([640, 480])
      const next = definition(Promise.resolve())
      await start(path, next.style, new AbortController().signal)
      expect(next.style.render).toHaveBeenCalledOnce()
    })

    it('propagates a provider exception rather than silently choosing fallback fonts', async () => {
      const { style } = definition(Promise.resolve())
      const failure = new Error('Provider failed')
      style.fonts.mockImplementationOnce(() => { throw failure })
      await expect(start(path, style, new AbortController().signal)).rejects.toBe(failure)
      expect(style.render).not.toHaveBeenCalled()
      expect(canvases).toHaveLength(0)
      expect(decodeOriginal).not.toHaveBeenCalled()
      expect([target.width, target.height]).toEqual([640, 480])
    })

    it.each(['resolve', 'reject'] as const)('cancels promptly and consumes a late shared font %s without resource work', async (outcome) => {
      const ready = deferred()
      const { style } = definition(ready.promise)
      const controller = new AbortController()
      const result = start(path, style, controller.signal)
      controller.abort()
      await expect(result).rejects.toMatchObject({ name: 'AbortError' })
      if (outcome === 'resolve') ready.resolve()
      else ready.reject(new Error('late shared font failure'))
      await Promise.resolve()
      expect(style.render).not.toHaveBeenCalled()
      expect(canvases).toHaveLength(0)
      expect(decodeOriginal).not.toHaveBeenCalled()
      expect([target.width, target.height]).toEqual([640, 480])
    })

    it('does not invoke the font provider for an already aborted job', async () => {
      const { style } = definition(Promise.resolve())
      const controller = new AbortController()
      controller.abort()
      await expect(start(path, style, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
      expect(style.fonts).not.toHaveBeenCalled()
      expect(canvases).toHaveLength(0)
      expect(decodeOriginal).not.toHaveBeenCalled()
    })
  })
})
