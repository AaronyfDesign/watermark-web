import type { FontResources, RenderContext, StyleContent, TextRegion, WatermarkRenderer } from '../types'

type DrawingContext = RenderContext['context']

const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : undefined

function contentText(content: StyleContent, key: string): string {
  const value = content[key]
  return typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ') : ''
}

function measureLine(context: DrawingContext, parts: readonly string[], spacing: number, fontSize: number) {
  let advance = 0
  let left = 0
  let right = 0
  let ascent = 0
  let descent = 0
  const widths = parts.map((part, index) => {
    const metrics = context.measureText(part)
    left = Math.min(left, advance - (metrics.actualBoundingBoxLeft ?? 0))
    right = Math.max(right, advance + (metrics.actualBoundingBoxRight ?? metrics.width))
    ascent = Math.max(ascent, metrics.actualBoundingBoxAscent ?? fontSize * 0.8)
    descent = Math.max(descent, metrics.actualBoundingBoxDescent ?? fontSize * 0.2)
    advance += metrics.width + (index < parts.length - 1 ? spacing : 0)
    return metrics.width
  })

  return {
    widths,
    left,
    ascent,
    width: Math.max(advance, right) - left,
    height: Math.max(fontSize, ascent + descent),
  }
}

function drawText(
  context: DrawingContext,
  text: string,
  region: TextRegion | undefined,
  fonts: FontResources,
) {
  if (!text || !region || region.width <= 0 || region.height <= 0 || region.fontSize <= 0) return

  // Keep normal shaping/kerning when no tracking is needed. Otherwise track whole
  // graphemes, not UTF-16 code units, so combining marks and joined emoji stay intact.
  const parts = region.letterSpacing === 0 ? [text] : segmenter
    ? Array.from(segmenter.segment(text), ({ segment }) => segment)
    : Array.from(text)
  const weight = region.fontWeight === 300 ? fonts.lightWeight : fonts.regularWeight
  let size = region.fontSize
  let spacing = region.letterSpacing
  context.font = `${weight} ${size}px ${fonts.family}`
  let line = measureLine(context, parts, spacing, size)

  // Remeasure after changing the font: fallback fonts and hinting need not scale
  // perfectly. Both tracking and font size always use the same reduction factor.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const scale = Math.min(1, region.width / line.width, region.height / line.height)
    if (scale >= 1) break
    size *= scale
    spacing *= scale
    context.font = `${weight} ${size}px ${fonts.family}`
    line = measureLine(context, parts, spacing, size)
  }

  const remaining = region.width - line.width
  let x = region.x - line.left + (region.align === 'right' ? remaining : region.align === 'center' ? remaining / 2 : 0)
  const y = region.y + line.ascent
  context.fillStyle = region.color
  parts.forEach((part, index) => {
    // Do not use fillText's maxWidth: it can horizontally distort the glyphs.
    context.fillText(part, x, y)
    x += (line.widths[index] ?? 0) + spacing
  })
}

/** The caller owns the canvas and decoded bitmap in both preview and export. */
export const renderPoetryOfNature: WatermarkRenderer = async ({
  context, bitmap, content, palette, layout, fonts, signal,
}) => {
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
    // Tracking is measured/drawn manually for older and offscreen 2D contexts.
    if ('letterSpacing' in context) context.letterSpacing = '0px'
    if ('wordSpacing' in context) context.wordSpacing = '0px'
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'

    context.fillStyle = layout.background
    context.fillRect(0, 0, layout.canvas.width, layout.canvas.height)
    const photo = layout.photo
    context.drawImage(bitmap, photo.x, photo.y, photo.width, photo.height)

    drawText(context, contentText(content, 'title').toUpperCase(), layout.text.title, fonts)
    const photographedAt = contentText(content, 'photographedAt') || 'YYYY.MM.DD HH:mm:ss'
    drawText(context, `PHOTOGRAPHED IN : ${photographedAt}`, layout.text.photographedAt, fonts)
    drawText(context, contentText(content, 'equipment'), layout.text.equipment, fonts)
    const parameters = ['focalLength', 'aperture', 'shutterSpeed', 'iso']
      .map((key) => contentText(content, key))
      .filter(Boolean)
      .join('\u2002\u2002\u2002')
    drawText(context, parameters, layout.text.parameters, fonts)

    const strip = layout.palette
    if (palette.length > 0 && strip.width > 0 && strip.height > 0) {
      // The two original references measure ~0.43624u (5 colors) and ~0.33227u
      // (4 colors) in total width. Keep the 0.437u envelope for 5; use the actual
      // palette length, not a pending content.paletteCount or color proportions.
      const width = palette.length === 4 ? strip.width * (0.333 / 0.437) : strip.width
      // One fill with hard stops avoids background seams from antialiasing
      // adjacent fractional rectangles, without rounding unequal swatch widths.
      const colors = context.createLinearGradient(strip.x, strip.y, strip.x + width, strip.y)
      palette.forEach((color, index) => {
        colors.addColorStop(index / palette.length, color)
        colors.addColorStop((index + 1) / palette.length, color)
      })
      context.fillStyle = colors
      context.fillRect(strip.x, strip.y, width, strip.height)
    }
  } finally {
    context.restore()
  }
}
