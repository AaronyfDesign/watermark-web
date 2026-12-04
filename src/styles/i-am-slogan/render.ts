import type { RenderContext, WatermarkRenderer } from '../types'
import { computeSloganBand, SLOGAN_YELLOW } from './layout'
import type { SloganLine, SloganMeasurer } from './layout'

type DrawingContext = RenderContext['context']
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined
const graphemes = (text: string) => segmenter ? Array.from(segmenter.segment(text), ({ segment }) => segment) : Array.from(text)
// Joining/bidirectional scripts must retain whole-line shaping on older contexts.
const wholeLineFallback = (text: string) => !segmenter || /[\u0590-\u1CFF\uA800-\uABFF]/u.test(text)

function setFont(context: DrawingContext, family: string, size: number, weight: number, spacing: number) {
  context.font = `${weight} ${size}px ${family}`
  if ('letterSpacing' in context) context.letterSpacing = `${spacing}px`
}

export const renderIAmSlogan: WatermarkRenderer = async ({ context, bitmap, content, layout, fonts, signal }) => {
  await fonts.ready
  signal?.throwIfAborted()
  context.save()
  try {
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.globalAlpha = 1
    context.globalCompositeOperation = 'source-over'
    context.shadowColor = 'transparent'
    context.shadowBlur = 0
    context.shadowOffsetX = 0
    context.shadowOffsetY = 0
    context.filter = 'none'
    context.textAlign = 'left'
    context.textBaseline = 'alphabetic'
    context.direction = 'ltr'
    if ('wordSpacing' in context) context.wordSpacing = '0px'
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.setLineDash([])
    const nativeTracking = typeof context.letterSpacing === 'string'
    const measure: SloganMeasurer = (text, size, weight, spacing) => {
      setFont(context, fonts.family, size, weight, spacing)
      const metrics = context.measureText(text)
      const left = Math.min(0, -(metrics.actualBoundingBoxLeft ?? 0))
      const advance = nativeTracking || spacing === 0 || wholeLineFallback(text) ? metrics.width
        : graphemes(text).reduce((total, part) => total + context.measureText(part).width, 0) + Math.max(0, graphemes(text).length - 1) * spacing
      return {
        width: Math.max(advance, metrics.actualBoundingBoxRight ?? 0) - left, left,
        ascent: metrics.actualBoundingBoxAscent ?? size * 0.75,
        descent: metrics.actualBoundingBoxDescent ?? size * 0.2,
      }
    }
    const band = computeSloganBand(layout.photo.width, layout.photo.height, content, measure)
    signal?.throwIfAborted()
    // Copy the complete photo, including transparency, before overlaying the band.
    context.clearRect(0, 0, layout.canvas.width, layout.canvas.height)
    context.drawImage(bitmap, 0, 0, layout.photo.width, layout.photo.height)
    const { left, right, border } = band
    context.fillStyle = SLOGAN_YELLOW
    context.fillRect(left.x, left.y, left.width, left.height)
    if (right) {
      context.strokeStyle = SLOGAN_YELLOW
      context.lineWidth = border
      context.strokeRect(right.x + border / 2, right.y + border / 2, Math.max(0, right.width - border), Math.max(0, right.height - border))
      if (band.backingOpacity > 0) {
        context.fillStyle = `rgba(0, 0, 0, ${band.backingOpacity})`
        context.fillRect(right.x + border, right.y + border, Math.max(0, right.width - 2 * border), Math.max(0, right.height - 2 * border))
      }
    }
    const draw = (line: SloganLine, color: string) => {
      setFont(context, fonts.family, line.fontSize, line.weight, line.spacing)
      context.fillStyle = color
      if (nativeTracking || line.spacing === 0 || wholeLineFallback(line.value)) context.fillText(line.value, line.x, line.baseline)
      else {
        let x = line.x
        for (const part of graphemes(line.value)) {
          context.fillText(part, x, line.baseline)
          x += context.measureText(part).width + line.spacing
        }
      }
    }
    draw(band.prefix, '#000000')
    if (band.statement) draw(band.statement, '#FFFFFF')
  } finally {
    context.restore()
  }
}
