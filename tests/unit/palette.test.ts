import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractPalette, MmcqQuantizer, validateOptions } from 'colorthief/internals'
import { COLOR_THIEF_OPTIONS, colorThiefExtractor, quantizePalette } from '../../src/lib/palette/color-thief'
import type { PaletteCount, PalettePixels, PaletteResult } from '../../src/lib/palette/extractor'
import type { LoadedPhoto } from '../../src/lib/image/decode'
import { extractPhotoPalette } from '../../src/lib/palette/photo-palette'
import type { PaletteRequest, PaletteResponse } from '../../src/workers/palette.worker'
import { PALETTE_MAX_EDGE, PALETTE_MAX_PIXELS, paletteSampleDimensions, readPhotoSample } from '../../src/lib/palette/sample'
import { paletteSamples, rgbaPixels, solidPixels, transparencySamples } from '../fixtures/palette-samples'

// Observe the actual library calls; keep its real filtering and OKLCH quantizer.
vi.mock('colorthief/internals', { spy: true })
afterEach(() => vi.unstubAllGlobals())

function expectValidPalette(result: PaletteResult, count: PaletteCount, visiblePixels: number) {
  expect(result.colors).toHaveLength(count)
  expect(result.clusters.length).toBeGreaterThan(0)
  expect(result.clusters.length).toBeLessThanOrEqual(count)
  expect(result.clusters.reduce((sum, cluster) => sum + cluster.population, 0)).toBe(visiblePixels)
  expect(result.clusters.reduce((sum, cluster) => sum + cluster.proportion, 0)).toBeCloseTo(1, 12)
  for (const [index, cluster] of result.clusters.entries()) {
    expect(cluster.color).toMatch(/^#[0-9a-f]{6}$/)
    expect(Number.isInteger(cluster.population)).toBe(true)
    expect(cluster.population).toBeGreaterThan(0)
    expect(cluster.proportion).toBeCloseTo(cluster.population / visiblePixels, 12)
    const previous = result.clusters[index - 1]
    if (previous) {
      expect(previous.population).toBeGreaterThanOrEqual(cluster.population)
      if (previous.population === cluster.population) {
        expect(Number.parseInt(previous.color.slice(1), 16)).toBeLessThanOrEqual(Number.parseInt(cluster.color.slice(1), 16))
      }
    }
  }
  const displayRanks = result.colors.map((color) => result.clusters.findIndex((cluster) => cluster.color === color))
  expect(displayRanks.every((rank) => rank >= 0)).toBe(true)
  expect(displayRanks).toEqual([...displayRanks].sort((a, b) => a - b))
  for (const cluster of result.clusters) expect(result.colors).toContain(cluster.color)
}

function rgb(hex: string): number[] {
  return [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16))
}

describe.each([4, 5] as const)('%i-swatch real RGBA extraction', (count) => {
  it('explicitly passes OKLCH, sRGB, ignoreWhite:false and alphaThreshold:1 to Color Thief', () => {
    expect(COLOR_THIEF_OPTIONS).toEqual({
      colorSpace: 'oklch', gamut: 'srgb', quality: 1,
      ignoreWhite: false, alphaThreshold: 1, minSaturation: 0,
    })
    expect(Object.isFrozen(COLOR_THIEF_OPTIONS)).toBe(true)
    quantizePalette(paletteSamples.photographyLikeGradient, count)
    expect(validateOptions).toHaveBeenLastCalledWith({
      colorSpace: 'oklch', gamut: 'srgb', quality: 1, colorCount: count,
      ignoreWhite: false, alphaThreshold: 1, minSaturation: 0,
    })
    expect(extractPalette).toHaveBeenLastCalledWith(
      expect.any(Uint8ClampedArray), 32 * 24, 1,
      expect.objectContaining({ colorSpace: 'oklch', gamut: 'srgb', quality: 1, colorCount: count, ignoreWhite: false, alphaThreshold: 1 }),
      expect.objectContaining({ quantize: expect.any(Function) }),
    )
  })

  it.each(Object.entries(paletteSamples))('is deterministic across at least three repeated extractions of %s without mutating pixels', async (_name, pixels) => {
    const originalBytes = pixels.data.slice()
    const baseline = quantizePalette(pixels, count)
    expectValidPalette(baseline, count, pixels.width * pixels.height)
    for (let repetition = 0; repetition < 3; repetition++) {
      const result = await colorThiefExtractor.extractPalette(pixels, count, new AbortController().signal)
      expect(result).toEqual(baseline)
      expectValidPalette(result, count, pixels.width * pixels.height)
    }
    expect(pixels.data).toEqual(originalBytes)
    expect(pixels.data.byteLength).toBe(pixels.width * pixels.height * 4)
  })

  it.each([
    ['pureBlack', '#000000'], ['pureWhite', '#ffffff'], ['solid', '#306090'],
  ] as const)('repeats the only real color in %s without inventing colors or populations', (name, color) => {
    const pixels = paletteSamples[name]
    expect(quantizePalette(pixels, count)).toEqual({
      colors: Array.from({ length: count }, () => color),
      clusters: [{ color, population: pixels.width * pixels.height, proportion: 1 }],
    })
  })

  it('keeps repeated black/white swatches contiguous in population order without inflating real populations', () => {
    expect(quantizePalette(paletteSamples.blackWhite, count)).toEqual({
      colors: count === 4
        ? ['#000000', '#000000', '#ffffff', '#ffffff']
        : ['#000000', '#000000', '#000000', '#ffffff', '#ffffff'],
      clusters: [
        { color: '#000000', population: 144, proportion: 0.75 },
        { color: '#ffffff', population: 48, proportion: 0.25 },
      ],
    })
  })

  it('uses ascending hex as an equal-population tie-break, independent of pixel encounter order', () => {
    const colors = [[255, 255, 255, 255], [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]] as const
    const forward = rgbaPixels(4, 3, (x) => colors[x]!)
    const reversed = rgbaPixels(4, 3, (x) => colors[3 - x]!)
    const result = quantizePalette(forward, count)
    expect(result.clusters).toEqual(['#0000ff', '#00ff00', '#ff0000', '#ffffff'].map((color) => ({ color, population: 3, proportion: 0.25 })))
    expect(result.colors).toEqual(count === 4
      ? ['#0000ff', '#00ff00', '#ff0000', '#ffffff']
      : ['#0000ff', '#0000ff', '#00ff00', '#ff0000', '#ffffff'])
    expect(quantizePalette(reversed, count)).toEqual(result)
    expectValidPalette(result, count, 12)
  })

  it.each([
    ['descending grayscale', [240, 208, 176, 144, 112, 80, 48, 16]],
    ['unique maximum first', [240, 16, 48, 80, 112, 144, 176, 208]],
  ] as const)('counts every pixel in %s and matches the same histogram in ascending order', (_name, levels) => {
    // Both cases enter MMCQ (>5 unique colors). Before the dependency patch,
    // descending input failed and a leading maximum silently counted only 7/8.
    const pixels = rgbaPixels(levels.length, 1, (x) => {
      const value = levels[x]!
      return [value, value, value, 255]
    })
    const ascending = rgbaPixels(levels.length, 1, (x) => {
      const value = 16 + x * 32
      return [value, value, value, 255]
    })
    const originalBytes = pixels.data.slice()
    const result = quantizePalette(pixels, count)
    expectValidPalette(result, count, 8)
    expect(result.clusters.length).toBeGreaterThan(1)
    expect(result).toEqual(quantizePalette(ascending, count))
    expect(quantizePalette(pixels, count)).toEqual(result)
    expect(pixels.data).toEqual(originalBytes)
  })

  it.each([0, 1, 2] as const)('updates both extrema independently on quantizer channel %i', (channel) => {
    const quantizer = new MmcqQuantizer()
    const levels = [16, 48, 80, 112, 144, 176, 208, 240]
    const quantize = (values: number[]) => quantizer.quantize(values.map((value) => {
      const pixel: [number, number, number] = [0, 0, 0]
      pixel[channel] = value
      return pixel
    }), count)
    const baseline = quantize(levels)
    for (const values of [[...levels].reverse(), [240, ...levels.slice(0, -1)]]) {
      const clusters = quantize(values)
      expect(clusters.reduce((sum, cluster) => sum + cluster.population, 0)).toBe(8)
      expect(clusters).toEqual(baseline)
    }
  })

  it('keeps low-saturation light cream and near-black pixels rather than filtering them away', () => {
    const cream = quantizePalette(paletteSamples.lightCream, count)
    const dark = quantizePalette(paletteSamples.dark, count)
    for (const color of cream.colors) expect(Math.min(...rgb(color))).toBeGreaterThan(190)
    for (const color of dark.colors) expect(Math.max(...rgb(color))).toBeLessThan(48)
    expectValidPalette(cream, count, 24 * 16)
    expectValidPalette(dark, count, 24 * 16)
  })

  it('actually quantizes multi-color saturated and photography-like gradient buffers', () => {
    for (const pixels of [paletteSamples.saturated, paletteSamples.photographyLikeGradient]) {
      const uniqueInput = new Set(Array.from({ length: pixels.width * pixels.height }, (_, index) => [...pixels.data.subarray(index * 4, index * 4 + 3)].join(',')))
      expect(uniqueInput.size).toBeGreaterThan(count)
      const result = quantizePalette(pixels, count)
      expect(new Set(result.colors).size).toBeGreaterThan(1)
      expectValidPalette(result, count, pixels.width * pixels.height)
    }
    expect(quantizePalette(paletteSamples.saturated, count).colors.some((color) => Math.max(...rgb(color)) - Math.min(...rgb(color)) > 150)).toBe(true)
  })

  it('excludes alpha=0 before library fallback, but preserves alpha=1,2,64,124 exactly like opaque RGB', () => {
    const result = quantizePalette(transparencySamples.mixed, count)
    const libraryBytes = vi.mocked(extractPalette).mock.lastCall![0]
    expect(result).toEqual(quantizePalette(transparencySamples.visibleOnly, count))
    expect(result).toEqual(quantizePalette(transparencySamples.opaqueVisible, count))
    expect(result.clusters).toEqual([
      { color: '#306090', population: 32, proportion: 0.5 },
      { color: '#081018', population: 16, proportion: 0.25 },
      { color: '#ffffff', population: 16, proportion: 0.25 },
    ])
    expect(result.colors).toEqual(count === 4
      ? ['#306090', '#306090', '#081018', '#ffffff']
      : ['#306090', '#306090', '#081018', '#081018', '#ffffff'])
    expect(result.colors).not.toContain('#ff00ff')
    expectValidPalette(result, count, 64)
    expect(libraryBytes).toHaveLength(64 * 4)
    for (let offset = 3; offset < libraryBytes.length; offset += 4) expect(libraryBytes[offset]).toBeGreaterThan(0)
  })

  it('rejects an empty quantizer result with the error only and preserves source pixels', async () => {
    const pixels = paletteSamples.solid
    const before = pixels.data.slice()
    vi.mocked(extractPalette).mockReturnValueOnce([]).mockReturnValueOnce([])
    expect(() => quantizePalette(pixels, count)).toThrow(new Error('没有获得有效主色。'))
    await expect(colorThiefExtractor.extractPalette(pixels, count, new AbortController().signal)).rejects.toMatchObject({
      message: '没有获得有效主色。',
    })
    expect(extractPalette).toHaveBeenCalledTimes(2)
    expect(pixels.data).toEqual(before)
  })

  it('throws a clear error on all-transparent RGBA rather than returning hidden RGB or default swatches', async () => {
    expect(() => quantizePalette(transparencySamples.fullyTransparent, count)).toThrow('照片完全透明，没有可提取的可见颜色')
    await expect(colorThiefExtractor.extractPalette(transparencySamples.fullyTransparent, count, new AbortController().signal)).rejects.toThrow('照片完全透明')
    expect(extractPalette).not.toHaveBeenCalled()
  })
})

describe('palette input and cancellation boundaries', () => {
  it.each([0, 1, 3, 6, Number.NaN])('rejects unsupported color count %s', (count) => {
    expect(() => quantizePalette(paletteSamples.solid, count as PaletteCount)).toThrow('色块数量仅支持 4 或 5')
  })

  it.each([
    { width: 0, height: 1, data: new Uint8ClampedArray() },
    { width: -1, height: 1, data: new Uint8ClampedArray(4) },
    { width: 1.5, height: 2, data: new Uint8ClampedArray(12) },
    { width: 1, height: Number.NaN, data: new Uint8ClampedArray(4) },
    { width: Number.MAX_SAFE_INTEGER + 1, height: 1, data: new Uint8ClampedArray(4) },
    { width: 200, height: 151, data: new Uint8ClampedArray(200 * 151 * 4) },
    { width: 2, height: 2, data: new Uint8ClampedArray(15) },
    { width: 2, height: 2, data: new Uint8ClampedArray(17) },
  ] satisfies PalettePixels[])('rejects invalid dimensions/buffer length ($width × $height)', (pixels) => {
    expect(() => quantizePalette(pixels, 4)).toThrow('不超过 30000 像素的 RGBA 小图')
    expect(extractPalette).not.toHaveBeenCalled()
  })

  it('accepts the 30,000-pixel inclusive limit and a single visible pixel', () => {
    expectValidPalette(quantizePalette(solidPixels([48, 96, 144, 255], 200, 150), 5), 5, 30_000)
    expect(quantizePalette(solidPixels([255, 255, 255, 1], 1, 1), 4)).toEqual({
      colors: ['#ffffff', '#ffffff', '#ffffff', '#ffffff'],
      clusters: [{ color: '#ffffff', population: 1, proportion: 1 }],
    })
  })

  it('rejects an already-aborted extractor request before invoking the quantizer', async () => {
    const controller = new AbortController()
    const reason = new DOMException('superseded palette request', 'AbortError')
    controller.abort(reason)
    await expect(colorThiefExtractor.extractPalette(paletteSamples.solid, 4, controller.signal)).rejects.toBe(reason)
    expect(extractPalette).not.toHaveBeenCalled()
  })
})

type OffscreenFailure = 'unavailable' | 'constructor-error' | 'context-error' | 'null-context'
function mockSampleCapabilities(failure: OffscreenFailure) {
  const pixels = transparencySamples.mixed
  const dimensions = { width: pixels.width, height: pixels.height }
  const bitmap = { ...dimensions, close: vi.fn() }
  const offscreenCanvases: Array<{ width: number; height: number }> = []
  const htmlCanvases: HTMLCanvasElement[] = []
  const context = {
    imageSmoothingEnabled: false, imageSmoothingQuality: 'low',
    drawImage: vi.fn(), getImageData: vi.fn(() => pixels),
    fillRect: vi.fn(), fill: vi.fn(), fillText: vi.fn(), strokeRect: vi.fn(),
  }
  const construction = vi.fn()
  const offscreenGetContext = vi.fn(() => {
    if (failure === 'context-error') throw new Error('OffscreenCanvas 2D unavailable')
    return null
  })
  class UnusableOffscreenCanvas {
    constructor(public width: number, public height: number) {
      construction(width, height)
      if (failure === 'constructor-error') throw new Error('OffscreenCanvas construction unavailable')
      offscreenCanvases.push(this)
    }
    getContext = offscreenGetContext
  }
  vi.stubGlobal('OffscreenCanvas', failure === 'unavailable' ? undefined : UnusableOffscreenCanvas)
  const createElement = vi.spyOn(document, 'createElement')
  const htmlGetContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    // Release the unusable offscreen surface before allocating/using the fallback.
    for (const canvas of offscreenCanvases) expect(canvas).toMatchObject({ width: 0, height: 0 })
    expect({ width: this.width, height: this.height }).toEqual(dimensions)
    htmlCanvases.push(this)
    return context as unknown as CanvasRenderingContext2D
  })
  return { pixels, dimensions, bitmap, context, construction, offscreenGetContext, offscreenCanvases, htmlGetContext, htmlCanvases, createElement }
}

describe('bounded photo-only sampling', () => {
  it('fixes both limits at 320px and 30,000 pixels', () => {
    expect(PALETTE_MAX_EDGE).toBe(320)
    expect(PALETTE_MAX_PIXELS).toBe(30_000)
  })

  it.each([
    [1, 1, 1, 1], [32, 24, 32, 24], [320, 1, 320, 1], [200, 150, 200, 150],
    [3200, 100, 320, 10], [100, 3200, 10, 320],
    [1000, 1000, 173, 173], [6000, 4000, 212, 141], [4000, 6000, 141, 212],
    [1, 9000, 1, 320], [9000, 1, 320, 1],
  ])('samples %i × %i as %i × %i, satisfying both caps without upscaling', (width, height, expectedWidth, expectedHeight) => {
    const sample = paletteSampleDimensions(width, height)
    expect(sample).toEqual({ width: expectedWidth, height: expectedHeight })
    expect(Math.max(sample.width, sample.height)).toBeLessThanOrEqual(320)
    expect(sample.width * sample.height).toBeLessThanOrEqual(30_000)
    expect(sample.width).toBeLessThanOrEqual(width)
    expect(sample.height).toBeLessThanOrEqual(height)
  })

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])('rejects invalid dimension %s on either axis', (invalid) => {
    expect(() => paletteSampleDimensions(invalid, 10)).toThrow('主色照片尺寸无效')
    expect(() => paletteSampleDimensions(10, invalid)).toThrow('主色照片尺寸无效')
  })

  describe.each(['constructor-error', 'context-error', 'null-context'] as const)('OffscreenCanvas capability failure: %s', (failure) => {
    it.each([4, 5] as const)('falls back to HTML Canvas on the main thread with equivalent %i-color output', async (count) => {
      const fixture = mockSampleCapabilities(failure)
      const { pixels, dimensions, bitmap, context } = fixture
      vi.stubGlobal('Worker', undefined)
      const photo: LoadedPhoto = {
        file: new File(['fixture'], 'sample.png', { type: 'image/png' }),
        bitmap, original: dimensions, preview: dimensions, orientation: 1,
        metadata: {}, decodeMs: 0, decodePath: 'bitmap-resize', release: vi.fn(),
      }
      const result = await extractPhotoPalette(photo, count, new AbortController().signal)
      expect(result).toMatchObject({ ...quantizePalette(pixels, count), mode: 'main-thread', sample: dimensions })
      expect(fixture.construction).toHaveBeenCalledExactlyOnceWith(dimensions.width, dimensions.height)
      if (failure === 'constructor-error') expect(fixture.offscreenGetContext).not.toHaveBeenCalled()
      else expect(fixture.offscreenGetContext).toHaveBeenCalledExactlyOnceWith('2d', { willReadFrequently: true, colorSpace: 'srgb' })
      expect(fixture.offscreenCanvases).toHaveLength(failure === 'constructor-error' ? 0 : 1)
      expect(fixture.createElement).toHaveBeenCalledExactlyOnceWith('canvas')
      expect(fixture.htmlGetContext).toHaveBeenCalledExactlyOnceWith('2d', { willReadFrequently: true, colorSpace: 'srgb' })
      expect(fixture.htmlCanvases).toHaveLength(1)
      for (const canvas of [...fixture.offscreenCanvases, ...fixture.htmlCanvases]) expect(canvas).toMatchObject({ width: 0, height: 0 })
      expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(bitmap, 0, 0, dimensions.width, dimensions.height)
      expect(context.getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, dimensions.width, dimensions.height)
      expect(context.imageSmoothingEnabled).toBe(true)
      expect(context.imageSmoothingQuality).toBe('high')
      expect(context.fillRect).not.toHaveBeenCalled()
      expect(context.fill).not.toHaveBeenCalled()
      expect(context.fillText).not.toHaveBeenCalled()
      expect(context.strokeRect).not.toHaveBeenCalled()
      expect(bitmap.close).not.toHaveBeenCalled()
      expect(bitmap).toMatchObject(dimensions)
      expect(photo.release).not.toHaveBeenCalled()
    })

    it.each(['draw-error', 'read-error'] as const)('does not retry %s on the HTML fallback and preserves the original exception', (stage) => {
      const fixture = mockSampleCapabilities(failure)
      const error = new DOMException('photo pixels are inaccessible', 'SecurityError')
      if (stage === 'draw-error') fixture.context.drawImage.mockImplementation(() => { throw error })
      else fixture.context.getImageData.mockImplementation(() => { throw error })
      let caught: unknown
      try { readPhotoSample(fixture.bitmap, fixture.dimensions) } catch (error) { caught = error }
      expect(caught).toBe(error)
      expect(fixture.construction).toHaveBeenCalledOnce()
      expect(fixture.createElement).toHaveBeenCalledExactlyOnceWith('canvas')
      expect(fixture.context.drawImage).toHaveBeenCalledOnce()
      if (stage === 'draw-error') expect(fixture.context.getImageData).not.toHaveBeenCalled()
      else expect(fixture.context.getImageData).toHaveBeenCalledOnce()
      for (const canvas of [...fixture.offscreenCanvases, ...fixture.htmlCanvases]) expect(canvas).toMatchObject({ width: 0, height: 0 })
      expect(fixture.context.fillRect).not.toHaveBeenCalled()
      expect(fixture.bitmap.close).not.toHaveBeenCalled()
    })
  })

  it.each(['unavailable', 'constructor-error', 'context-error', 'null-context'] as const)('reports an explicit capability error without document when OffscreenCanvas is %s', (failure) => {
    const fixture = mockSampleCapabilities(failure)
    const mainDocument = document
    try {
      vi.stubGlobal('document', undefined)
      expect(() => readPhotoSample(fixture.bitmap, fixture.dimensions)).toThrow('OffscreenCanvas 2D 不可用，且当前环境没有 document，无法回退 HTML Canvas')
    } finally {
      vi.stubGlobal('document', mainDocument)
    }
    expect(fixture.createElement).not.toHaveBeenCalled()
    expect(fixture.htmlGetContext).not.toHaveBeenCalled()
    expect(fixture.context.drawImage).not.toHaveBeenCalled()
    expect(fixture.context.getImageData).not.toHaveBeenCalled()
    expect(fixture.offscreenCanvases).toHaveLength(failure === 'unavailable' || failure === 'constructor-error' ? 0 : 1)
    for (const canvas of fixture.offscreenCanvases) expect(canvas).toMatchObject({ width: 0, height: 0 })
    expect(fixture.bitmap.close).not.toHaveBeenCalled()
  })

  it('propagates the no-document worker capability error so the client can fall back to equivalent HTML sampling', async () => {
    const fixture = mockSampleCapabilities('null-context')
    const mainDocument = document
    const scope: {
      location: Location
      onmessage: ((event: MessageEvent<PaletteRequest>) => Promise<void>) | null
      postMessage: ReturnType<typeof vi.fn<(response: PaletteResponse) => void>>
    } = { location: window.location, onmessage: null, postMessage: vi.fn() }
    vi.stubGlobal('self', scope)
    vi.resetModules()
    await import('../../src/workers/palette.worker')
    const clone = { ...fixture.dimensions, close: vi.fn() }
    const terminate = vi.fn()
    vi.stubGlobal('createImageBitmap', vi.fn(async () => clone))
    vi.stubGlobal('Worker', class {
      onmessage: ((event: MessageEvent<PaletteResponse>) => void) | null = null
      onerror = null
      onmessageerror = null
      terminate = terminate
      postMessage(request: PaletteRequest, transfer: Transferable[]) {
        expect(request.bitmap).toBe(clone)
        expect(transfer).toEqual([clone])
        scope.postMessage.mockImplementation((data) => this.onmessage?.(new MessageEvent<PaletteResponse>('message', { data })))
        // A real worker has no document; isolate only its synchronous capability probe.
        try {
          vi.stubGlobal('document', undefined)
          void scope.onmessage!(new MessageEvent<PaletteRequest>('message', { data: request }))
        } finally {
          vi.stubGlobal('document', mainDocument)
        }
      }
    })
    const photo: LoadedPhoto = {
      file: new File(['fixture'], 'sample.png'), bitmap: fixture.bitmap,
      original: fixture.dimensions, preview: fixture.dimensions, orientation: 1,
      metadata: {}, decodeMs: 0, decodePath: 'bitmap-resize', release: vi.fn(),
    }
    const result = await extractPhotoPalette(photo, 5, new AbortController().signal)
    expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({
      ok: false, message: '当前浏览器无法读取照片颜色：OffscreenCanvas 2D 不可用，且当前环境没有 document，无法回退 HTML Canvas。',
    })
    expect(result).toMatchObject({ ...quantizePalette(fixture.pixels, 5), mode: 'main-thread', sample: fixture.dimensions })
    expect(terminate).toHaveBeenCalledOnce()
    expect(clone.close).toHaveBeenCalledOnce()
    expect(fixture.bitmap.close).not.toHaveBeenCalled()
    expect(fixture.createElement).toHaveBeenCalledExactlyOnceWith('canvas')
    expect(fixture.offscreenCanvases).toHaveLength(2)
    expect(fixture.htmlCanvases).toHaveLength(1)
    for (const canvas of [...fixture.offscreenCanvases, ...fixture.htmlCanvases]) expect(canvas).toMatchObject({ width: 0, height: 0 })
    expect(fixture.context.drawImage).toHaveBeenCalledExactlyOnceWith(fixture.bitmap, 0, 0, fixture.dimensions.width, fixture.dimensions.height)
    expect(fixture.context.fillRect).not.toHaveBeenCalled()
  })

  it.each(['null-context', 'context-error', 'constructor-error'] as const)('fails clearly and releases allocated surfaces if HTML Canvas also has %s', (failure) => {
    const fixture = mockSampleCapabilities('null-context')
    if (failure === 'constructor-error') fixture.createElement.mockImplementation(() => { throw new Error('DOM canvas unavailable') })
    else fixture.htmlGetContext.mockImplementation(function (this: HTMLCanvasElement) {
      fixture.htmlCanvases.push(this)
      if (failure === 'context-error') throw new Error('HTML 2D unavailable')
      return null
    })
    expect(() => readPhotoSample(fixture.bitmap, fixture.dimensions)).toThrow('当前浏览器无法读取照片颜色。')
    expect(fixture.createElement).toHaveBeenCalledExactlyOnceWith('canvas')
    expect(fixture.offscreenCanvases).toHaveLength(1)
    expect(fixture.htmlCanvases).toHaveLength(failure === 'constructor-error' ? 0 : 1)
    for (const canvas of [...fixture.offscreenCanvases, ...fixture.htmlCanvases]) expect(canvas).toMatchObject({ width: 0, height: 0 })
    expect(fixture.context.drawImage).not.toHaveBeenCalled()
    expect(fixture.context.getImageData).not.toHaveBeenCalled()
    expect(fixture.bitmap.close).not.toHaveBeenCalled()
  })

  describe.each(['offscreen', 'html'] as const)('%s sampling canvas', (kind) => {
    it.each(['success', 'missing-context', 'draw-error', 'read-error'] as const)('releases the small canvas on %s and never fills or draws a frame', (outcome) => {
      const dimensions = { width: 24, height: 8 }
      const pixels = transparencySamples.mixed
      const bitmap = { width: 2400, height: 800, close: vi.fn() } as unknown as ImageBitmap
      const context = {
        imageSmoothingEnabled: false,
        imageSmoothingQuality: 'low',
        drawImage: vi.fn(), fillRect: vi.fn(), fill: vi.fn(), fillText: vi.fn(), strokeRect: vi.fn(),
        getImageData: vi.fn(() => pixels),
      }
      const canvases: Array<{ width: number; height: number }> = []
      const allocations: Array<{ width: number; height: number }> = []
      const getContext = vi.fn(function (this: { width: number; height: number }) {
        canvases.push(this)
        allocations.push({ width: this.width, height: this.height })
        return outcome === 'missing-context' ? null : context
      })
      const createElement = vi.spyOn(document, 'createElement')
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(getContext as unknown as HTMLCanvasElement['getContext'])
      if (kind === 'offscreen') {
        vi.stubGlobal('OffscreenCanvas', class {
          constructor(public width: number, public height: number) {}
          getContext = getContext
        })
      } else {
        vi.stubGlobal('OffscreenCanvas', undefined)
      }
      const error = new Error('sample read failed')
      if (outcome === 'draw-error') context.drawImage.mockImplementation(() => { throw error })
      if (outcome === 'read-error') context.getImageData.mockImplementation(() => { throw error })

      if (outcome === 'success') expect(readPhotoSample(bitmap, dimensions)).toBe(pixels)
      else if (outcome === 'missing-context') expect(() => readPhotoSample(bitmap, dimensions)).toThrow('当前浏览器无法读取照片颜色')
      else expect(() => readPhotoSample(bitmap, dimensions)).toThrow(error)

      const attempts = kind === 'offscreen' && outcome === 'missing-context' ? 2 : 1
      expect(allocations).toEqual(Array.from({ length: attempts }, () => dimensions))
      expect(getContext.mock.calls).toEqual(Array.from({ length: attempts }, () => ['2d', { willReadFrequently: true, colorSpace: 'srgb' }]))
      expect(canvases).toHaveLength(attempts)
      for (const canvas of canvases) expect(canvas).toMatchObject({ width: 0, height: 0 })
      if (kind === 'html' || outcome === 'missing-context') expect(createElement).toHaveBeenCalledExactlyOnceWith('canvas')
      else expect(createElement).not.toHaveBeenCalled()
      expect(bitmap.close).not.toHaveBeenCalled()
      expect([bitmap.width, bitmap.height]).toEqual([2400, 800])
      expect(context.fillRect).not.toHaveBeenCalled()
      expect(context.fill).not.toHaveBeenCalled()
      expect(context.fillText).not.toHaveBeenCalled()
      expect(context.strokeRect).not.toHaveBeenCalled()
      if (outcome === 'missing-context') expect(context.drawImage).not.toHaveBeenCalled()
      else {
        expect(context.imageSmoothingEnabled).toBe(true)
        expect(context.imageSmoothingQuality).toBe('high')
        expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(bitmap, 0, 0, 24, 8)
      }
      if (outcome === 'success' || outcome === 'read-error') expect(context.getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, 24, 8)
      else expect(context.getImageData).not.toHaveBeenCalled()
    })
  })
})
