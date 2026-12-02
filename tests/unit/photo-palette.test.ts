import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dimensions, LoadedPhoto } from '../../src/lib/image/decode'
import { quantizePalette } from '../../src/lib/palette/color-thief'
import type { PalettePixels } from '../../src/lib/palette/extractor'
import { extractPhotoPalette } from '../../src/lib/palette/photo-palette'
import type { PaletteRequest, PaletteResponse } from '../../src/workers/palette.worker'
import { paletteSamples, rgbaPixels, transparencySamples } from '../fixtures/palette-samples'
import { decodeSyntheticPixels, encodeSyntheticImage, SYNTHETIC_COLORS } from '../fixtures/synthetic-images'

/** Models ownership only; real browser ImageBitmap transfer is not exercised in jsdom. */
class TestBitmap implements ImageBitmap {
  private released = false
  constructor(readonly pixels: PalettePixels, private readonly dimensions: Dimensions = pixels) {}
  get width() { return this.released ? 0 : this.dimensions.width }
  get height() { return this.released ? 0 : this.dimensions.height }
  close = vi.fn(() => { this.released = true })
  transfer() {
    const receiver = new TestBitmap(this.pixels, { width: this.width, height: this.height })
    this.released = true
    return receiver
  }
}

function loadedPhoto(pixels = paletteSamples.photographyLikeGradient, dimensions: Dimensions = { width: pixels.width, height: pixels.height }): LoadedPhoto & { bitmap: TestBitmap } {
  return {
    file: new File(['rgba fixture'], 'palette.png', { type: 'image/png' }),
    bitmap: new TestBitmap(pixels, dimensions), original: dimensions, preview: dimensions,
    orientation: 1, metadata: {}, decodeMs: 0, decodePath: 'bitmap-resize', release: vi.fn(),
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise })
  return { promise, resolve, reject }
}

type CanvasFailure = 'missing-context' | 'draw-error' | 'read-error' | 'non-error'
const canvasFailures: CanvasFailure[] = []
function recordCanvas(canvas: { width: number; height: number }) {
  let source: TestBitmap | undefined
  const failure = canvasFailures.shift()
  const context = {
    imageSmoothingEnabled: false, imageSmoothingQuality: 'low',
    fillRect: vi.fn(), fill: vi.fn(), fillText: vi.fn(), strokeRect: vi.fn(),
    drawImage: vi.fn((bitmap: TestBitmap) => {
      if (failure === 'draw-error') throw new Error('sample draw failed')
      source = bitmap
    }),
    getImageData: vi.fn((x: number, y: number, width: number, height: number) => {
      expect([x, y]).toEqual([0, 0])
      if (failure === 'read-error') throw new Error('sample read failed')
      if (failure === 'non-error') throw 'canvas unavailable'
      if (!source) throw new Error('sample has no photo')
      const pixels = source.pixels
      // Only the canvas boundary is simulated. Filtering and quantization remain real.
      return rgbaPixels(width, height, (x, y) => {
        const sourceX = Math.floor(x * pixels.width / width)
        const sourceY = Math.floor(y * pixels.height / height)
        const offset = (sourceY * pixels.width + sourceX) * 4
        return [pixels.data[offset]!, pixels.data[offset + 1]!, pixels.data[offset + 2]!, pixels.data[offset + 3]!]
      })
    }),
  }
  const record = { canvas, allocated: { width: canvas.width, height: canvas.height }, context }
  canvases.push(record)
  return failure === 'missing-context' ? null : context
}
const canvases: Array<{
  canvas: { width: number; height: number }
  allocated: Dimensions
  context: NonNullable<ReturnType<typeof recordCanvas>>
}> = []

class SampleCanvas {
  constructor(public width: number, public height: number) {}
  getContext = vi.fn(() => recordCanvas(this))
}

type WorkerMode = 'success' | 'pending' | 'error-response' | 'error-event' | 'message-error' | 'post-error' | 'constructor-error'
type WorkerHandler = (event: MessageEvent<PaletteRequest>) => Promise<void>
let workerMode: WorkerMode
let workerScope: {
  location: Location
  onmessage: WorkerHandler | null
  postMessage: ReturnType<typeof vi.fn<(response: PaletteResponse) => void>>
}
const workers: TestWorker[] = []
const clones: TestBitmap[] = []

async function dispatchWorker(request: PaletteRequest): Promise<void> {
  const mainDocument = document
  try {
    // A real worker cannot access the main thread's HTML Canvas fallback.
    vi.stubGlobal('document', undefined)
    await workerScope.onmessage!(new MessageEvent<PaletteRequest>('message', { data: request }))
  } finally {
    vi.stubGlobal('document', mainDocument)
  }
}

class TestWorker {
  onmessage: ((event: MessageEvent<PaletteResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  onmessageerror: (() => void) | null = null
  receivedBitmap: TestBitmap | undefined
  terminate = vi.fn()
  preventDefault = vi.fn()
  constructor(readonly url: URL, readonly options: WorkerOptions) {
    if (workerMode === 'constructor-error') throw new Error('worker blocked by CSP')
    workers.push(this)
  }
  respond(data: PaletteResponse) { this.onmessage?.(new MessageEvent<PaletteResponse>('message', { data })) }
  postMessage = vi.fn((request: PaletteRequest, transfer: Transferable[]) => {
    if (workerMode === 'post-error') throw new DOMException('cannot transfer bitmap', 'DataCloneError')
    if (transfer.length !== 1 || transfer[0] !== request.bitmap) throw new Error('expected exactly the request bitmap in the transfer list')
    this.receivedBitmap = (request.bitmap as TestBitmap).transfer()
    if (workerMode === 'pending') return
    if (workerMode === 'error-response') { this.respond({ ok: false, message: 'worker quantization failed' }); return }
    if (workerMode === 'error-event') { this.onerror?.({ preventDefault: this.preventDefault } as unknown as ErrorEvent); return }
    if (workerMode === 'message-error') { this.onmessageerror?.(); return }
    workerScope.postMessage.mockImplementation((response) => this.respond(response))
    void dispatchWorker({ bitmap: this.receivedBitmap, count: request.count })
  })
}

beforeEach(async () => {
  vi.useFakeTimers()
  workerMode = 'success'
  canvases.length = 0
  canvasFailures.length = 0
  workers.length = 0
  clones.length = 0
  workerScope = { location: window.location, onmessage: null, postMessage: vi.fn() }
  vi.stubGlobal('self', workerScope)
  vi.stubGlobal('Worker', TestWorker)
  vi.stubGlobal('OffscreenCanvas', SampleCanvas)
  vi.stubGlobal('createImageBitmap', vi.fn(async (source: TestBitmap) => {
    const clone = new TestBitmap(source.pixels, { width: source.width, height: source.height })
    clones.push(clone)
    return clone
  }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return recordCanvas(this) as unknown as CanvasRenderingContext2D | null
  })
  vi.resetModules()
  // Execute the production worker entry, not a hand-written quantization substitute.
  await import('../../src/workers/palette.worker')
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function expectWorkerDisposed(worker: TestWorker) {
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(worker.onmessage).toBeNull()
  expect(worker.onerror).toBeNull()
  expect(worker.onmessageerror).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
}

function expectCanvasesReleased() {
  expect(canvases.length).toBeGreaterThan(0)
  for (const { canvas, allocated, context } of canvases) {
    expect(canvas).toMatchObject({ width: 0, height: 0 })
    expect(Math.max(allocated.width, allocated.height)).toBeLessThanOrEqual(320)
    expect(allocated.width * allocated.height).toBeLessThanOrEqual(30_000)
    expect(context.fillRect).not.toHaveBeenCalled()
    expect(context.fill).not.toHaveBeenCalled()
    expect(context.fillText).not.toHaveBeenCalled()
    expect(context.strokeRect).not.toHaveBeenCalled()
  }
}

describe.each([4, 5] as const)('%i-swatch worker / no-Worker equivalence', (count) => {
  it.each(Object.entries({ ...paletteSamples, partialAlpha: transparencySamples.mixed }))('returns the same real palette for %s in both execution modes', async (_name, pixels) => {
    const photo = loadedPhoto(pixels)
    const expected = quantizePalette(pixels, count)
    const background = await extractPhotoPalette(photo, count, new AbortController().signal)
    expect(background).toMatchObject({ ...expected, mode: 'worker', sample: { width: pixels.width, height: pixels.height } })
    expectWorkerDisposed(workers[0]!)

    vi.stubGlobal('Worker', undefined)
    const pendingFallback = extractPhotoPalette(photo, count, new AbortController().signal)
    await vi.runAllTimersAsync()
    const fallback = await pendingFallback
    expect(fallback).toMatchObject({ ...expected, mode: 'main-thread', sample: background.sample })
    expect(fallback.colors).toEqual(background.colors)
    expect(fallback.clusters).toEqual(background.clusters)
    for (const result of [background, fallback]) {
      expect(Number.isFinite(result.computeMs)).toBe(true)
      expect(Number.isFinite(result.totalMs)).toBe(true)
      expect(result.computeMs).toBeGreaterThanOrEqual(0)
      expect(result.totalMs).toBeGreaterThanOrEqual(result.computeMs)
    }
    expect(workers).toHaveLength(1)
    expect(createImageBitmap).toHaveBeenCalledOnce()
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expect([photo.bitmap.width, photo.bitmap.height]).toEqual([pixels.width, pixels.height])
    expect(photo.release).not.toHaveBeenCalled()
    expectCanvasesReleased()
  })
})

describe.each([4, 5] as const)('encoded synthetic fixtures with %i swatches', (count) => {
  it.each([
    [1, 96, 64, [0, 1, 2, 3]], [3, 96, 64, [3, 2, 1, 0]],
    [6, 64, 96, [2, 0, 3, 1]], [8, 64, 96, [1, 3, 0, 2]],
  ] as const)('preserves JPEG colors and correct corner placement for Orientation %i', async (orientation, width, height, corners) => {
    const pixels = await decodeSyntheticPixels(await encodeSyntheticImage({ orientation }))
    expect([pixels.width, pixels.height]).toEqual([width, height])
    const points = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]
    points.forEach(([x, y], index) => {
      const offset = (Math.floor(y! * height) * width + Math.floor(x! * width)) * 4
      const expected = SYNTHETIC_COLORS[corners[index]!]!
      for (let channel = 0; channel < 3; channel++) {
        expect(Math.abs(pixels.data[offset + channel]! - expected[channel]!)).toBeLessThanOrEqual(2)
      }
      expect(pixels.data[offset + 3]).toBe(255)
    })
    const photo = loadedPhoto(pixels)
    const expected = quantizePalette(pixels, count)
    const background = await extractPhotoPalette(photo, count, new AbortController().signal)
    expect(background).toMatchObject({ ...expected, mode: 'worker', sample: { width, height } })
    expect(background.colors).toHaveLength(count)
    expect(background.clusters).toHaveLength(4)
    expect(background.clusters.map(({ population }) => population)).toEqual([1536, 1536, 1536, 1536])
    vi.stubGlobal('Worker', undefined)
    const pending = extractPhotoPalette(photo, count, new AbortController().signal)
    await vi.runAllTimersAsync()
    const fallback = await pending
    expect(fallback).toMatchObject({ ...expected, mode: 'main-thread', sample: background.sample })
    expect(fallback.colors).toEqual(background.colors)
    expect(fallback.clusters).toEqual(background.clusters)
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expectWorkerDisposed(workers[0]!)
    expectCanvasesReleased()
  })

  it.each(['png', 'webp'] as const)('keeps exact palette values for light/dark/saturated/transparent lossless %s images', async (format) => {
    for (const original of [paletteSamples.pureBlack, paletteSamples.pureWhite, paletteSamples.solid,
      paletteSamples.lightCream, paletteSamples.dark, paletteSamples.saturated, transparencySamples.mixed]) {
      const pixels = await decodeSyntheticPixels(await encodeSyntheticImage({ pixels: original, format, metadata: false }))
      expect([pixels.width, pixels.height]).toEqual([original.width, original.height])
      const expected = quantizePalette(original, count)
      const photo = loadedPhoto(pixels)
      const background = await extractPhotoPalette(photo, count, new AbortController().signal)
      expect(background).toMatchObject({ ...expected, mode: 'worker' })
      vi.stubGlobal('Worker', undefined)
      const pending = extractPhotoPalette(photo, count, new AbortController().signal)
      await vi.runAllTimersAsync()
      expect(await pending).toMatchObject({ ...expected, mode: 'main-thread', sample: background.sample })
      expect(photo.bitmap.close).not.toHaveBeenCalled()
      expectWorkerDisposed(workers.at(-1)!)
      vi.stubGlobal('Worker', TestWorker)
    }
    expectCanvasesReleased()
  })
})

describe('worker transfer and cancellation ownership', () => {
  it('clones and transfers only the copy, never detaching or closing the original preview bitmap', async () => {
    const photo = loadedPhoto()
    const controller = new AbortController()
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener')
    const result = await extractPhotoPalette(photo, 5, controller.signal)
    const worker = workers[0]!
    const clone = clones[0]!
    expect(result.mode).toBe('worker')
    expect(createImageBitmap).toHaveBeenCalledExactlyOnceWith(photo.bitmap)
    expect(clone).not.toBe(photo.bitmap)
    expect(worker.options).toEqual({ type: 'module' })
    expect(worker.url.pathname).toMatch(/\/src\/workers\/palette\.worker\.ts$/)
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ bitmap: clone, count: 5 }, [clone])
    expect(worker.postMessage.mock.calls[0]![1]).not.toContain(photo.bitmap)
    expect([clone.width, clone.height]).toEqual([0, 0])
    expect(clone.close).not.toHaveBeenCalled()
    expect(worker.receivedBitmap!.close).toHaveBeenCalledOnce()
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expect([photo.bitmap.width, photo.bitmap.height]).toEqual([32, 24])
    expect(photo.release).not.toHaveBeenCalled()
    expect(removeListener).toHaveBeenCalledExactlyOnceWith('abort', expect.any(Function))
    expect(canvases).toHaveLength(1)
    expect(canvases[0]!.context.drawImage).toHaveBeenCalledExactlyOnceWith(worker.receivedBitmap, 0, 0, 32, 24)
    expect(worker.postMessage.mock.invocationCallOrder[0]!).toBeLessThan(canvases[0]!.context.drawImage.mock.invocationCallOrder[0]!)
    expectWorkerDisposed(worker)
    expectCanvasesReleased()
    controller.abort()
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('allocates nothing for an already-aborted request', async () => {
    const photo = loadedPhoto()
    const controller = new AbortController()
    const reason = new DOMException('superseded photo', 'AbortError')
    controller.abort(reason)
    await expect(extractPhotoPalette(photo, 4, controller.signal)).rejects.toBe(reason)
    expect(workers).toHaveLength(0)
    expect(createImageBitmap).not.toHaveBeenCalled()
    expect(canvases).toHaveLength(0)
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('terminates on cancellation while cloning, then closes a late bitmap without posting or falling back', async () => {
    const photo = loadedPhoto()
    const controller = new AbortController()
    const clone = new TestBitmap(photo.bitmap.pixels)
    const pendingClone = deferred<ImageBitmap>()
    vi.mocked(createImageBitmap).mockReturnValue(pendingClone.promise)
    const result = extractPhotoPalette(photo, 4, controller.signal)
    const reason = new DOMException('newer photo selected', 'AbortError')
    const rejection = expect(result).rejects.toBe(reason)
    const worker = workers[0]!
    controller.abort(reason)
    await rejection
    expectWorkerDisposed(worker)
    pendingClone.resolve(clone)
    await Promise.resolve()
    expect(clone.close).toHaveBeenCalledOnce()
    expect(worker.postMessage).not.toHaveBeenCalled()
    expect(canvases).toHaveLength(0)
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expect([photo.bitmap.width, photo.bitmap.height]).toEqual([32, 24])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('terminates an in-flight worker and ignores a queued late response without entering main-thread fallback', async () => {
    workerMode = 'pending'
    const photo = loadedPhoto()
    const controller = new AbortController()
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener')
    const result = extractPhotoPalette(photo, 5, controller.signal)
    await Promise.resolve()
    const worker = workers[0]!
    const queuedResponse = worker.onmessage!
    expect(worker.postMessage).toHaveBeenCalledOnce()
    const rejection = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await rejection
    queuedResponse(new MessageEvent<PaletteResponse>('message', { data: { ok: true, result: quantizePalette(photo.bitmap.pixels, 5), sample: photo.preview, computeMs: 1 } }))
    await Promise.resolve()
    expectWorkerDisposed(worker)
    expect(removeListener).toHaveBeenCalledExactlyOnceWith('abort', expect.any(Function))
    expect(canvases).toHaveLength(0)
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expect(photo.release).not.toHaveBeenCalled()
  })

  it('rechecks cancellation after a successful worker response, before publishing its palette', async () => {
    workerMode = 'pending'
    const photo = loadedPhoto()
    const controller = new AbortController()
    const result = extractPhotoPalette(photo, 4, controller.signal)
    const rejection = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    await Promise.resolve()
    workers[0]!.respond({ ok: true, result: quantizePalette(photo.bitmap.pixels, 4), sample: photo.preview, computeMs: 1 })
    controller.abort()
    await rejection
    expectWorkerDisposed(workers[0]!)
    expect(canvases).toHaveLength(0)
    expect(photo.bitmap.close).not.toHaveBeenCalled()
  })
})

describe('compatible fallback and failure cleanup', () => {
  it.each(['Worker', 'OffscreenCanvas', 'createImageBitmap'] as const)('uses the same real algorithm when %s is unavailable', async (capability) => {
    vi.stubGlobal(capability, undefined)
    const photo = loadedPhoto(transparencySamples.mixed)
    const pending = extractPhotoPalette(photo, 5, new AbortController().signal)
    expect(canvases).toHaveLength(0)
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ ...quantizePalette(photo.bitmap.pixels, 5), mode: 'main-thread', sample: photo.preview })
    expect(workers).toHaveLength(0)
    if (typeof createImageBitmap === 'function') expect(createImageBitmap).not.toHaveBeenCalled()
    expect(canvases).toHaveLength(1)
    if (capability === 'OffscreenCanvas') expect(canvases[0]!.canvas).toBeInstanceOf(HTMLCanvasElement)
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expectCanvasesReleased()
  })

  it.each(['constructor-error', 'error-response', 'error-event', 'message-error', 'post-error'] as const)('falls back after %s without losing source ownership or changing colors', async (mode) => {
    workerMode = mode
    const photo = loadedPhoto()
    const controller = new AbortController()
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener')
    const pending = extractPhotoPalette(photo, 4, controller.signal)
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ ...quantizePalette(photo.bitmap.pixels, 4), mode: 'main-thread', sample: photo.preview })
    if (mode === 'constructor-error') {
      expect(workers).toHaveLength(0)
      expect(createImageBitmap).not.toHaveBeenCalled()
    } else {
      expectWorkerDisposed(workers[0]!)
      expect(removeListener).toHaveBeenCalledExactlyOnceWith('abort', expect.any(Function))
      if (mode === 'error-event') expect(workers[0]!.preventDefault).toHaveBeenCalledOnce()
      if (mode === 'post-error') expect(clones[0]!.close).toHaveBeenCalledOnce()
    }
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expect([photo.bitmap.width, photo.bitmap.height]).toEqual([32, 24])
    expect(canvases).toHaveLength(1)
    expectCanvasesReleased()
  })

  it.each(['rejects', 'throws'] as const)('cleans up the worker and falls back if createImageBitmap %s', async (failure) => {
    const error = new Error('bitmap clone unavailable')
    if (failure === 'rejects') vi.mocked(createImageBitmap).mockRejectedValue(error)
    else vi.mocked(createImageBitmap).mockImplementation(() => { throw error })
    const photo = loadedPhoto()
    const pending = extractPhotoPalette(photo, 5, new AbortController().signal)
    // A clone failure must clean up immediately, not wait for the 15-second watchdog.
    await vi.advanceTimersByTimeAsync(1)
    expect(await pending).toMatchObject({ ...quantizePalette(photo.bitmap.pixels, 5), mode: 'main-thread' })
    expectWorkerDisposed(workers[0]!)
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expectCanvasesReleased()
  })

  it('falls back when the actual worker cannot acquire a 2D context, freeing its bitmap and canvas', async () => {
    canvasFailures.push('missing-context')
    const photo = loadedPhoto()
    const pending = extractPhotoPalette(photo, 4, new AbortController().signal)
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ ...quantizePalette(photo.bitmap.pixels, 4), mode: 'main-thread' })
    expect(workerScope.postMessage).toHaveBeenCalledExactlyOnceWith({ ok: false, message: '当前浏览器无法读取照片颜色：OffscreenCanvas 2D 不可用，且当前环境没有 document，无法回退 HTML Canvas。' })
    expect(workers[0]!.receivedBitmap!.close).toHaveBeenCalledOnce()
    expectWorkerDisposed(workers[0]!)
    expect(canvases).toHaveLength(2)
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expectCanvasesReleased()
  })

  it('times out at 15 seconds, terminates, falls back and closes any later clone', async () => {
    const pendingClone = deferred<ImageBitmap>()
    vi.mocked(createImageBitmap).mockReturnValue(pendingClone.promise)
    const photo = loadedPhoto()
    const lateBitmap = new TestBitmap(photo.bitmap.pixels)
    const pending = extractPhotoPalette(photo, 4, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(workers[0]!.terminate).not.toHaveBeenCalled()
    expect(canvases).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(workers[0]!.terminate).toHaveBeenCalledOnce()
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ ...quantizePalette(photo.bitmap.pixels, 4), mode: 'main-thread' })
    pendingClone.resolve(lateBitmap)
    await Promise.resolve()
    expect(lateBitmap.close).toHaveBeenCalledOnce()
    expect(workers[0]!.postMessage).not.toHaveBeenCalled()
    expectWorkerDisposed(workers[0]!)
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expectCanvasesReleased()
  })

  it('can cancel the yielded no-Worker fallback before allocating any canvas', async () => {
    vi.stubGlobal('Worker', undefined)
    const photo = loadedPhoto()
    const controller = new AbortController()
    const pending = extractPhotoPalette(photo, 4, controller.signal)
    const rejection = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await vi.runAllTimersAsync()
    await rejection
    expect(canvases).toHaveLength(0)
    expect(createImageBitmap).not.toHaveBeenCalled()
    expect(photo.bitmap.close).not.toHaveBeenCalled()
  })

  it.each(['worker', 'main-thread'] as const)('reports all-transparent input clearly through %s instead of inventing swatches', async (mode) => {
    if (mode === 'main-thread') vi.stubGlobal('Worker', undefined)
    const photo = loadedPhoto(transparencySamples.fullyTransparent)
    const pending = extractPhotoPalette(photo, 5, new AbortController().signal)
    const rejection = expect(pending).rejects.toThrow('照片完全透明，没有可提取的可见颜色')
    await vi.runAllTimersAsync()
    await rejection
    if (mode === 'worker') {
      expectWorkerDisposed(workers[0]!)
      expect(workers[0]!.receivedBitmap!.close).toHaveBeenCalledOnce()
      expect(workerScope.postMessage).toHaveBeenCalledWith({ ok: false, message: '照片完全透明，没有可提取的可见颜色。' })
    }
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expectCanvasesReleased()
  })
})

describe('production worker protocol and bounded sampling', () => {
  it.each([4, 5] as const)('posts real %i-color results only after closing its received bitmap', async (count) => {
    const bitmap = new TestBitmap(paletteSamples.photographyLikeGradient)
    const expected = quantizePalette(bitmap.pixels, count)
    await dispatchWorker({ bitmap, count })
    expect(workerScope.postMessage).toHaveBeenCalledExactlyOnceWith({ ok: true, result: expected, sample: { width: 32, height: 24 }, computeMs: expect.any(Number) })
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(bitmap.close.mock.invocationCallOrder[0]!).toBeLessThan(workerScope.postMessage.mock.invocationCallOrder[0]!)
    expectCanvasesReleased()
  })

  it.each(['missing-context', 'draw-error', 'read-error', 'non-error'] as const)('returns a structured error and releases resources for %s', async (failure) => {
    canvasFailures.push(failure)
    const bitmap = new TestBitmap(paletteSamples.solid)
    await dispatchWorker({ bitmap, count: 4 })
    const messages: Record<CanvasFailure, string> = {
      'missing-context': '当前浏览器无法读取照片颜色：OffscreenCanvas 2D 不可用，且当前环境没有 document，无法回退 HTML Canvas。',
      'draw-error': 'sample draw failed', 'read-error': 'sample read failed', 'non-error': '主色计算失败。',
    }
    expect(workerScope.postMessage).toHaveBeenCalledExactlyOnceWith({ ok: false, message: messages[failure] })
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(bitmap.close.mock.invocationCallOrder[0]!).toBeLessThan(workerScope.postMessage.mock.invocationCallOrder[0]!)
    expectCanvasesReleased()
  })

  it('closes a zero-dimension bitmap and reports the dimension error without creating a canvas', async () => {
    const bitmap = new TestBitmap(paletteSamples.solid, { width: 0, height: 24 })
    await dispatchWorker({ bitmap, count: 4 })
    expect(workerScope.postMessage).toHaveBeenCalledExactlyOnceWith({ ok: false, message: '主色照片尺寸无效。' })
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(canvases).toHaveLength(0)
  })

  it.each([
    [2048, 1365, 212, 141], [2048, 100, 320, 15], [100, 2048, 15, 320],
  ])('uses the same bounded %i × %i photo sample (%i × %i) in worker and fallback', async (width, height, sampleWidth, sampleHeight) => {
    const photo = loadedPhoto(paletteSamples.solid, { width, height })
    const background = await extractPhotoPalette(photo, 4, new AbortController().signal)
    vi.stubGlobal('Worker', undefined)
    const pending = extractPhotoPalette(photo, 4, new AbortController().signal)
    await vi.runAllTimersAsync()
    const fallback = await pending
    expect(background.sample).toEqual({ width: sampleWidth, height: sampleHeight })
    expect(fallback.sample).toEqual(background.sample)
    expect(fallback.colors).toEqual(background.colors)
    expect(fallback.clusters).toEqual(background.clusters)
    expect(background.clusters).toEqual([{ color: '#306090', population: sampleWidth * sampleHeight, proportion: 1 }])
    expect(canvases.map(({ allocated }) => allocated)).toEqual([background.sample, background.sample])
    expect(photo.bitmap.close).not.toHaveBeenCalled()
    expect([photo.bitmap.width, photo.bitmap.height]).toEqual([width, height])
    expectWorkerDisposed(workers[0]!)
    expectCanvasesReleased()
  })
})
