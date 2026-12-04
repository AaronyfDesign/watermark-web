import { afterEach, describe, expect, it, vi } from 'vitest'
import { iAmSloganStyle } from '../../src/styles/i-am-slogan/definition'
import { createIAmInitialContent } from '../../src/styles/i-am-slogan/content'
import { computeIAmSloganLayout, computeSloganBand } from '../../src/styles/i-am-slogan/layout'
import type { SloganBand, SloganMeasurer, SloganLine } from '../../src/styles/i-am-slogan/layout'
import { renderIAmSlogan } from '../../src/styles/i-am-slogan/render'
import type { Rectangle, RenderContext, StyleContent } from '../../src/styles/types'

const EPSILON = 1e-7
const positions = [{ position: 'upper', fraction: 0.33 }, { position: 'center', fraction: 0.5 }, { position: 'lower', fraction: 0.62 }] as const
const photos = [
  { name: 'landscape', width: 1200, height: 800 },
  { name: 'portrait', width: 800, height: 1200 },
  { name: 'square', width: 1000, height: 1000 },
  { name: 'odd', width: 4033, height: 3025 },
]
const statements = [
  { name: 'short', input: '  go\n now  ', expected: 'GO NOW' },
  { name: 'long', input: 'w'.repeat(120), expected: 'W'.repeat(120) },
  { name: 'empty', input: ' \t\n ', expected: '' },
  { name: 'Unicode', input: '山 e\u0301 👩‍💻 🇨🇳 𠮷 ß', expected: '山 E\u0301 👩‍💻 🇨🇳 𠮷 ß' },
]
const metricSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const segments = (text: string) => Array.from(metricSegmenter.segment(text), ({ segment }) => segment)
const advanceWidth = (text: string, size: number) => segments(text).reduce((sum, part) => sum + size * (part === ' ' ? 0.3 : /^[\x21-\x7e]/u.test(part) ? 0.55 : 1), 0)
// Independent synthetic font metrics, including a left ink overhang. No production
// layout/constants/normalizer are used to generate the expected geometry.
const measure: SloganMeasurer = (text, size, _weight, spacing) => ({
  width: advanceWidth(text, size) + Math.max(0, segments(text).length - 1) * spacing + size * 0.1,
  left: -size * 0.1, ascent: size * 0.8, descent: size * 0.2,
})
const contentFor = (statement: string, extra: StyleContent = {}): StyleContent => Object.freeze({
  statement, position: 'center', watermarkScale: 100, backing: false, backingOpacity: 50, ...extra,
})

function expectTextInside(line: SloganLine, box: Rectangle, padding: number) {
  const metrics = measure(line.value, line.fontSize, line.weight, line.spacing)
  expect(line.x + metrics.left).toBeCloseTo(box.x + padding, 7)
  expect(line.x + metrics.left + metrics.width).toBeCloseTo(box.x + box.width - padding, 7)
  const top = line.baseline - metrics.ascent
  const bottom = line.baseline + metrics.descent
  expect(top).toBeGreaterThanOrEqual(box.y - EPSILON)
  expect(bottom).toBeLessThanOrEqual(box.y + box.height + EPSILON)
  expect((top + bottom) / 2).toBeCloseTo(box.y + box.height / 2, 7)
}

function expectBand(band: SloganBand, width: number, height: number, fraction: number, statement: string) {
  expect(band.width).toBeGreaterThan(0)
  expect(band.width).toBeLessThanOrEqual(width * 0.86 + EPSILON)
  expect(band.left.x + band.width / 2).toBeCloseTo(width / 2, 7)
  expect(band.left.y + band.height / 2).toBeCloseTo(height * fraction, 7)
  expect(band.padding / band.height).toBeCloseTo(0.3)
  expect(band.border).toBeCloseTo(Math.max(2, band.height * 0.035))
  expect(band.prefix.value).toBe('I AM')
  expect(band.prefix.weight).toBeGreaterThan(band.statement?.weight ?? 400)
  expectTextInside(band.prefix, band.left, band.padding)
  const boxes = [band.left]
  if (statement) {
    expect(band.right).not.toBeNull()
    expect(band.statement).not.toBeNull()
    const right = band.right!
    boxes.push(right)
    expect(right.x).toBeCloseTo(band.left.x + band.left.width, 7)
    expect(right.y).toBe(band.left.y)
    expect(right.height).toBe(band.left.height)
    expect(band.width).toBeCloseTo(band.left.width + right.width, 7)
    expect(band.statement!.value).toBe(statement)
    expect(band.statement!.weight).toBe(400)
    expect(band.statement!.spacing).toBeGreaterThan(0)
    expectTextInside(band.statement!, right, band.padding)
  } else {
    expect(band.right).toBeNull()
    expect(band.statement).toBeNull()
    expect(band.width).toBe(band.left.width)
  }
  for (const box of boxes) {
    expect(Object.values(box).every(Number.isFinite)).toBe(true)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.width).toBeGreaterThan(0)
    expect(box.height).toBe(band.height)
    expect(box.x + box.width).toBeLessThanOrEqual(width + EPSILON)
    expect(box.y + box.height).toBeLessThanOrEqual(height + EPSILON)
  }
}

describe('I AM independent target-pixel geometry', () => {
  it.each(photos)('keeps the whole $name photo without a frame or metadata regions', ({ width, height }) => {
    const layout = computeIAmSloganLayout(width, height)
    expect(layout.canvas).toEqual({ width, height })
    expect(layout.photo).toEqual({ x: 0, y: 0, width, height })
    expect(layout.background).toBe('transparent')
    expect(layout.text).toEqual({})
    expect(layout.palette).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })

  describe.each(photos)('$name', ({ width, height }) => {
    it.each(statements)('fits $name at all three positions, 50/100/150% and both backing states', ({ input, expected }) => {
      for (const { position, fraction } of positions) {
        for (const watermarkScale of [50, 100, 150]) {
          for (const backing of [false, true]) {
            const content = contentFor(input, { position, watermarkScale, backing })
            const snapshot = { ...content }
            const band = computeSloganBand(width, height, content, measure)
            expectBand(band, width, height, fraction, expected)
            expect(band.backing).toBe(backing)
            expect(band.backingOpacity).toBe(backing ? 0.5 : 0)
            expect(content).toEqual(snapshot)
            expect(computeSloganBand(width, height, content, measure)).toEqual(band)
          }
        }
      }
    })

    it('scales a short band uniformly before the width limit, rather than scaling only text', () => {
      const baseHeight = Math.min(width * 0.12, height * (width > height ? 0.105 : 0.125))
      const bands = [50, 100, 150].map((watermarkScale) => computeSloganBand(width, height, contentFor('GO', { watermarkScale }), measure))
      for (const [index, scale] of [0.5, 1, 1.5].entries()) {
        const band = bands[index]!
        expect(band.height).toBeCloseTo(baseHeight * scale)
        for (const key of ['width', 'height', 'padding'] as const) expect(band[key] / bands[1]![key]).toBeCloseTo(scale)
        expect(band.prefix.fontSize / bands[1]!.prefix.fontSize).toBeCloseTo(scale)
        expect(band.statement!.fontSize / bands[1]!.statement!.fontSize).toBeCloseTo(scale)
        expect(band.statement!.spacing / bands[1]!.statement!.spacing).toBeCloseTo(scale)
      }
    })
  })

  it('shrinks the whole long band, preserving relative metrics and all 120 characters', () => {
    const short = computeSloganBand(800, 1200, contentFor('GO'), measure)
    const long = computeSloganBand(800, 1200, contentFor('W'.repeat(120)), measure)
    expect(long.height).toBeLessThan(short.height)
    expect(long.width).toBeGreaterThan(800 * 0.8)
    expectBand(long, 800, 1200, 0.5, 'W'.repeat(120))
    for (const band of [short, long]) {
      expect(band.prefix.fontSize / band.height).toBeCloseTo(short.prefix.fontSize / short.height)
      expect(band.statement!.fontSize / band.height).toBeCloseTo(short.statement!.fontSize / short.height)
      expect(band.padding / band.height).toBeCloseTo(0.3)
      expect(band.statement!.spacing / band.statement!.fontSize).toBeCloseTo(short.statement!.spacing / short.statement!.fontSize)
    }
  })

  it('remeasures quantized font metrics instead of assuming widths are exactly linear', () => {
    const quantized: SloganMeasurer = (text, size, weight, spacing) => ({ ...measure(text, size, weight, spacing), width: Math.ceil(measure(text, size, weight, spacing).width) })
    const measured = vi.fn(quantized)
    const band = computeSloganBand(321, 481, contentFor('W'.repeat(120), { watermarkScale: 150 }), measured)
    expect(band.width).toBeLessThanOrEqual(321 * 0.86 + EPSILON)
    expect(band.statement!.value).toBe('W'.repeat(120))
    expect(measured.mock.calls.length).toBeGreaterThan(2)
    expect(band.right!.width).toBeCloseTo(quantized('W'.repeat(120), band.statement!.fontSize, 400, band.statement!.spacing).width + 2 * band.padding)
  })

  it('changes only the vertical position or backing properties for those controls', () => {
    const base = computeSloganBand(1200, 800, contentFor('GO'), measure)
    expect(computeSloganBand(1200, 800, contentFor('GO', { backing: true }), measure)).toEqual({ ...base, backing: true, backingOpacity: 0.5 })
    for (const { position, fraction } of positions) {
      const band = computeSloganBand(1200, 800, contentFor('GO', { position }), measure)
      const dy = 800 * (fraction - 0.5)
      expect(band).toEqual({
        ...base,
        left: { ...base.left, y: expect.closeTo(base.left.y + dy, 7) },
        right: { ...base.right!, y: expect.closeTo(base.right!.y + dy, 7) },
        prefix: { ...base.prefix, baseline: expect.closeTo(base.prefix.baseline + dy, 7) },
        statement: { ...base.statement!, baseline: expect.closeTo(base.statement!.baseline + dy, 7) },
      })
    }
  })

  it.each([
    { value: -1, alpha: 0 }, { value: 0, alpha: 0 }, { value: 1, alpha: 0.01 },
    { value: 50, alpha: 0.5 }, { value: 99, alpha: 0.99 }, { value: 100, alpha: 1 }, { value: 101, alpha: 1 },
    { value: NaN, alpha: 0.5 }, { value: Infinity, alpha: 0.5 }, { value: -Infinity, alpha: 0.5 },
    { value: '100', alpha: 0.5 }, { value: true, alpha: 0.5 }, { value: false, alpha: 0.5 },
  ])('clamps/falls back opacity $value to $alpha without changing geometry and always disables it when off', ({ value, alpha }) => {
    const base = computeSloganBand(1200, 800, contentFor('GO'), measure)
    for (const backing of [false, true]) {
      const content = contentFor('GO', { backing, backingOpacity: value })
      expect(computeSloganBand(1200, 800, content, measure)).toEqual({ ...base, backing, backingOpacity: backing ? alpha : 0 })
      expect(content.backingOpacity).toBe(value)
    }
  })

  it('defaults missing opacity to 50% only for the boolean true backing flag', () => {
    const base = computeSloganBand(1200, 800, contentFor('GO'), measure)
    expect(computeSloganBand(1200, 800, { statement: 'GO', backing: true }, measure)).toEqual({ ...base, backing: true, backingOpacity: 0.5 })
    for (const backing of ['true', 1, false]) {
      expect(computeSloganBand(1200, 800, { statement: 'GO', backing, backingOpacity: 100 }, measure)).toEqual(base)
    }
    expect(computeSloganBand(1200, 800, {}, measure).statement?.value).toBe('SLOGAN')
  })

  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid dimensions %s before measuring', (invalid) => {
    const measured = vi.fn(measure)
    for (const [width, height] of [[invalid, 100], [100, invalid]]) {
      expect(() => computeIAmSloganLayout(width!, height!)).toThrow(RangeError)
      expect(() => computeSloganBand(width!, height!, contentFor('GO'), measured)).toThrow(RangeError)
    }
    expect(measured).not.toHaveBeenCalled()
  })

  it.each([[1, 1], [1, 100], [100, 1], [16, 16]])('keeps %i × %i arithmetic finite without claiming a readable 2px frame', (width, height) => {
    // Spec conflict: on a 1px image, a >=2px outline and a fully contained,
    // readable two-block slogan are impossible. Check numeric/layout contracts,
    // not fabricated visual containment or legibility at these dimensions.
    expect(computeIAmSloganLayout(width, height).canvas).toEqual({ width, height })
    const band = computeSloganBand(width, height, contentFor('W'.repeat(120)), measure)
    expectBand(band, width, height, 0.5, 'W'.repeat(120))
    expect(band.border).toBeGreaterThanOrEqual(2)
  })
})

function fontSize(font: string) {
  const match = /([\d.e+-]+)px/u.exec(font)
  if (!match) throw new Error(`Invalid font: ${font}`)
  return Number(match[1])
}

/** Stateful Canvas boundary. It records real renderer operations and ink bounds;
 * it does not call the production geometry function to create expected results. */
function createRecorder(nativeTracking = true) {
  const initial = {
    font: '700 12px serif', fillStyle: '#ff00ff', strokeStyle: '#ff00ff', lineWidth: 9,
    textAlign: 'right', textBaseline: 'bottom', direction: 'rtl', letterSpacing: '9px', wordSpacing: '7px',
    globalAlpha: 0.4, globalCompositeOperation: 'destination-out', filter: 'blur(4px)',
    shadowColor: '#ff0000', shadowBlur: 4, shadowOffsetX: 3, shadowOffsetY: 2,
    imageSmoothingEnabled: false, imageSmoothingQuality: 'low',
    transform: [2, 0, 0, 2, 10, 20], dash: [3, 2],
  }
  let state = { ...initial }
  const stack: typeof state[] = []
  const events: string[] = []
  const fills: (Rectangle & { state: typeof state })[] = []
  const strokes: (Rectangle & { state: typeof state })[] = []
  const texts: { text: string; x: number; y: number; left: number; right: number; top: number; bottom: number; advance: number; state: typeof state }[] = []
  const images: { args: unknown[]; state: typeof state }[] = []
  const methods = {
    save: vi.fn(() => { stack.push({ ...state }); events.push('save') }),
    restore: vi.fn(() => {
      const saved = stack.pop()
      if (!saved) throw new Error('Unbalanced restore')
      state = saved; events.push('restore')
    }),
    setTransform: vi.fn((...transform: number[]) => { state.transform = transform }),
    setLineDash: vi.fn((dash: number[]) => { state.dash = [...dash] }),
    measureText: vi.fn((text: string): TextMetrics => {
      const size = fontSize(state.font)
      const width = advanceWidth(text, size) + (nativeTracking ? Math.max(0, segments(text).length - 1) * Number.parseFloat(state.letterSpacing) : 0)
      return { width, actualBoundingBoxLeft: size * 0.1, actualBoundingBoxRight: width, actualBoundingBoxAscent: size * 0.8, actualBoundingBoxDescent: size * 0.2 } as TextMetrics
    }),
    clearRect: vi.fn(() => { events.push('clear') }),
    drawImage: vi.fn((...args: unknown[]) => { images.push({ args, state: { ...state } }); events.push('photo') }),
    fillRect: vi.fn((x: number, y: number, width: number, height: number) => { fills.push({ x, y, width, height, state: { ...state } }); events.push('fill') }),
    strokeRect: vi.fn((x: number, y: number, width: number, height: number) => { strokes.push({ x, y, width, height, state: { ...state } }); events.push('stroke') }),
    fillText: vi.fn((text: string, x: number, y: number) => {
      const metrics = methods.measureText(text)
      texts.push({ text, x, y, left: x - metrics.actualBoundingBoxLeft, right: x + metrics.actualBoundingBoxRight,
        top: y - metrics.actualBoundingBoxAscent, bottom: y + metrics.actualBoundingBoxDescent, advance: metrics.width, state: { ...state } })
      events.push('text')
    }),
    getImageData: vi.fn(() => { throw new Error('Renderer must not sample a palette') }),
    putImageData: vi.fn(() => { throw new Error('Renderer must not rewrite source pixels') }),
    createLinearGradient: vi.fn(() => { throw new Error('No palette or photo-wide overlay') }),
  }
  const context = { ...methods }
  for (const key of Object.keys(initial) as (keyof typeof initial)[]) {
    if (!nativeTracking && (key === 'letterSpacing' || key === 'wordSpacing')) continue
    Object.defineProperty(context, key, { get: () => state[key], set: (value: unknown) => { state = { ...state, [key]: value } } })
  }
  Object.defineProperty(context, 'canvas', { get: () => { throw new Error('Renderer does not own its canvas') } })
  return { context: context as unknown as RenderContext['context'], methods, fills, strokes, texts, images, initial, events, stack, state: () => state }
}

function createRequest(width = 1200, height = 800, nativeTracking = true, content = contentFor('still blooming')) {
  const recorder = createRecorder(nativeTracking)
  const bitmap = Object.freeze({ width, height, close: vi.fn() })
  const layout = computeIAmSloganLayout(width, height)
  Object.freeze(layout.canvas); Object.freeze(layout.photo); Object.freeze(layout.text); Object.freeze(layout.palette); Object.freeze(layout)
  const request: RenderContext = {
    context: recorder.context, bitmap: bitmap as unknown as ImageBitmap, content, layout,
    palette: Object.freeze([]), fonts: Object.freeze({ family: '"Local Test Sans", sans-serif', lightWeight: 300, regularWeight: 400, ready: Promise.resolve() }),
  }
  return { request, recorder, bitmap }
}

function expectRestored(recorder: ReturnType<typeof createRecorder>) {
  expect(recorder.methods.save).toHaveBeenCalledOnce()
  expect(recorder.methods.restore).toHaveBeenCalledOnce()
  expect(recorder.state()).toEqual(recorder.initial)
  expect(recorder.stack).toEqual([])
}

function expectPaintedBand(recorder: ReturnType<typeof createRecorder>, width: number, height: number, expected: string, fraction = 0.5, backingOpacity = 0) {
  const left = recorder.fills[0]!
  expect(left.state.fillStyle).toBe('#FFE000')
  expect(left.y + left.height / 2).toBeCloseTo(height * fraction)
  let totalWidth = left.width
  if (expected) {
    expect(recorder.strokes).toHaveLength(1)
    const stroke = recorder.strokes[0]!
    const border = stroke.state.lineWidth
    expect(border).toBeGreaterThanOrEqual(2)
    expect(stroke.state.strokeStyle).toBe('#FFE000')
    const right = { x: stroke.x - border / 2, y: stroke.y - border / 2, width: stroke.width + border, height: stroke.height + border }
    expect(right.x).toBeCloseTo(left.x + left.width)
    expect(right.y).toBeCloseTo(left.y)
    expect(right.height).toBeCloseTo(left.height)
    totalWidth += right.width
    const line = recorder.texts.slice(1)
    expect(line.map(({ text }) => text).join('')).toBe(expected)
    for (const text of line) {
      expect(text.state.fillStyle).toBe('#FFFFFF')
      expect(text.state.font).toMatch(/^400 /u)
      expect(text.left).toBeGreaterThanOrEqual(right.x - EPSILON)
      expect(text.right).toBeLessThanOrEqual(right.x + right.width + EPSILON)
      expect(text.top).toBeGreaterThanOrEqual(right.y - EPSILON)
      expect(text.bottom).toBeLessThanOrEqual(right.y + right.height + EPSILON)
    }
    if (backingOpacity > 0) {
      const backingRect = recorder.fills[1]!
      const black = /^rgba\(0,\s*0,\s*0,\s*([\d.]+)\)$/u.exec(backingRect.state.fillStyle)
      expect(black).not.toBeNull()
      expect(Number(black![1])).toBeGreaterThan(0)
      expect(Number(black![1])).toBeLessThanOrEqual(1)
      expect(Number(black![1])).toBe(backingOpacity)
      expect(backingRect.state.fillStyle).toBe(`rgba(0, 0, 0, ${backingOpacity})`)
      expect(backingRect.state.globalAlpha).toBe(1)
      expect(backingRect.x).toBeGreaterThanOrEqual(right.x + border - EPSILON)
      expect(backingRect.y).toBeGreaterThanOrEqual(right.y + border - EPSILON)
      expect(backingRect.x + backingRect.width).toBeLessThanOrEqual(right.x + right.width - border + EPSILON)
      expect(backingRect.y + backingRect.height).toBeLessThanOrEqual(right.y + right.height - border + EPSILON)
      expect(backingRect.width).toBeGreaterThan(0)
      expect(backingRect.height).toBeGreaterThan(0)
    }
  } else {
    expect(recorder.strokes).toEqual([])
    expect(recorder.texts).toHaveLength(1)
  }
  expect(recorder.fills).toHaveLength(backingOpacity > 0 && expected ? 2 : 1)
  expect(left.x + totalWidth / 2).toBeCloseTo(width / 2)
  expect(totalWidth).toBeLessThanOrEqual(width * 0.86 + EPSILON)
  const prefix = recorder.texts[0]!
  expect(prefix.text).toBe('I AM')
  expect(prefix.state.fillStyle).toBe('#000000')
  expect(Number(prefix.state.font.split(' ')[0])).toBeGreaterThan(400)
  expect(prefix.left).toBeGreaterThanOrEqual(left.x)
  expect(prefix.right).toBeLessThanOrEqual(left.x + left.width + EPSILON)
  for (const text of recorder.texts) {
    expect(text.state.font).toContain('"Local Test Sans", sans-serif')
    expect((text.top + text.bottom) / 2).toBeCloseTo(left.y + left.height / 2)
  }
  expect(recorder.methods.fillText.mock.calls.every((call) => call.length === 3)).toBe(true)
}

afterEach(() => { vi.unstubAllGlobals() })

describe('I AM local shared renderer', () => {
  it('exposes one real renderer and geometry entry for preview and export', () => {
    expect(iAmSloganStyle.render).toBe(renderIAmSlogan)
    expect(iAmSloganStyle.computeLayout).toBe(computeIAmSloganLayout)
    expect(iAmSloganStyle).not.toHaveProperty('renderPreview')
    expect(iAmSloganStyle).not.toHaveProperty('renderExport')
  })

  describe.each([true, false])('native letterSpacing = %s', (nativeTracking) => {
    it.each(photos.flatMap((photo) => statements.map((statement) => ({ ...photo, statement }))))('draws the complete $name photo and $statement.name band', async ({ width, height, statement }) => {
      const { request, recorder, bitmap } = createRequest(width, height, nativeTracking, contentFor(statement.input))
      await renderIAmSlogan(request)
      expect(recorder.methods.clearRect).toHaveBeenCalledExactlyOnceWith(0, 0, width, height)
      expect(recorder.methods.drawImage).toHaveBeenCalledExactlyOnceWith(bitmap, 0, 0, width, height)
      expect(recorder.events.slice(0, 3)).toEqual(['save', 'clear', 'photo'])
      expectPaintedBand(recorder, width, height, statement.expected)
      expectRestored(recorder)
      expect(bitmap.close).not.toHaveBeenCalled()
    })

    it.each(positions)('applies $position, 50/150% and backing only inside the right frame', async ({ position, fraction }) => {
      for (const watermarkScale of [50, 150]) {
        const results = []
        for (const backing of [false, true]) {
          const { request, recorder } = createRequest(1200, 800, nativeTracking, contentFor('GO', { position, watermarkScale, backing }))
          await renderIAmSlogan(request)
          expectPaintedBand(recorder, 1200, 800, 'GO', fraction, backing ? 0.5 : 0)
          expect(recorder.fills[0]!.height).toBeCloseTo(800 * 0.105 * watermarkScale / 100)
          results.push(recorder)
        }
        expect(results[0]!.texts).toEqual(results[1]!.texts)
        expect(results[0]!.strokes).toEqual(results[1]!.strokes)
        expect(results[0]!.fills[0]).toEqual(results[1]!.fills[0])
      }
    })

    it.each([0, 50, 100])('paints black backing at exactly the requested percentage %s, never when switched off or with an empty statement', async (backingOpacity) => {
      const results = []
      for (const backing of [false, true]) {
        for (const statement of ['GO', '']) {
          const { request, recorder, bitmap } = createRequest(1200, 800, nativeTracking, contentFor(statement, { backing, backingOpacity }))
          await renderIAmSlogan(request)
          expectPaintedBand(recorder, 1200, 800, statement, 0.5, backing ? backingOpacity / 100 : 0)
          expect(recorder.methods.drawImage).toHaveBeenCalledExactlyOnceWith(bitmap, 0, 0, 1200, 800)
          expect(recorder.images[0]!.state.globalAlpha).toBe(1)
          expectRestored(recorder)
          expect(bitmap.close).not.toHaveBeenCalled()
          if (statement) results.push(recorder)
        }
      }
      expect(results[0]!.texts).toEqual(results[1]!.texts)
      expect(results[0]!.strokes).toEqual(results[1]!.strokes)
      expect(results[0]!.fills[0]).toEqual(results[1]!.fills[0])
    })

    it('keeps the prefix immutable and never reads EXIF, palette, unrelated fields or remote services', async () => {
      const { request, recorder, bitmap } = createRequest(1200, 800, nativeTracking)
      const content: Record<string, string | number | boolean> = { ...contentFor('go'), prefix: 'FORGED', title: 'FORGED' }
      for (const key of ['photographedAt', 'equipment', 'focalLength', 'aperture', 'shutterSpeed', 'iso', 'gps', 'latitude', 'longitude', 'paletteCount']) {
        Object.defineProperty(content, key, { get: () => { throw new Error(`Unexpected metadata read: ${key}`) } })
      }
      const guarded = { ...request, content: Object.freeze(content) }
      Object.defineProperty(guarded, 'palette', { get: () => { throw new Error('Unexpected palette read') } })
      const forbidden = vi.fn(() => { throw new Error('Unexpected external operation') })
      const create = vi.spyOn(document, 'createElement')
      for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'Worker', 'FontFace', 'createImageBitmap', 'OffscreenCanvas', 'Image']) vi.stubGlobal(name, forbidden)
      vi.stubGlobal('document', undefined)
      vi.stubGlobal('window', undefined)
      await renderIAmSlogan(guarded)
      expect(recorder.texts.map(({ text }) => text).join('')).toBe('I AMGO')
      expect(recorder.methods.getImageData).not.toHaveBeenCalled()
      expect(recorder.methods.putImageData).not.toHaveBeenCalled()
      expect(recorder.methods.createLinearGradient).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
      expect(forbidden).not.toHaveBeenCalled()
      expect(bitmap).toMatchObject({ width: 1200, height: 800 })
      expect(bitmap.close).not.toHaveBeenCalled()
      expect(guarded.content.prefix).toBe('FORGED')
      expectRestored(recorder)
    })
  })

  it.each([[0, 'SLOGAN'], [0.5, 'DEFAULT'], [0.99, 'WHATEVER IT TAKES']] as const)('normalizes initialized candidate %s on repeated renders without drawing more random values', async (value, expected) => {
    const random = vi.fn(() => value)
    const content = createIAmInitialContent(random)
    const snapshot = { ...content }
    const globalRandom = vi.spyOn(Math, 'random')
    for (const [width, height] of [[1200, 800], [6001, 4001]]) {
      const { request, recorder } = createRequest(width, height, true, content)
      await renderIAmSlogan(request)
      expectPaintedBand(recorder, width!, height!, expected)
      expectRestored(recorder)
    }
    expect(content).toEqual(snapshot)
    expect(random).toHaveBeenCalledOnce()
    expect(globalRandom).not.toHaveBeenCalled()
  })

  it('uses native tracking once per line and keeps the prefix untracked', async () => {
    const { request, recorder } = createRequest()
    await renderIAmSlogan(request)
    expect(recorder.texts.map(({ text }) => text)).toEqual(['I AM', 'STILL BLOOMING'])
    expect(recorder.texts[0]!.state.letterSpacing).toBe('0px')
    const line = recorder.texts[1]!
    expect(Number.parseFloat(line.state.letterSpacing)).toBeGreaterThan(0)
    const larger = createRequest(1200, 800, true, contentFor('still blooming', { watermarkScale: 150 }))
    await renderIAmSlogan(larger.request)
    const scaled = larger.recorder.texts[1]!
    expect(Number.parseFloat(scaled.state.letterSpacing) / Number.parseFloat(line.state.letterSpacing)).toBeCloseTo(fontSize(scaled.state.font) / fontSize(line.state.font))
  })

  it('fallback tracks complete graphemes and matches native band geometry for additive metrics', async () => {
    const expected = ['山', ' ', 'E\u0301', ' ', '👩‍💻', ' ', '🇨🇳', ' ', '𠮷']
    const native = createRequest(1200, 800, true, contentFor('山 e\u0301 👩‍💻 🇨🇳 𠮷'))
    const fallback = createRequest(1200, 800, false, native.request.content)
    await renderIAmSlogan(native.request)
    await renderIAmSlogan(fallback.request)
    expect('letterSpacing' in fallback.recorder.context).toBe(false)
    const line = fallback.recorder.texts.slice(1)
    expect(line.map(({ text }) => text)).toEqual(expected)
    const nativeLine = native.recorder.texts[1]!
    const tracking = Number.parseFloat(nativeLine.state.letterSpacing)
    expect(tracking).toBeGreaterThan(0)
    expect(fontSize(line[0]!.state.font)).toBeCloseTo(fontSize(nativeLine.state.font))
    for (let index = 1; index < line.length; index++) {
      expect(line[index]!.x - line[index - 1]!.x - line[index - 1]!.advance).toBeCloseTo(tracking)
    }
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      expect(fallback.recorder.fills[0]![key]).toBeCloseTo(native.recorder.fills[0]![key])
      expect(fallback.recorder.strokes[0]![key]).toBeCloseTo(native.recorder.strokes[0]![key])
    }
    expectPaintedBand(fallback.recorder, 1200, 800, expected.join(''))
  })

  it('retains whole-line shaping for joining scripts without native tracking', async () => {
    const { request, recorder } = createRequest(1200, 800, false, contentFor('سلام दुनिया'))
    await renderIAmSlogan(request)
    expect(recorder.texts.map(({ text }) => text)).toEqual(['I AM', 'سلام दुनिया'])
    expectPaintedBand(recorder, 1200, 800, 'سلام दुनिया')
    expectRestored(recorder)
  })

  it('keeps the registry and both styles loadable without Intl.Segmenter', async () => {
    const original = Intl.Segmenter
    Object.defineProperty(Intl, 'Segmenter', { configurable: true, value: undefined })
    try {
      vi.resetModules()
      const { styleRegistry } = await import('../../src/styles/registry')
      expect(styleRegistry.styles.map(({ id }) => id)).toEqual(['poetry-of-nature', 'i-am-slogan'])
      const { request, recorder } = createRequest(1200, 800, false, contentFor('世界 🌱'))
      await styleRegistry.getById('i-am-slogan')!.render(request)
      expect(recorder.texts.map(({ text }) => text)).toEqual(['I AM', '世界 🌱'])
    } finally {
      Object.defineProperty(Intl, 'Segmenter', { configurable: true, value: original })
      vi.resetModules()
    }
  })

  it('clears inherited paint state and restores every caller-owned setting', async () => {
    const { request, recorder } = createRequest()
    await renderIAmSlogan(request)
    for (const paint of [...recorder.images, ...recorder.fills, ...recorder.strokes, ...recorder.texts]) {
      expect(paint.state).toMatchObject({ globalAlpha: 1, globalCompositeOperation: 'source-over', filter: 'none', shadowColor: 'transparent',
        shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0, textAlign: 'left', textBaseline: 'alphabetic', direction: 'ltr', wordSpacing: '0px',
        imageSmoothingEnabled: true, imageSmoothingQuality: 'high', transform: [1, 0, 0, 1, 0, 0], dash: [] })
    }
    expectRestored(recorder)
  })

  it.each(['success', 'abort-before', 'abort-during', 'font-failure'] as const)('does no measuring or drawing before fonts: %s', async (mode) => {
    const { request, recorder, bitmap } = createRequest()
    let resolve!: () => void
    let reject!: (reason: unknown) => void
    const ready = new Promise<void>((yes, no) => { resolve = yes; reject = no })
    const controller = new AbortController()
    const failure = new Error('Local fonts unavailable')
    if (mode === 'abort-before') controller.abort()
    const rendering = renderIAmSlogan({ ...request, fonts: { ...request.fonts, ready }, signal: controller.signal })
    const outcome = mode === 'success' ? expect(rendering).resolves.toBeUndefined()
      : mode === 'font-failure' ? expect(rendering).rejects.toBe(failure) : expect(rendering).rejects.toMatchObject({ name: 'AbortError' })
    await Promise.resolve()
    expect(recorder.events).toEqual([])
    expect(recorder.methods.measureText).not.toHaveBeenCalled()
    if (mode === 'abort-during') controller.abort()
    if (mode === 'font-failure') reject(failure)
    else resolve()
    await outcome
    if (mode === 'success') expectRestored(recorder)
    else {
      expect(recorder.events).toEqual([])
      expect(recorder.state()).toEqual(recorder.initial)
      expect(recorder.methods.measureText).not.toHaveBeenCalled()
    }
    expect(bitmap.close).not.toHaveBeenCalled()
  })

  it('rechecks cancellation after measuring and restores state before any pixel changes', async () => {
    const { request, recorder, bitmap } = createRequest()
    const controller = new AbortController()
    const original = recorder.methods.measureText.getMockImplementation()!
    recorder.methods.measureText.mockImplementation((text) => { controller.abort(); return original(text) })
    await expect(renderIAmSlogan({ ...request, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(recorder.methods.clearRect).not.toHaveBeenCalled()
    expect(recorder.methods.drawImage).not.toHaveBeenCalled()
    expect(recorder.methods.fillText).not.toHaveBeenCalled()
    expectRestored(recorder)
    expect(bitmap.close).not.toHaveBeenCalled()
  })

  it.each(['measureText', 'clearRect', 'drawImage', 'fillRect', 'strokeRect', 'fillText'] as const)('restores state and leaves the source owned by the caller when %s fails', async (stage) => {
    const { request, recorder, bitmap } = createRequest()
    const failure = new Error(`${stage} failed`)
    recorder.methods[stage].mockImplementationOnce(() => { throw failure })
    await expect(renderIAmSlogan(request)).rejects.toBe(failure)
    expectRestored(recorder)
    expect(bitmap.close).not.toHaveBeenCalled()
    expect(bitmap.width).toBe(1200)
    expect(bitmap.height).toBe(800)
  })
})
