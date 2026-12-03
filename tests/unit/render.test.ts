import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { poetryOfNatureStyle } from '../../src/styles/poetry-of-nature/definition'
import { renderPoetryOfNature } from '../../src/styles/poetry-of-nature/render'
import type { RenderContext, StyleContent, TextRegion, WatermarkRenderer } from '../../src/styles/types'
import type { LoadedPhoto } from '../../src/lib/image/decode'
import { EXIF_MANAGED_FIELDS, formatExif } from '../../src/lib/image/exif'
import { editorReducer, initialEditorState } from '../../src/state/editor'

const sampleContent = {
  ...poetryOfNatureStyle.defaultContent,
  photographedAt: '2026.12.02 09:30:00',
  equipment: 'NIKON Z 8',
  focalLength: '61mm',
  aperture: 'f/5.0',
  shutterSpeed: '1/50',
  iso: 'ISO5000',
}
const samplePalette = ['#d6cbb7', '#8c9b7d', '#66715d', '#394137', '#222720']

function fontSize(font: string) {
  const size = /([\d.e+-]+)px/u.exec(font)?.[1]
  if (!size) throw new Error(`Invalid canvas font: ${font}`)
  return Number(size)
}

/** A stateful 2D recorder, not a DOM screenshot or a no-op renderer mock. */
function createCanvasRecorder(nativeTracking = true) {
  const initialState = {
    font: '700 12px serif',
    fillStyle: '#ff00ff' as string | CanvasGradient,
    textAlign: 'center',
    textBaseline: 'bottom',
    direction: 'rtl',
    letterSpacing: nativeTracking ? '9px' : '0px',
    wordSpacing: nativeTracking ? '7px' : '0px',
    globalAlpha: 0.4,
    globalCompositeOperation: 'destination-out',
    shadowColor: '#000000',
    shadowBlur: 8,
    shadowOffsetX: 5,
    shadowOffsetY: 6,
    filter: 'blur(5px)',
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    transform: [2, 0, 0, 2, 20, 30],
  }
  let state = { ...initialState }
  const stack: typeof state[] = []
  const events: string[] = []
  const rectangles: { x: number; y: number; width: number; height: number; state: typeof state }[] = []
  const texts: {
    text: string; x: number; y: number; width: number
    left: number; right: number; top: number; bottom: number; state: typeof state
  }[] = []
  const images: { args: unknown[]; state: typeof state }[] = []
  const gradients: { coordinates: number[]; stops: { offset: number; color: string }[]; gradient: CanvasGradient }[] = []
  const measureText = vi.fn((text: string): TextMetrics => {
    const size = fontSize(state.font)
    const width = Array.from(text).reduce((sum, character) => {
      if (/\p{Mark}|\u200d/u.test(character)) return sum
      if (character === '\u2002') return sum + size * 0.5
      return sum + size * ((character.codePointAt(0) ?? 0) > 127 ? 1 : 0.55)
    }, 0)
    return {
      width,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: width,
      actualBoundingBoxAscent: size * 0.8,
      actualBoundingBoxDescent: size * 0.2,
    } as TextMetrics
  })
  const methods = {
    save: vi.fn(() => { stack.push({ ...state }); events.push('save') }),
    restore: vi.fn(() => {
      const saved = stack.pop()
      if (!saved) throw new Error('Unbalanced canvas restore')
      state = saved
      events.push('restore')
    }),
    setTransform: vi.fn((...transform: number[]) => { state.transform = transform }),
    measureText,
    createLinearGradient: vi.fn((...coordinates: number[]) => {
      const stops: { offset: number; color: string }[] = []
      const gradient: CanvasGradient = { addColorStop: vi.fn((offset: number, color: string) => { stops.push({ offset, color }) }) }
      gradients.push({ coordinates, stops, gradient })
      return gradient
    }),
    fillRect: vi.fn((x: number, y: number, width: number, height: number) => {
      rectangles.push({ x, y, width, height, state: { ...state } })
      events.push('rectangle')
    }),
    drawImage: vi.fn((...args: unknown[]) => {
      images.push({ args, state: { ...state } })
      events.push('photo')
    }),
    fillText: vi.fn((text: string, x: number, y: number) => {
      const metrics = measureText(text)
      texts.push({
        text, x, y, width: metrics.width,
        left: x - metrics.actualBoundingBoxLeft,
        right: x + metrics.actualBoundingBoxRight,
        top: y - metrics.actualBoundingBoxAscent,
        bottom: y + metrics.actualBoundingBoxDescent,
        state: { ...state },
      })
      events.push('text')
    }),
    getImageData: vi.fn(() => { throw new Error('Palette extraction does not belong to the renderer') }),
  }
  const context = { ...methods }
  for (const key of Object.keys(initialState) as (keyof typeof state)[]) {
    if (!nativeTracking && (key === 'letterSpacing' || key === 'wordSpacing')) continue
    Object.defineProperty(context, key, {
      get: () => state[key],
      set: (value: unknown) => { state = { ...state, [key]: value } },
    })
  }
  // The renderer must not size, encode or replace its caller-owned canvas.
  Object.defineProperty(context, 'canvas', { get: () => { throw new Error('Unexpected canvas ownership') } })
  return {
    context: context as unknown as RenderContext['context'],
    methods, events, rectangles, texts, images, gradients, initialState, stack,
    state: () => state,
  }
}

function createRequest(width = 1000, height = 700, nativeTracking = true) {
  const recorder = createCanvasRecorder(nativeTracking)
  const bitmap = Object.freeze({ width, height, close: vi.fn() })
  const request: RenderContext = {
    context: recorder.context,
    bitmap: bitmap as unknown as ImageBitmap,
    content: sampleContent,
    palette: samplePalette,
    layout: poetryOfNatureStyle.computeLayout(width, height),
    fonts: { family: 'Inter, sans-serif', lightWeight: 300, regularWeight: 400, ready: Promise.resolve() },
  }
  return { recorder, bitmap, request }
}

function deferredFonts() {
  let resolve = () => {}
  const ready = new Promise<void>((done) => { resolve = done })
  return { ready, resolve }
}

function regionFor(request: RenderContext, key: string): TextRegion {
  const region = request.layout.text[key]
  if (!region) throw new Error(`Missing text region: ${key}`)
  return region
}

function lineAt(recorder: ReturnType<typeof createCanvasRecorder>, region: TextRegion) {
  return recorder.texts.filter(({ top }) => Math.abs(top - region.y) < 1e-7)
}

function expectLineWithin(recorder: ReturnType<typeof createCanvasRecorder>, region: TextRegion, text: string) {
  const line = lineAt(recorder, region)
  expect(line.map((part) => part.text).join('')).toBe(text)
  expect(line.length).toBeGreaterThan(0)
  for (const part of line) {
    expect(part.left).toBeGreaterThanOrEqual(region.x - 1e-7)
    expect(part.right).toBeLessThanOrEqual(region.x + region.width + 1e-7)
    expect(part.top).toBeGreaterThanOrEqual(region.y - 1e-7)
    expect(part.bottom).toBeLessThanOrEqual(region.y + region.height + 1e-7)
    expect(part.state.fillStyle).toBe(region.color)
    expect(part.state.font).toMatch(new RegExp(`^${region.fontWeight} `))
    expect(part.state.font).toContain('Inter, sans-serif')
    expect(fontSize(part.state.font)).toBeLessThanOrEqual(region.fontSize)
  }
  const left = Math.min(...line.map((part) => part.left))
  const right = Math.max(...line.map((part) => part.right))
  if (region.align === 'right') expect(right).toBeCloseTo(region.x + region.width, 7)
  else if (region.align === 'center') expect((left + right) / 2).toBeCloseTo(region.x + region.width / 2, 7)
  else expect(left).toBeCloseTo(region.x, 7)
  return line
}

afterEach(() => { vi.unstubAllGlobals() })

describe('P02 shared Canvas rendering', () => {
  it('renders edited Latin titles in uppercase in the shared preview/export renderer', async () => {
    const { request, recorder } = createRequest()
    const content = { ...sampleContent, title: '  Poetry of winter  ', equipment: 'Nikon Z 8' }
    await renderPoetryOfNature({ ...request, content })
    expectLineWithin(recorder, regionFor(request, 'title'), 'POETRY OF WINTER')
    expectLineWithin(recorder, regionFor(request, 'equipment'), 'Nikon Z 8')
    expect(content.title).toBe('  Poetry of winter  ')
  })
  it.each([
    { width: 1000, hasExif: true }, { width: 6000, hasExif: true },
    { width: 1000, hasExif: false }, { width: 6000, hasExif: false },
  ])('draws all six edited fields and an uppercase title at photo width $width (source EXIF present: $hasExif)', async ({ width, hasExif }) => {
    const { request, recorder } = createRequest(width, width * 0.7)
    const sourceExif = formatExif({ DateTimeOriginal: '2026:12:02 09:30:00', Make: 'NIKON CORPORATION', Model: 'NIKON Z 8', FocalLength: 61, FNumber: 5, ExposureTime: 0.02, ISO: 5000 })
    expect(sourceExif).toEqual({ photographedAt: '2026.12.02 09:30:00', equipment: 'NIKON Z 8', focalLength: '61mm', aperture: 'f/5.0', shutterSpeed: '1/50', iso: 'ISO5000' })
    const metadata = Object.freeze(hasExif ? sourceExif : {})
    const photo: LoadedPhoto = {
      file: new File([], 'exif.jpg'), bitmap: request.bitmap as ImageBitmap,
      original: { width: 6000, height: 4200 }, preview: { width: 1000, height: 700 },
      orientation: 1, metadata, decodeMs: 1, decodePath: 'bitmap-resize', release: vi.fn(),
    }
    const defaults = poetryOfNatureStyle.defaultContent
    const loaded = editorReducer(initialEditorState(defaults, poetryOfNatureStyle.fields), { type: 'loaded', requestId: 0, photo, defaults })
    expect(loaded.content).toEqual(hasExif ? sampleContent : defaults)
    const editedExif = { photographedAt: '2026.11.30 18:20:45', equipment: 'Canon EOS R5', focalLength: '35mm', aperture: 'f/2.8', shutterSpeed: '1/125', iso: 'ISO400' }
    let edited = editorReducer(loaded, { type: 'edit', key: 'title', value: 'Poetry of winter' })
    for (const key of EXIF_MANAGED_FIELDS) {
      edited = editorReducer(edited, { type: 'edit', key, value: editedExif[key] })
      expect(editorReducer(edited, { type: 'select', key, value: 'FORGED' })).toBe(edited)
      expect(edited.content[key]).toBe(editedExif[key])
    }
    await poetryOfNatureStyle.render({ ...request, content: edited.content })
    expectLineWithin(recorder, regionFor(request, 'title'), 'POETRY OF WINTER')
    expectLineWithin(recorder, regionFor(request, 'photographedAt'), 'PHOTOGRAPHED IN : 2026.11.30 18:20:45')
    expectLineWithin(recorder, regionFor(request, 'equipment'), 'Canon EOS R5')
    expectLineWithin(recorder, regionFor(request, 'parameters'), '35mm\u2002\u2002\u2002f/2.8\u2002\u2002\u20021/125\u2002\u2002\u2002ISO400')
    expect(edited.content).toEqual({ ...defaults, ...editedExif, title: 'Poetry of winter' })
    expect(loaded.content).toEqual(hasExif ? sampleContent : defaults)
    expect(edited.photo).toBe(photo)
    expect(photo.metadata).toBe(metadata)
    expect(photo.metadata).toEqual(hasExif ? sourceExif : {})
    expect(photo.release).not.toHaveBeenCalled()
    expect(recorder.methods.drawImage).toHaveBeenCalledExactlyOnceWith(request.bitmap, request.layout.photo.x, request.layout.photo.y, width, width * 0.7)
  })
  it('makes the single preview/export entry available for HTML and offscreen contexts', () => {
    expectTypeOf(poetryOfNatureStyle.render).toEqualTypeOf<WatermarkRenderer>()
    expectTypeOf<RenderContext['context']>().toEqualTypeOf<CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D>()
    expectTypeOf<RenderContext['bitmap']>().toEqualTypeOf<ImageBitmap | HTMLCanvasElement | HTMLImageElement>()
    expect(poetryOfNatureStyle.render).toBe(renderPoetryOfNature)
    expect(poetryOfNatureStyle.renderingStatus).toBe('available')
    expect(poetryOfNatureStyle).not.toHaveProperty('renderPreview')
    expect(poetryOfNatureStyle).not.toHaveProperty('renderExport')
  })

  it.each(['html', 'offscreen'] as const)('draws through the same %s entry without DOM, decoding or ownership changes', async (kind) => {
    const { request, recorder, bitmap } = createRequest(1000, 700, kind === 'html')
    const createCanvas = vi.spyOn(document, 'createElement')
    const decode = vi.fn(() => { throw new Error('Unexpected decode') })
    const offscreen = vi.fn(() => { throw new Error('Unexpected canvas allocation') })
    vi.stubGlobal('createImageBitmap', decode)
    vi.stubGlobal('OffscreenCanvas', offscreen)
    if (kind === 'offscreen') {
      vi.stubGlobal('document', undefined)
      vi.stubGlobal('window', undefined)
    }
    try {
      const context = kind === 'html'
        ? recorder.context as CanvasRenderingContext2D
        : recorder.context as OffscreenCanvasRenderingContext2D
      await poetryOfNatureStyle.render({ ...request, context })
      expect(recorder.images).toHaveLength(1)
      expect(recorder.texts.length).toBeGreaterThan(0)
      expect(createCanvas).not.toHaveBeenCalled()
      expect(decode).not.toHaveBeenCalled()
      expect(offscreen).not.toHaveBeenCalled()
      expect(bitmap.close).not.toHaveBeenCalled()
      expect(recorder.methods.getImageData).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  describe.each([
    { name: 'landscape', width: 6000, height: 4000 },
    { name: 'portrait', width: 4000, height: 6000 },
    { name: 'square', width: 4000, height: 4000 },
    { name: 'odd', width: 4033, height: 3025 },
  ])('$name photo', ({ width, height }) => {
    it.each([1, 0.75, 0.5, 0.25])('paints the full image without crop or extra scaling at %s', async (scale) => {
      const { request, recorder } = createRequest(Math.round(width * scale), Math.round(height * scale))
      const originalBitmap = { width, height, close: vi.fn() } as unknown as ImageBitmap
      await poetryOfNatureStyle.render({ ...request, bitmap: originalBitmap })
      const { layout } = request
      expect(recorder.methods.drawImage).toHaveBeenCalledExactlyOnceWith(
        originalBitmap, layout.photo.x, layout.photo.y, Math.round(width * scale), Math.round(height * scale),
      )
      expect(recorder.rectangles[0]).toMatchObject({
        x: 0, y: 0, ...layout.canvas, state: { fillStyle: '#FCFCFA' },
      })
      expect(recorder.events.slice(0, 3)).toEqual(['save', 'rectangle', 'photo'])
      expect(recorder.images[0]?.state.transform).toEqual([1, 0, 0, 1, 0, 0])
      expect(recorder.images[0]?.state.imageSmoothingQuality).toBe('high')
      expect(originalBitmap.close).not.toHaveBeenCalled()
      const u = layout.photo.width
      const photoBottom = layout.photo.y + layout.photo.height
      for (const [key, top, size] of [
        ['title', 0.067 * u, 0.044 * u],
        ['photographedAt', 0.12 * u, 0.0175 * u],
        ['equipment', photoBottom + 0.056 * u, 0.034 * u],
        ['parameters', photoBottom + 0.112 * u, 0.015 * u],
      ] as const) {
        const line = lineAt(recorder, regionFor(request, key))
        expect(line.length).toBeGreaterThan(0)
        for (const part of line) {
          expect(part.top).toBeCloseTo(top)
          expect(fontSize(part.state.font)).toBeCloseTo(size)
        }
      }
      expect(recorder.rectangles[1]?.y).toBeCloseTo(photoBottom + 0.051 * u)
    })
  })

  it('does not measure or paint anything before the supplied fonts become ready', async () => {
    const { request, recorder } = createRequest()
    const fonts = deferredFonts()
    const rendering = poetryOfNatureStyle.render({ ...request, fonts: { ...request.fonts, ready: fonts.ready } })
    await Promise.resolve()
    expect(recorder.events).toEqual([])
    expect(recorder.methods.measureText).not.toHaveBeenCalled()
    fonts.resolve()
    await rendering
    expect(recorder.images).toHaveLength(1)
    expect(recorder.methods.measureText).toHaveBeenCalled()
  })

  it.each(['already aborted', 'aborted while waiting'])('checks cancellation after font readiness: %s', async (timing) => {
    const { request, recorder, bitmap } = createRequest()
    const fonts = deferredFonts()
    const controller = new AbortController()
    const reason = new DOMException('Superseded render', 'AbortError')
    if (timing === 'already aborted') controller.abort(reason)
    const rendering = poetryOfNatureStyle.render({
      ...request, fonts: { ...request.fonts, ready: fonts.ready }, signal: controller.signal,
    })
    const rejected = expect(rendering).rejects.toBe(reason)
    let settled = false
    void rendering.then(() => { settled = true }, () => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    if (timing === 'aborted while waiting') controller.abort(reason)
    fonts.resolve()
    await rejected
    expect(recorder.events).toEqual([])
    expect(recorder.methods.measureText).not.toHaveBeenCalled()
    expect(recorder.state()).toEqual(recorder.initialState)
    expect(bitmap.close).not.toHaveBeenCalled()
  })

  it('propagates a font loading failure without touching the drawing state', async () => {
    const { request, recorder, bitmap } = createRequest()
    const error = new Error('Font loading failed')
    await expect(poetryOfNatureStyle.render({
      ...request, fonts: { ...request.fonts, ready: Promise.reject(error) },
    })).rejects.toBe(error)
    expect(recorder.events).toEqual([])
    expect(bitmap.close).not.toHaveBeenCalled()
  })

  it('draws the four text lines with their supplied colors, fonts and alignments', async () => {
    const { request, recorder } = createRequest()
    await poetryOfNatureStyle.render(request)
    const expected = {
      title: 'POETRY OF NATURE',
      photographedAt: 'PHOTOGRAPHED IN : 2026.12.02 09:30:00',
      equipment: 'NIKON Z 8',
      parameters: '61mm\u2002\u2002\u2002f/5.0\u2002\u2002\u20021/50\u2002\u2002\u2002ISO5000',
    }
    for (const [key, text] of Object.entries(expected)) {
      const region = regionFor(request, key)
      const line = expectLineWithin(recorder, region, text)
      expect(fontSize(line[0]!.state.font)).toBeCloseTo(region.fontSize)
    }
    expect(recorder.methods.fillText.mock.calls.every((call) => call.length === 3)).toBe(true)
  })

  it('shows a date placeholder but invents no equipment or shooting data for empty content', async () => {
    const { request, recorder } = createRequest()
    await poetryOfNatureStyle.render({ ...request, content: poetryOfNatureStyle.defaultContent })
    expectLineWithin(recorder, regionFor(request, 'photographedAt'), 'PHOTOGRAPHED IN : YYYY.MM.DD HH:mm:ss')
    expect(lineAt(recorder, regionFor(request, 'equipment'))).toEqual([])
    expect(lineAt(recorder, regionFor(request, 'parameters'))).toEqual([])
    expect(recorder.texts.map(({ text }) => text).join('')).toBe('POETRY OF NATUREPHOTOGRAPHED IN : YYYY.MM.DD HH:mm:ss')
  })

  it.each([
    { values: { focalLength: ' 61mm ', aperture: ' f/5.0 ', shutterSpeed: ' 1/50 ', iso: ' ISO5000 ' }, expected: '61mm\u2002\u2002\u2002f/5.0\u2002\u2002\u20021/50\u2002\u2002\u2002ISO5000' },
    { values: { focalLength: '', aperture: 'f/2.8', shutterSpeed: ' ', iso: 'ISO100' }, expected: 'f/2.8\u2002\u2002\u2002ISO100' },
    { values: { focalLength: ' 61\tmm\n', aperture: 'f/5.0', shutterSpeed: '1/50', iso: ' ISO  5000 ' }, expected: '61 mm\u2002\u2002\u2002f/5.0\u2002\u2002\u20021/50\u2002\u2002\u2002ISO 5000' },
    { values: { focalLength: '', aperture: '', shutterSpeed: '1/125', iso: '' }, expected: '1/125' },
    { values: { focalLength: '', aperture: '', shutterSpeed: '', iso: '' }, expected: '' },
  ])('combines only populated, preformatted parameter fields: $expected', async ({ values, expected }) => {
    const { request, recorder } = createRequest()
    const content = Object.freeze({ ...sampleContent, ...values, parameters: 'DO NOT DRAW' })
    await poetryOfNatureStyle.render({ ...request, content })
    expect(content).toEqual({ ...sampleContent, ...values, parameters: 'DO NOT DRAW' })
    const region = regionFor(request, 'parameters')
    if (expected) expectLineWithin(recorder, region, expected)
    else expect(lineAt(recorder, region)).toEqual([])
    expect(recorder.texts.map(({ text }) => text).join('')).not.toContain('DO NOT DRAW')
  })

  it('measures parameter separators as three en-spaces (1.5em) without normalizing the joined line', async () => {
    const { request, recorder } = createRequest()
    const separator = '\u2002\u2002\u2002'
    const fields = ['61mm', 'f/5.0', '1/50', 'ISO5000']
    const text = fields.join(separator)
    await poetryOfNatureStyle.render(request)
    const region = regionFor(request, 'parameters')
    const line = expectLineWithin(recorder, region, text)
    expect(line).toHaveLength(1)
    expect(region.letterSpacing).toBe(0)
    expect(recorder.methods.measureText).toHaveBeenCalledWith(text)
    const fieldWidth = fields.join('').length * region.fontSize * 0.55
    const gapWidth = (line[0]!.width - fieldWidth) / (fields.length - 1)
    expect(gapWidth).toBeCloseTo(1.5 * region.fontSize)
    expect(gapWidth / request.layout.photo.width).toBeCloseTo(0.0225)
  })

  it.each([
    { key: 'title', content: { title: '山川湖海与自然之诗'.repeat(30) }, text: '山川湖海与自然之诗'.repeat(30) },
    { key: 'title', content: { title: 'W'.repeat(600) }, text: 'W'.repeat(600) },
    { key: 'equipment', content: { equipment: 'NIKON超长相机与镜头名称'.repeat(30) }, text: 'NIKON超长相机与镜头名称'.repeat(30) },
    { key: 'photographedAt', content: { photographedAt: '很长的拍摄时间'.repeat(30) }, text: `PHOTOGRAPHED IN : ${'很长的拍摄时间'.repeat(30)}` },
    { key: 'parameters', content: { focalLength: '1234567890'.repeat(30), aperture: 'f/5.0', shutterSpeed: '1/50', iso: 'ISO5000' }, text: `${'1234567890'.repeat(30)}\u2002\u2002\u2002f/5.0\u2002\u2002\u20021/50\u2002\u2002\u2002ISO5000` },
  ])('shrinks long $key content without clipping, truncation or distortion', async ({ key, content, text }) => {
    const { request, recorder } = createRequest(4033, 3025, false)
    const originalLayout = structuredClone(request.layout)
    await poetryOfNatureStyle.render({ ...request, content: { ...sampleContent, ...content } as StyleContent })
    const region = regionFor(request, key)
    const line = expectLineWithin(recorder, region, text)
    const size = fontSize(line[0]!.state.font)
    expect(size).toBeGreaterThan(0)
    expect(size).toBeLessThan(region.fontSize)
    if (region.letterSpacing > 0) {
      const first = line[0]!
      const spacing = line[1]!.x - first.x - first.width
      expect(spacing / region.letterSpacing).toBeCloseTo(size / region.fontSize, 7)
    }
    expect(recorder.methods.fillText.mock.calls.every((call) => call.length === 3)).toBe(true)
    expect(request.layout).toEqual(originalLayout)
    expect(recorder.methods.drawImage).toHaveBeenCalledExactlyOnceWith(request.bitmap, 121, 746, 4033, 3025)
    if (key === 'equipment' || key === 'parameters') {
      expect(Math.min(...line.map((part) => part.left))).toBeGreaterThan(request.layout.palette.x + request.layout.palette.width)
    }
  })

  it('tracks complete CJK, combining-mark and emoji graphemes without native letterSpacing', async () => {
    const { request, recorder } = createRequest(1000, 700, false)
    const photographedAt = '山 e\u0301 👩‍💻 🇨🇳 𠮷'
    await poetryOfNatureStyle.render({ ...request, content: { ...sampleContent, photographedAt } })
    const region = regionFor(request, 'photographedAt')
    const line = expectLineWithin(recorder, region, `PHOTOGRAPHED IN : ${photographedAt}`)
    for (const grapheme of ['山', 'e\u0301', '👩‍💻', '🇨🇳', '𠮷']) {
      expect(line.map(({ text }) => text)).toContain(grapheme)
    }
    for (let index = 1; index < line.length; index += 1) {
      expect(line[index]!.x - line[index - 1]!.x - line[index - 1]!.width).toBeCloseTo(region.letterSpacing)
    }
  })

  it('honors region height and center alignment as well as width', async () => {
    const { request, recorder } = createRequest()
    const title = { ...regionFor(request, 'title'), align: 'center' as const, height: 10 }
    await poetryOfNatureStyle.render({
      ...request, layout: { ...request.layout, text: { ...request.layout.text, title } },
    })
    const line = expectLineWithin(recorder, title, 'POETRY OF NATURE')
    expect(fontSize(line[0]!.state.font)).toBeCloseTo(10)
  })

  it('measures actual ink overhangs and tall glyphs, not just advance widths', async () => {
    const { request, recorder } = createRequest()
    recorder.methods.measureText.mockImplementation((text) => {
      const size = fontSize(recorder.state().font)
      const width = Array.from(text).length * size
      return {
        width, actualBoundingBoxLeft: size * 0.2, actualBoundingBoxRight: width + size * 0.3,
        actualBoundingBoxAscent: size, actualBoundingBoxDescent: size * 0.5,
      } as TextMetrics
    })
    await poetryOfNatureStyle.render({ ...request, content: { ...sampleContent, equipment: '长器材名称'.repeat(20) } })
    expectLineWithin(recorder, regionFor(request, 'title'), 'POETRY OF NATURE')
    expectLineWithin(recorder, regionFor(request, 'equipment'), '长器材名称'.repeat(20))
  })

  it('normalizes whitespace to keep edited content on a single line', async () => {
    const { request, recorder } = createRequest()
    await poetryOfNatureStyle.render({ ...request, content: { ...sampleContent, title: '  山川\n\t湖海  ' } })
    expectLineWithin(recorder, regionFor(request, 'title'), '山川 湖海')
  })

  it.each([4, 5])('draws %i supplied palette colors in order with equal, gapless fractional boundaries', async (count) => {
    const { request, recorder } = createRequest(4033, 3025)
    const palette = Object.freeze(samplePalette.slice(0, count))
    await poetryOfNatureStyle.render({ ...request, palette, content: { ...sampleContent, paletteCount: count === 4 ? 5 : 4 } })
    const strip = request.layout.palette
    const expectedWidth = request.layout.photo.width * (count === 4 ? 0.333 : 0.437)
    expect(recorder.gradients).toHaveLength(1)
    const { gradient, stops, coordinates } = recorder.gradients[0]!
    expect(coordinates[0]).toBe(strip.x)
    expect([coordinates[1], coordinates[3]]).toEqual([strip.y, strip.y])
    expect(coordinates[2]).toBeCloseTo(strip.x + expectedWidth, 9)
    const painted = recorder.rectangles[1]!
    expect(painted.width).toBeCloseTo(expectedWidth, 9)
    expect(coordinates[2]! - coordinates[0]!).toBeCloseTo(painted.width, 9)
    expect(stops).toEqual(palette.flatMap((color, index) => [
      { offset: index / count, color }, { offset: (index + 1) / count, color },
    ]))
    for (let index = 0; index < count; index += 1) {
      expect((stops[index * 2 + 1]!.offset - stops[index * 2]!.offset) * painted.width).toBeCloseTo(expectedWidth / count, 9)
      if (index > 0) expect(stops[index * 2]!.offset).toBe(stops[index * 2 - 1]!.offset)
    }
    // A single paint is essential: adjacent fillRects leak the background at
    // fractional edges even when their mathematical boundaries are identical.
    expect(recorder.rectangles.slice(1)).toHaveLength(1)
    expect(painted).toMatchObject({ x: strip.x, y: strip.y, height: strip.height, state: { fillStyle: gradient } })
    expect(strip.width).toBeCloseTo(request.layout.photo.width * 0.437, 9)
    expect(recorder.methods.getImageData).not.toHaveBeenCalled()
  })

  it.each([1, 0.75, 0.5, 0.25])('paints four colors shorter than five at scale %s despite a pending paletteCount', async (scale) => {
    const width = Math.round(4033 * scale)
    const height = Math.round(3025 * scale)
    const four = createRequest(width, height)
    const five = createRequest(width, height)
    const originalLayout = structuredClone(four.request.layout)
    await poetryOfNatureStyle.render({
      ...four.request, palette: samplePalette.slice(0, 4), content: { ...sampleContent, paletteCount: 5 },
    })
    await poetryOfNatureStyle.render({
      ...five.request, palette: samplePalette, content: { ...sampleContent, paletteCount: 4 },
    })
    const fourStrip = four.recorder.rectangles[1]!
    const fiveStrip = five.recorder.rectangles[1]!
    expect(fourStrip.width).toBeLessThan(fiveStrip.width)
    expect(fourStrip.width / fiveStrip.width).toBeCloseTo(0.333 / 0.437, 9)
    expect(fourStrip.width / width).toBeCloseTo(0.333, 9)
    expect(fiveStrip.width / width).toBeCloseTo(0.437, 9)
    const photoBottom = originalLayout.photo.y + height
    for (const strip of [fourStrip, fiveStrip]) {
      expect(strip.x).toBe(originalLayout.photo.x)
      expect((strip.y - photoBottom) / width).toBeCloseTo(0.051, 9)
      expect(strip.height / width).toBeCloseTo(0.034, 9)
    }
    expect(four.request.layout).toEqual(originalLayout)
    expect(five.request.layout).toEqual(originalLayout)
  })

  it.each([
    { name: 'empty', palette: [] },
    { name: 'single', palette: ['#222222'] },
    { name: 'two colors', palette: samplePalette.slice(0, 2) },
    { name: 'three colors', palette: samplePalette.slice(0, 3) },
    { name: 'six colors', palette: [...samplePalette, '#ffffff'] },
    { name: 'repeated', palette: ['#222222', '#222222', '#222222', '#222222'] },
  ])('accepts a $name palette without inventing colors', async ({ palette }) => {
    const { request, recorder } = createRequest()
    await poetryOfNatureStyle.render({ ...request, palette, content: { ...sampleContent, paletteCount: 4 } })
    if (palette.length === 0) {
      expect(recorder.gradients).toEqual([])
      expect(recorder.rectangles).toHaveLength(1)
    } else {
      expect(recorder.gradients[0]?.stops.filter((_, index) => index % 2 === 0).map(({ color }) => color)).toEqual(palette)
      expect(recorder.rectangles).toHaveLength(2)
      const expectedWidth = request.layout.photo.width * (palette.length === 4 ? 0.333 : 0.437)
      expect(recorder.rectangles[1]?.width).toBeCloseTo(expectedWidth, 9)
    }
    expect(recorder.rectangles.every(({ x, width }) => Number.isFinite(x) && Number.isFinite(width))).toBe(true)
  })

  it('never reads or draws location metadata or unrecognized text regions', async () => {
    const { request, recorder } = createRequest()
    const content: StyleContent = { ...sampleContent }
    for (const key of ['gps', 'latitude', 'longitude', 'coordinates', 'location', 'parameters']) {
      Object.defineProperty(content, key, { enumerable: true, get: () => { throw new Error(`Unexpected read: ${key}`) } })
    }
    await poetryOfNatureStyle.render({
      ...request, content,
      layout: { ...request.layout, text: { ...request.layout.text, coordinates: regionFor(request, 'title') } },
    })
    const drawn = recorder.texts.map(({ text }) => text).join('')
    expect(drawn).toBe('POETRY OF NATUREPHOTOGRAPHED IN : 2026.12.02 09:30:00NIKON Z 861mm\u2002\u2002\u2002f/5.0\u2002\u2002\u20021/50\u2002\u2002\u2002ISO5000')
    expect(drawn).not.toMatch(/GPS|latitude|longitude|coordinates|location|经纬|坐标/iu)
  })

  it('never adds the static cover author or shooting data to user renders', async () => {
    const { request, recorder } = createRequest(1365, 2048)
    await poetryOfNatureStyle.render({
      ...request, content: { ...sampleContent, credit: '©️丁满', author: '丁满' },
    })
    const drawn = recorder.texts.map(({ text }) => text).join('')
    expect(drawn).not.toMatch(/丁满|©|2026\.11\.29|ISO640/u)
    expect(drawn).toContain('2026.12.02 09:30:00')
    expect(drawn).toContain('ISO5000')
    expect(Object.keys(request.layout.text)).toEqual(['title', 'photographedAt', 'equipment', 'parameters'])
  })

  it('isolates all drawing state and restores the caller state after success', async () => {
    const { request, recorder } = createRequest()
    await poetryOfNatureStyle.render(request)
    expect(recorder.methods.save).toHaveBeenCalledOnce()
    expect(recorder.methods.restore).toHaveBeenCalledOnce()
    expect(recorder.state()).toEqual(recorder.initialState)
    expect(recorder.stack).toEqual([])
    for (const paint of [...recorder.rectangles, ...recorder.images, ...recorder.texts]) {
      expect(paint.state).toMatchObject({
        globalAlpha: 1, globalCompositeOperation: 'source-over',
        shadowColor: 'transparent', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
        filter: 'none', transform: [1, 0, 0, 1, 0, 0],
        textBaseline: 'alphabetic', textAlign: 'left', direction: 'ltr',
        letterSpacing: '0px', wordSpacing: '0px',
      })
    }
    expect(recorder.events.at(-1)).toBe('restore')
  })

  it.each(['photo', 'text', 'palette'])('restores the state even if %s painting throws, without closing the bitmap', async (stage) => {
    const { request, recorder, bitmap } = createRequest()
    const error = new Error('Drawing failed')
    if (stage === 'photo') recorder.methods.drawImage.mockImplementationOnce(() => { throw error })
    if (stage === 'text') recorder.methods.fillText.mockImplementationOnce(() => { throw error })
    if (stage === 'palette') recorder.methods.fillRect.mockImplementation((...args) => {
      if (args[0] !== 0 || args[1] !== 0) throw error
    })
    await expect(poetryOfNatureStyle.render(request)).rejects.toBe(error)
    expect(recorder.methods.restore).toHaveBeenCalledOnce()
    expect(recorder.state()).toEqual(recorder.initialState)
    expect(recorder.stack).toEqual([])
    expect(bitmap.close).not.toHaveBeenCalled()
  })
})
