import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { poetryOfNatureStyle } from '../../src/styles/poetry-of-nature/definition'
import type { LoadedPhoto } from '../../src/lib/image/decode'
import type { WatermarkRenderer } from '../../src/styles/types'

const photo = {
  original: { width: 6000, height: 4000 }, preview: { width: 2048, height: 1365 },
  bitmap: { width: 2048, height: 1365, close: vi.fn() }, release: vi.fn(),
} as unknown as LoadedPhoto
const palette = Object.freeze(['#345344', '#8b997a', '#c5c1a5', '#e6e0c9'])
const style = { ...poetryOfNatureStyle, render: vi.fn<WatermarkRenderer>().mockResolvedValue(undefined) }
const timingShape = { drawMs: expect.any(Number), commitMs: expect.any(Number), fontMs: expect.any(Number) }
const imageDecode = vi.fn()
let target: HTMLCanvasElement
let targetContext: CanvasRenderingContext2D
let htmlCanvases: HTMLCanvasElement[]
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((success, failure) => { resolve = success; reject = failure })
  return { promise, resolve, reject }
}
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
const face = { family: 'Inter' } as FontFace
let renderPreview: typeof import('../../src/lib/image/preview').renderPreview
let previewFonts: typeof import('../../src/lib/image/preview').previewFonts
let loadFonts: ReturnType<typeof vi.fn<(font: string) => Promise<FontFace[]>>>
const canvases: MockCanvas[] = []
class MockCanvas {
  width: number; height: number
  constructor(w: number, h: number) { this.width = w; this.height = h; canvases.push(this) }
  getContext = vi.fn<() => CanvasRenderingContext2D | null>().mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
  convertToBlob = vi.fn(async () => new Blob(['result']))
}
function setFonts(value: unknown) {
  Object.defineProperty(document, 'fonts', { configurable: true, value })
}
beforeEach(async () => {
  vi.resetModules()
  ;({ renderPreview, previewFonts } = await import('../../src/lib/image/preview'))
  canvases.length = 0
  loadFonts = vi.fn<(font: string) => Promise<FontFace[]>>().mockResolvedValue([face])
  setFonts({ load: loadFonts, ready: Promise.resolve() })
  vi.stubGlobal('OffscreenCanvas', MockCanvas)
  vi.stubGlobal('Image', vi.fn(class { decode = imageDecode }))
  vi.stubGlobal('createImageBitmap', vi.fn())
  vi.spyOn(URL, 'createObjectURL')
  vi.spyOn(URL, 'revokeObjectURL')
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
  target = document.createElement('canvas')
  target.width = 0; target.height = 0
  targetContext = { drawImage: vi.fn(), globalCompositeOperation: 'source-over' } as unknown as CanvasRenderingContext2D
  htmlCanvases = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (this === target) return targetContext
    htmlCanvases.push(this)
    return { canvas: this, drawImage: vi.fn() } as unknown as CanvasRenderingContext2D
  })
})
afterEach(() => {
  expect(HTMLCanvasElement.prototype.toBlob).not.toHaveBeenCalled()
  for (const canvas of canvases) {
    expect(canvas.convertToBlob).not.toHaveBeenCalled()
    expect([canvas.width, canvas.height]).toEqual([0, 0])
  }
  for (const canvas of htmlCanvases) expect([canvas.width, canvas.height]).toEqual([0, 0])
  expect(Image).not.toHaveBeenCalled()
  expect(imageDecode).not.toHaveBeenCalled()
  expect(createImageBitmap).not.toHaveBeenCalled()
  expect(URL.createObjectURL).not.toHaveBeenCalled()
  expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  expect(photo.release).not.toHaveBeenCalled()
  expect((photo.bitmap as ImageBitmap).close).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
  else Reflect.deleteProperty(document, 'fonts')
})

describe('small preview direct canvas lifecycle', () => {
  it('passes the supplied palette to the shared renderer without changing layout, then clears the canvas', async () => {
    const controller = new AbortController()
    const timings = await renderPreview(photo, style, style.defaultContent, controller.signal, palette, target)
    expect(timings).toEqual(timingShape)
    for (const ms of Object.values(timings)) expect(ms).toBeGreaterThanOrEqual(0)
    expect(style.render).toHaveBeenCalledExactlyOnceWith({
      context: canvases[0]!.getContext.mock.results[0]!.value, bitmap: photo.bitmap,
      content: style.defaultContent, palette, layout: style.computeLayout(2048, 1365),
      fonts: previewFonts(), signal: controller.signal,
    })
    expect(targetContext.drawImage).toHaveBeenCalledExactlyOnceWith(canvases[0], 0, 0)
    expect(targetContext.globalCompositeOperation).toBe('copy')
    expect([target.width, target.height]).toEqual([2170, 2147])
    expect([canvases[0]!.width, canvases[0]!.height]).toEqual([0, 0])
  })
  it('keeps an initially empty palette empty rather than inventing colors', async () => {
    const empty: readonly string[] = []
    await renderPreview(photo, style, style.defaultContent, new AbortController().signal, empty, target)
    expect(style.render).toHaveBeenCalledWith(expect.objectContaining({ palette: empty }))
  })
  it.each(['success', 'error', 'aborted'])('clears the HTML fallback canvas after %s without encoding', async (mode) => {
    vi.stubGlobal('OffscreenCanvas', undefined)
    const controller = new AbortController()
    style.render.mockImplementationOnce(async ({ context }) => {
      expect(context.canvas).not.toBe(target)
      expect([context.canvas.width, context.canvas.height]).toEqual([2170, 2147])
      if (mode === 'aborted') controller.abort()
      if (mode === 'error') throw new Error('renderer failed')
    })
    const result = renderPreview(photo, style, style.defaultContent, controller.signal, palette, target)
    if (mode === 'success') {
      await expect(result).resolves.toEqual(timingShape)
      expect(targetContext.drawImage).toHaveBeenCalledExactlyOnceWith(htmlCanvases[0], 0, 0)
      expect([target.width, target.height]).toEqual([2170, 2147])
    } else {
      await expect(result).rejects.toThrow()
      expect(targetContext.drawImage).not.toHaveBeenCalled()
      expect([target.width, target.height]).toEqual([0, 0])
    }
    expect(htmlCanvases).toHaveLength(1)
    expect([htmlCanvases[0]!.width, htmlCanvases[0]!.height]).toEqual([0, 0])
  })
  it.each(['null', 'throw'] as const)('clears an OffscreenCanvas with %s 2D context before falling back to HTML', async (mode) => {
    class NoOffscreen2D extends MockCanvas {
      override getContext = vi.fn<() => CanvasRenderingContext2D | null>(() => {
        if (mode === 'throw') throw new Error('2D is unavailable')
        return null
      })
    }
    vi.stubGlobal('OffscreenCanvas', NoOffscreen2D)
    const context = {} as CanvasRenderingContext2D
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement) {
      expect([canvases[0]!.width, canvases[0]!.height]).toEqual([0, 0])
      if (this === target) return targetContext
      expect([this.width, this.height]).toEqual([2170, 2147])
      htmlCanvases.push(this)
      return context
    })
    await expect(renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)).resolves.toEqual(timingShape)
    expect(style.render).toHaveBeenCalledWith(expect.objectContaining({ context, palette }))
    expect(canvases[0]!.convertToBlob).not.toHaveBeenCalled()
    expect([htmlCanvases[0]!.width, htmlCanvases[0]!.height]).toEqual([0, 0])
  })
  it('frees both canvases and reports failure if neither has a 2D context', async () => {
    class NoOffscreen2D extends MockCanvas {
      override getContext = vi.fn<() => CanvasRenderingContext2D | null>().mockReturnValue(null)
    }
    vi.stubGlobal('OffscreenCanvas', NoOffscreen2D)
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement) {
      htmlCanvases.push(this)
      return null
    })
    await expect(renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)).rejects.toThrow('无法创建预览画布')
    expect(style.render).not.toHaveBeenCalled()
    expect([canvases[0]!.width, canvases[0]!.height]).toEqual([0, 0])
    expect([htmlCanvases[0]!.width, htmlCanvases[0]!.height]).toEqual([0, 0])
  })
  it('does not allocate a canvas for an already aborted job', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(renderPreview(photo, style, style.defaultContent, controller.signal, palette, target)).rejects.toThrow()
    expect(canvases).toHaveLength(0)
    expect(style.render).not.toHaveBeenCalled()
    expect(loadFonts).not.toHaveBeenCalled()
    expect(targetContext.drawImage).not.toHaveBeenCalled()
  })
  it.each([1, 2, 3])('uses only preview pixels and never multiplies the canvas dimensions by DPR %i', async (dpr) => {
    vi.stubGlobal('devicePixelRatio', dpr)
    const computeLayout = vi.fn(style.computeLayout)
    await renderPreview(photo, { ...style, computeLayout }, style.defaultContent, new AbortController().signal, palette, target)
    expect(computeLayout).toHaveBeenCalledExactlyOnceWith(2048, 1365)
    expect([target.width, target.height]).toEqual([2170, 2147])
    expect(style.render.mock.calls[0]![0].bitmap).toBe(photo.bitmap)
  })
  it('falls back if the OffscreenCanvas constructor throws', async () => {
    vi.stubGlobal('OffscreenCanvas', class { constructor() { throw new Error('not supported') } })
    await renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)
    expect(htmlCanvases).toHaveLength(1)
    expect(targetContext.drawImage).toHaveBeenCalledExactlyOnceWith(htmlCanvases[0], 0, 0)
  })
  it.each(['null', 'throw'] as const)('retains the old canvas dimensions when the destination context is %s', async (mode) => {
    target.width = 640; target.height = 480
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(() => {
      if (mode === 'throw') throw new Error('destination unavailable')
      return null
    })
    await expect(renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)).rejects.toThrow()
    expect([target.width, target.height]).toEqual([640, 480])
    expect(targetContext.drawImage).not.toHaveBeenCalled()
  })
  it('retains a committed preview if a later renderer draws partially and then fails', async () => {
    await renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)
    const width = vi.spyOn(target, 'width', 'set')
    const height = vi.spyOn(target, 'height', 'set')
    style.render.mockImplementationOnce(async ({ context, bitmap }) => {
      context.drawImage(bitmap, 0, 0)
      throw new Error('partial renderer failure')
    })
    const changed = { ...photo, preview: { width: 1000, height: 1500 } }
    await expect(renderPreview(changed, style, style.defaultContent, new AbortController().signal, palette, target)).rejects.toThrow('partial renderer failure')
    expect(targetContext.drawImage).toHaveBeenCalledOnce()
    expect(width).not.toHaveBeenCalled()
    expect(height).not.toHaveBeenCalled()
    expect([target.width, target.height]).toEqual([2170, 2147])
  })
  it.each(['resolve', 'reject'] as const)('isolates an asynchronous renderer that ignores abort and later %s', async (outcome) => {
    const pending = deferred<void>()
    const entered = deferred<void>()
    const controller = new AbortController()
    style.render.mockImplementationOnce(async ({ context, bitmap }) => {
      entered.resolve()
      await pending.promise
      context.drawImage(bitmap, 0, 0)
    })
    const old = renderPreview(photo, style, style.defaultContent, controller.signal, palette, target)
    const rejected = expect(old).rejects.toThrow()
    await entered.promise
    expect([target.width, target.height]).toEqual([0, 0])
    expect(targetContext.drawImage).not.toHaveBeenCalled()
    controller.abort()
    await renderPreview(photo, style, { ...style.defaultContent, title: 'new' }, new AbortController().signal, palette, target)
    expect(targetContext.drawImage).toHaveBeenCalledExactlyOnceWith(canvases[1], 0, 0)
    const width = vi.spyOn(target, 'width', 'set')
    const height = vi.spyOn(target, 'height', 'set')
    if (outcome === 'resolve') pending.resolve()
    else pending.reject(new Error('stale failure'))
    await rejected
    expect(targetContext.drawImage).toHaveBeenCalledOnce()
    expect(width).not.toHaveBeenCalled()
    expect(height).not.toHaveBeenCalled()
    expect([canvases[0]!.width, canvases[0]!.height]).toEqual([0, 0])
  })
  it('reuses the destination without resizing a same-size frame and copies transparent pixels', async () => {
    await renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)
    const width = vi.spyOn(target, 'width', 'set')
    const height = vi.spyOn(target, 'height', 'set')
    await renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)
    expect(width).not.toHaveBeenCalled()
    expect(height).not.toHaveBeenCalled()
    expect(targetContext.drawImage).toHaveBeenCalledTimes(2)
    expect(targetContext.globalCompositeOperation).toBe('copy')
  })
  it('measures font wait, buffer drawing and the single commit separately', async () => {
    let now = 100
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const ready = deferred<void>()
    setFonts({ load: loadFonts, ready: ready.promise })
    style.render.mockImplementationOnce(async () => { now += 7 })
    vi.mocked(targetContext.drawImage).mockImplementation(() => { now += 2 })
    const result = renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)
    now += 20
    ready.resolve()
    await expect(result).resolves.toEqual({ fontMs: 20, drawMs: 7, commitMs: 2 })
  })
})

describe('bundled Inter font readiness', () => {
  it('loads Light and Regular and waits for document.fonts.ready before allocating a canvas', async () => {
    let ready!: () => void
    setFonts({ load: loadFonts, ready: new Promise<void>((resolve) => { ready = resolve }) })
    const controller = new AbortController()
    const addListener = vi.spyOn(controller.signal, 'addEventListener')
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener')
    const create = vi.spyOn(document, 'createElement')
    const result = renderPreview(photo, style, style.defaultContent, controller.signal, palette, target)
    await Promise.resolve()
    await Promise.resolve()
    expect(loadFonts.mock.calls).toEqual([['300 32px Inter'], ['400 16px Inter']])
    expect(previewFonts()).toBe(previewFonts())
    expect(style.render).not.toHaveBeenCalled()
    expect(canvases).toHaveLength(0)
    expect(create).not.toHaveBeenCalledWith('canvas')
    ready()
    await expect(result).resolves.toEqual(timingShape)
    expect(style.render).toHaveBeenCalledOnce()
    expect(removeListener).toHaveBeenCalledWith('abort', addListener.mock.calls[0]![1])
    await renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)
    expect(loadFonts).toHaveBeenCalledTimes(2)
  })
  it.each(['300', '400'])('rejects empty %s font load results before allocating a canvas', async (weight) => {
    loadFonts.mockImplementation(async (font) => font.startsWith(weight) ? [] : [face])
    await expect(renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)).rejects.toMatchObject({ message: 'Inter Light / Regular 字体加载失败，已停止绘制预览或导出。' })
    expect(style.render).not.toHaveBeenCalled()
    expect(canvases).toHaveLength(0)
  })
  it('reports a font request rejection, removes its listener and allows a later successful retry', async () => {
    loadFonts.mockRejectedValueOnce(new Error('font download failed'))
    const controller = new AbortController()
    const addListener = vi.spyOn(controller.signal, 'addEventListener')
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener')
    await expect(renderPreview(photo, style, style.defaultContent, controller.signal, palette, target)).rejects.toMatchObject({ message: 'Inter Light / Regular 字体加载失败，已停止绘制预览或导出。' })
    expect(style.render).not.toHaveBeenCalled()
    expect(canvases).toHaveLength(0)
    expect(removeListener).toHaveBeenCalledWith('abort', addListener.mock.calls[0]![1])
    await expect(renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)).resolves.toEqual(timingShape)
    expect(style.render).toHaveBeenCalledOnce()
  })
  it('reports a rejected font-set readiness promise instead of silently using fallback fonts', async () => {
    setFonts({ load: loadFonts, ready: Promise.reject(new Error('font set failed')) })
    await expect(renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)).rejects.toMatchObject({ message: 'Inter Light / Regular 字体加载失败，已停止绘制预览或导出。' })
    expect(style.render).not.toHaveBeenCalled()
    expect(canvases).toHaveLength(0)
  })
  it.each([undefined, { load: vi.fn(), ready: undefined }])('fails clearly without a usable FontFaceSet', async (fontSet) => {
    setFonts(fontSet)
    await expect(renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)).rejects.toThrow('无法确认 Inter 字体已加载')
    expect(style.render).not.toHaveBeenCalled()
    expect(canvases).toHaveLength(0)
  })
  it.each(['load', 'ready'] as const)('cancels promptly while font %s stays pending, without allocating any canvas', async (phase) => {
    let finish!: () => void
    if (phase === 'ready') {
      setFonts({ load: loadFonts, ready: new Promise<void>((resolve) => { finish = resolve }) })
    } else {
      const pending = new Promise<FontFace[]>((resolve) => { finish = () => resolve([face]) })
      loadFonts.mockReturnValue(pending)
    }
    const create = vi.spyOn(document, 'createElement')
    const controller = new AbortController()
    const addListener = vi.spyOn(controller.signal, 'addEventListener')
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener')
    const result = renderPreview(photo, style, style.defaultContent, controller.signal, palette, target)
    const cancelled = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    // This must settle before the font promise resolves, not merely after fonts become ready.
    await cancelled
    expect(canvases).toHaveLength(0)
    expect(create).not.toHaveBeenCalledWith('canvas')
    expect(style.render).not.toHaveBeenCalled()
    expect(targetContext.drawImage).not.toHaveBeenCalled()
    expect([target.width, target.height]).toEqual([0, 0])
    expect(removeListener).toHaveBeenCalledWith('abort', addListener.mock.calls[0]![1])
    finish()
    await previewFonts().ready
    expect(canvases).toHaveLength(0)
    expect(style.render).not.toHaveBeenCalled()
  })
  it('consumes a shared font failure after cancellation, retains the old frame and allows a retry', async () => {
    const pending = deferred<FontFace[]>()
    loadFonts.mockReturnValue(pending.promise)
    target.width = 640; target.height = 480
    const controller = new AbortController()
    const result = renderPreview(photo, style, style.defaultContent, controller.signal, palette, target)
    const shared = previewFonts().ready
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    pending.reject(new Error('late font request failure'))
    await expect(shared).rejects.toMatchObject({ message: 'Inter Light / Regular 字体加载失败，已停止绘制预览或导出。' })
    expect(canvases).toHaveLength(0)
    expect(style.render).not.toHaveBeenCalled()
    expect(targetContext.drawImage).not.toHaveBeenCalled()
    expect([target.width, target.height]).toEqual([640, 480])
    loadFonts.mockResolvedValue([face])
    await expect(renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)).resolves.toEqual(timingShape)
    expect(style.render).toHaveBeenCalledOnce()
    expect(targetContext.drawImage).toHaveBeenCalledOnce()
  })
  it('does not accumulate canvases across edits and does not cancel shared fonts for the latest preview', async () => {
    let ready!: () => void
    setFonts({ load: loadFonts, ready: new Promise<void>((resolve) => { ready = resolve }) })
    const create = vi.spyOn(document, 'createElement')
    for (let edit = 0; edit < 5; edit += 1) {
      const controller = new AbortController()
      const result = renderPreview(photo, style, { ...style.defaultContent, title: `Edit ${edit}` }, controller.signal, palette, target)
      const cancelled = expect(result).rejects.toMatchObject({ name: 'AbortError' })
      controller.abort()
      await cancelled
    }
    const latest = renderPreview(photo, style, style.defaultContent, new AbortController().signal, palette, target)
    expect(canvases).toHaveLength(0)
    expect(create).not.toHaveBeenCalledWith('canvas')
    expect(loadFonts).toHaveBeenCalledTimes(2)
    ready()
    await expect(latest).resolves.toEqual(timingShape)
    expect(canvases).toHaveLength(1)
    expect(style.render).toHaveBeenCalledOnce()
    expect([canvases[0]!.width, canvases[0]!.height]).toEqual([0, 0])
  })
})
