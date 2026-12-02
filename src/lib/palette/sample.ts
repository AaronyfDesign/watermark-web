import type { Dimensions } from '../image/decode'
import type { PalettePixels } from './extractor'

export const PALETTE_MAX_EDGE = 320
export const PALETTE_MAX_PIXELS = 30_000
export function paletteSampleDimensions(width: number, height: number): Dimensions {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) throw new RangeError('主色照片尺寸无效。')
  const scale = Math.min(1, PALETTE_MAX_EDGE / Math.max(width, height), Math.sqrt(PALETTE_MAX_PIXELS / (width * height)))
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) }
}

type SampleCanvas = OffscreenCanvas | HTMLCanvasElement

/** Only capability acquisition may fall back; drawing and reading must not retry. */
function createSampleSurface(createCanvas: () => SampleCanvas, dimensions: Dimensions) {
  let canvas: SampleCanvas | undefined
  try {
    canvas = createCanvas()
    canvas.width = dimensions.width
    canvas.height = dimensions.height
    const context = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
    if (context) return { canvas, context }
  } catch {
    // Some browsers expose OffscreenCanvas without usable construction or 2D support.
  }
  if (canvas) {
    canvas.width = 0
    canvas.height = 0
  }
  return undefined
}

/** Never accept a framed preview: callers pass only the decoded photo bitmap. */
export function readPhotoSample(bitmap: ImageBitmap | HTMLCanvasElement, dimensions: Dimensions): PalettePixels {
  const surface = (typeof OffscreenCanvas === 'function'
    ? createSampleSurface(() => new OffscreenCanvas(dimensions.width, dimensions.height), dimensions)
    : undefined) ?? (typeof document !== 'undefined'
    ? createSampleSurface(() => document.createElement('canvas'), dimensions)
    : undefined)
  if (!surface) {
    throw new Error(typeof document === 'undefined'
      ? '当前浏览器无法读取照片颜色：OffscreenCanvas 2D 不可用，且当前环境没有 document，无法回退 HTML Canvas。'
      : '当前浏览器无法读取照片颜色。')
  }
  const { canvas, context } = surface
  try {
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    // Transparent canvas; deliberately no background fill or watermark renderer.
    context.drawImage(bitmap, 0, 0, dimensions.width, dimensions.height)
    return context.getImageData(0, 0, dimensions.width, dimensions.height)
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}
