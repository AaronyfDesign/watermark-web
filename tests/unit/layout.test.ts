import { describe, expect, it } from 'vitest'
import { computePoetryOfNatureLayout } from '../../src/styles/poetry-of-nature/layout'

describe('shared target-pixel layout', () => {
  const photos = [
    { name: 'landscape', width: 6000, height: 4000 },
    { name: 'portrait', width: 4000, height: 6000 },
    { name: 'square', width: 4000, height: 4000 },
    { name: 'odd dimensions', width: 4033, height: 3025 },
  ]

  describe.each(photos)('$name', ({ width, height }) => {
    it.each([1, 0.75, 0.5, 0.25])('preserves the full photo at scale %s', (scale) => {
      const w = Math.round(width * scale)
      const h = Math.round(height * scale)
      const layout = computePoetryOfNatureLayout(w, h)
      expect(layout.photo).toEqual({ x: Math.round(w * 0.03), y: Math.round(w * 0.185), width: w, height: h })
      expect(layout.canvas).toEqual({ width: w + 2 * Math.round(w * 0.03), height: Math.round(w * 0.185) + h + Math.round(w * 0.197) })
      expect(layout.palette.x).toBe(layout.photo.x)
      expect(layout.palette.y).toBeCloseTo(layout.photo.y + h + w * 0.051)
      expect(layout.palette.width).toBeCloseTo(w * 0.437)
      expect(layout.palette.height).toBeCloseTo(w * 0.034)
      expect(layout.text.title?.fontSize).toBeCloseTo(w * 0.044)
      expect(layout.text.equipment?.align).toBe('right')
      expect(layout.text.equipment?.x).toBeGreaterThan(layout.palette.x + layout.palette.width)
      expect(layout.background).toBe('#FCFCFA')
      expect(Object.keys(layout.text)).toEqual(['title', 'photographedAt', 'equipment', 'parameters'])
      expect(layout.text.title).toMatchObject({
        x: layout.photo.x, y: 0.067 * w, width: w,
        fontWeight: 300, color: '#171715', letterSpacing: 0,
      })
      expect(layout.text.photographedAt).toMatchObject({
        x: layout.photo.x, y: 0.12 * w, width: w,
        fontSize: 0.0175 * w, fontWeight: 400, color: '#8A8A84',
      })
      expect(layout.text.photographedAt?.letterSpacing).toBeCloseTo(0.18 * 0.0175 * w)
      expect(layout.text.photographedAt!.letterSpacing / layout.text.photographedAt!.fontSize).toBeCloseTo(0.18)
      expect(layout.text.equipment?.y).toBeCloseTo(layout.photo.y + h + 0.056 * w)
      expect(layout.text.equipment).toMatchObject({ fontSize: 0.034 * w, fontWeight: 300, color: '#171715' })
      expect(layout.text.parameters?.y).toBeCloseTo(layout.photo.y + h + 0.112 * w)
      expect(layout.text.parameters).toMatchObject({ fontSize: 0.015 * w, fontWeight: 400, color: '#8A8A84' })
      for (const key of ['equipment', 'parameters']) {
        const region = layout.text[key]!
        expect(region.align).toBe('right')
        expect(region.width).toBeCloseTo(w * 0.5)
        expect(region.x + region.width).toBeCloseTo(layout.photo.x + w)
        expect(region.x - layout.palette.x - layout.palette.width).toBeCloseTo(0.063 * w)
        expect(region.y).toBeGreaterThan(layout.photo.y + h)
        expect(region.y + region.height).toBeLessThanOrEqual(layout.canvas.height)
      }
      for (const region of Object.values(layout.text)) {
        expect(region.overflow).toBe('shrink-to-fit')
        expect(region.height).toBeCloseTo(0.06 * w)
        expect(region.x).toBeGreaterThanOrEqual(layout.photo.x)
        expect(region.x + region.width).toBeLessThanOrEqual(layout.photo.x + w)
      }
      for (const key of ['title', 'photographedAt']) {
        const region = layout.text[key]!
        expect(region.y + region.height).toBeLessThanOrEqual(layout.photo.y)
      }
      expect(layout.photo.width * h).toBe(layout.photo.height * w)
      expect(layout.photo.y + h).toBeLessThan(layout.palette.y)
      expect(layout.palette.y + layout.palette.height).toBeLessThan(layout.canvas.height)
    })
  })

  it('shares proportions while rounding each target canvas independently', () => {
    const original = computePoetryOfNatureLayout(6000, 4000)
    const preview = computePoetryOfNatureLayout(1500, 1000)
    expect(original.canvas.width).toBe(preview.canvas.width * 4)
    // 1110 + 4000 + 1182, versus round(277.5) + 1000 + round(295.5).
    // Integer padding is rounded at the target size, not scaled from a preview.
    expect(original.canvas.height).toBe(6292)
    expect(preview.canvas.height).toBe(1574)
    expect(preview.canvas.height - original.canvas.height / 4).toBe(1)
    expect(original.text.title?.fontSize).toBe((preview.text.title?.fontSize ?? 0) * 4)
    expect(original.palette.width).toBe(preview.palette.width * 4)
  })

  it.each([0, -1, NaN, Infinity, -Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])('rejects invalid dimensions %s', (value) => {
    expect(() => computePoetryOfNatureLayout(value, 100)).toThrow(RangeError)
    expect(() => computePoetryOfNatureLayout(100, value)).toThrow(RangeError)
  })

  it('rejects a final layout outside safe integer precision', () => {
    expect(() => computePoetryOfNatureLayout(Number.MAX_SAFE_INTEGER, 100)).toThrow(RangeError)
    expect(() => computePoetryOfNatureLayout(100, Number.MAX_SAFE_INTEGER)).toThrow(RangeError)
  })

  it('scales every text metric and palette dimension together, not just the canvas', () => {
    const original = computePoetryOfNatureLayout(4000, 3000)
    const preview = computePoetryOfNatureLayout(1000, 750)
    for (const [key, region] of Object.entries(original.text)) {
      const scaled = preview.text[key]!
      for (const metric of ['x', 'y', 'width', 'height', 'fontSize', 'letterSpacing'] as const) {
        expect(region[metric]).toBeCloseTo(scaled[metric] * 4)
      }
      expect(region.align).toBe(scaled.align)
      expect(region.color).toBe(scaled.color)
      expect(region.fontWeight).toBe(scaled.fontWeight)
      expect(region.overflow).toBe(scaled.overflow)
    }
    for (const metric of ['x', 'y', 'width', 'height'] as const) {
      expect(original.palette[metric]).toBeCloseTo(preview.palette[metric] * 4)
      expect(original.photo[metric]).toBeCloseTo(preview.photo[metric] * 4)
    }
  })

  it.each([100, 1000, 10000])('moves only footer coordinates when photo height changes to %s', (height) => {
    const square = computePoetryOfNatureLayout(1000, 1000)
    const layout = computePoetryOfNatureLayout(1000, height)
    const delta = height - 1000
    expect(layout.text.title).toEqual(square.text.title)
    expect(layout.text.photographedAt).toEqual(square.text.photographedAt)
    expect(layout.photo).toEqual({ ...square.photo, height })
    expect(layout.canvas).toEqual({ ...square.canvas, height: square.canvas.height + delta })
    expect(layout.palette).toEqual({ ...square.palette, y: square.palette.y + delta })
    for (const key of ['equipment', 'parameters']) {
      const region = square.text[key]!
      expect(layout.text[key]).toEqual({ ...region, y: region.y + delta })
    }
  })
})
