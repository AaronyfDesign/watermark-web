import type { Rectangle, StyleContent, WatermarkLayout } from '../types'
import { iAmSloganDefaultContent, normalizeStatement } from './content'

export const SLOGAN_YELLOW = '#FFE000'
export const SLOGAN_POSITIONS = { upper: 0.33, center: 0.5, lower: 0.62 } as const
export interface SloganMetrics {
  readonly width: number
  readonly left: number
  readonly ascent: number
  readonly descent: number
}
export type SloganMeasurer = (text: string, size: number, weight: 400 | 800, spacing: number) => SloganMetrics
export interface SloganLine {
  readonly value: string
  readonly fontSize: number
  readonly weight: 400 | 800
  readonly spacing: number
  readonly x: number
  readonly baseline: number
}
export interface SloganBand {
  readonly left: Rectangle
  readonly right: Rectangle | null
  readonly prefix: SloganLine
  readonly statement: SloganLine | null
  readonly width: number
  readonly height: number
  readonly padding: number
  readonly border: number
  readonly backing: boolean
  readonly backingOpacity: number
}

export function computeIAmSloganLayout(width: number, height: number): WatermarkLayout {
  if (![width, height].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new RangeError('Photo dimensions must be positive safe integers')
  }
  return {
    canvas: { width, height }, background: 'transparent',
    photo: { x: 0, y: 0, width, height }, text: {},
    palette: { x: 0, y: 0, width: 0, height: 0 },
  }
}

/** Pure, measured geometry. Both drawing paths call this through the same renderer. */
export function computeSloganBand(width: number, height: number, content: StyleContent, measure: SloganMeasurer): SloganBand {
  computeIAmSloganLayout(width, height)
  const statement = normalizeStatement(typeof content.statement === 'string' ? content.statement : iAmSloganDefaultContent.statement)
  const scale = typeof content.watermarkScale === 'number' && Number.isFinite(content.watermarkScale)
    ? Math.min(150, Math.max(50, content.watermarkScale)) / 100 : 1
  const position = content.position === 'upper' || content.position === 'lower' ? content.position : 'center'
  let bandHeight = Math.min(width * 0.12, height * (width > height ? 0.105 : 0.125)) * scale
  const maximumWidth = width * 0.86
  const sizes = () => {
    const padding = bandHeight * 0.30
    const leftFont = bandHeight * 0.66 * 1.04
    const rightFont = bandHeight * 0.66
    const spacing = rightFont * 0.045
    const left = measure('I AM', leftFont, 800, 0)
    const right = statement ? measure(statement, rightFont, 400, spacing) : null
    const leftWidth = left.width + 2 * padding
    const rightWidth = right ? right.width + 2 * padding : 0
    return { padding, leftFont, rightFont, spacing, left, right, leftWidth, rightWidth, total: leftWidth + rightWidth }
  }
  let measured = sizes()
  // Remeasure after shrinking; font metrics may be quantized at small sizes.
  for (let attempt = 0; measured.total > maximumWidth && attempt < 16; attempt++) {
    bandHeight *= maximumWidth / measured.total * 0.9999
    measured = sizes()
  }
  const x = (width - measured.total) / 2
  const y = height * SLOGAN_POSITIONS[position] - bandHeight / 2
  const left = { x, y, width: measured.leftWidth, height: bandHeight }
  const right = measured.right ? { x: x + left.width, y, width: measured.rightWidth, height: bandHeight } : null
  const line = (value: string, box: Rectangle, metrics: SloganMetrics, fontSize: number, weight: 400 | 800, spacing: number): SloganLine => ({
    value, fontSize, weight, spacing,
    x: box.x + measured.padding - metrics.left,
    baseline: y + (bandHeight - metrics.ascent - metrics.descent) / 2 + metrics.ascent,
  })
  return {
    left, right, width: measured.total, height: bandHeight, padding: measured.padding,
    border: Math.max(2, bandHeight * 0.035), backing: content.backing === true,
    backingOpacity: content.backing === true
      ? (typeof content.backingOpacity === 'number' && Number.isFinite(content.backingOpacity)
        ? Math.min(100, Math.max(0, content.backingOpacity)) : iAmSloganDefaultContent.backingOpacity) / 100 : 0,
    prefix: line('I AM', left, measured.left, measured.leftFont, 800, 0),
    statement: right && measured.right ? line(statement, right, measured.right, measured.rightFont, 400, measured.spacing) : null,
  }
}
