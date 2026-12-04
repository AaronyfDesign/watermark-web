import { decodeOriginal } from './decode'
import type { Dimensions, OriginalBitmap } from './decode'
import { roundPixels } from './dimensions'
import { previewFonts, waitForFonts } from './preview'
import type { RenderContext, StyleContent, WatermarkLayout, WatermarkStyleDefinition } from '../../styles/types'

export const EXPORT_SCALES = [100, 75, 50, 25] as const
export type ExportScale = typeof EXPORT_SCALES[number]
export type ExportFormat = 'image/jpeg' | 'image/png'
export interface ExportOptions {
  readonly scale: ExportScale
  readonly format: ExportFormat
  readonly quality: number
}
export const DEFAULT_EXPORT_OPTIONS: ExportOptions = { scale: 100, format: 'image/jpeg', quality: 92 }
// Explicit application safety bounds, NOT a promise of every browser's capacity.
export const MAX_EXPORT_EDGE = 32767
export const MAX_EXPORT_PIXELS = 64_000_000
export type ExportPhase = 'decoding' | 'drawing' | 'encoding' | 'downloading'
export interface ExportRequest {
  readonly file: File
  readonly original: Dimensions
  readonly style: WatermarkStyleDefinition
  readonly content: StyleContent
  readonly palette: readonly string[]
  readonly options: ExportOptions
}
export interface ExportResult {
  readonly blob: Blob
  readonly layout: WatermarkLayout
  readonly format: ExportFormat
  readonly path: 'offscreen' | 'html-canvas'
  readonly elapsedMs: number
}

export function exportDimensions(original: Dimensions, scale: ExportScale): Dimensions {
  if (!EXPORT_SCALES.includes(scale)) throw new Error('尺寸比例仅支持 100%、75%、50%、25%。')
  return {
    width: Math.max(1, roundPixels(original.width, scale, 100)),
    height: Math.max(1, roundPixels(original.height, scale, 100)),
  }
}

function capacityMessage({ width, height }: Dimensions): string {
  return `无法创建或编码 ${width} × ${height} 的导出画布：可能超出 Canvas 尺寸或内存限制。未降低尺寸。`
}

export function validateExportCanvas(size: Dimensions): void {
  if (![size.width, size.height].every((n) => Number.isSafeInteger(n) && n > 0)
    || size.width > MAX_EXPORT_EDGE || size.height > MAX_EXPORT_EDGE || size.width * size.height > MAX_EXPORT_PIXELS) {
    throw new Error(`${capacityMessage(size)} 本工具安全上限为单边 ${MAX_EXPORT_EDGE} 像素、总计 ${MAX_EXPORT_PIXELS.toLocaleString('en-US')} 像素。`)
  }
}

type ExportCanvas = HTMLCanvasElement | OffscreenCanvas
function createCanvas(size: Dimensions, raster: WatermarkStyleDefinition['exportRaster']): { canvas: ExportCanvas; context: RenderContext['context']; path: ExportResult['path'] } {
  let canvas: ExportCanvas | undefined
  try {
    // Opt in per style: I AM needs stable fractional glyph/alpha coverage across
    // identical exports. Other styles retain their existing raster/preview match.
    const settings: CanvasRenderingContext2DSettings | undefined = raster === 'readback'
      ? { willReadFrequently: true } : undefined
    // Probe capability on 1px, before allocating the requested large buffer.
    if (typeof OffscreenCanvas === 'function' && typeof OffscreenCanvas.prototype.convertToBlob === 'function') {
      try {
        canvas = new OffscreenCanvas(1, 1)
        const context = settings ? canvas.getContext('2d', settings) : canvas.getContext('2d')
        if (context) {
          canvas.width = size.width; canvas.height = size.height
          return { canvas, context, path: 'offscreen' }
        }
      } catch {
        // Missing offscreen implementation: use the exact same requested size below.
      }
      if (canvas) { canvas.width = 0; canvas.height = 0; canvas = undefined }
    }
    const fallback = document.createElement('canvas')
    canvas = fallback
    if (typeof fallback.toBlob !== 'function') throw new Error('当前浏览器没有可用的 Blob 图片编码接口。')
    fallback.width = size.width; fallback.height = size.height
    const context = settings ? fallback.getContext('2d', settings) : fallback.getContext('2d')
    if (!context) throw new Error(capacityMessage(size))
    return { canvas: fallback, context, path: 'html-canvas' }
  } catch (cause: unknown) {
    if (canvas) { canvas.width = 0; canvas.height = 0 }
    throw new Error(capacityMessage(size), { cause })
  }
}

async function encode(canvas: ExportCanvas, options: ExportOptions): Promise<Blob> {
  const quality = options.format === 'image/jpeg' ? options.quality / 100 : undefined
  if ('convertToBlob' in canvas) {
    return canvas.convertToBlob(options.format === 'image/jpeg' ? { type: options.format, quality: options.quality / 100 } : { type: options.format })
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('编码器未返回图片。')), options.format, quality)
  })
}

/** Reject the browser's silent PNG fallback, including a misleading MIME. */
export async function verifyExportFormat(blob: Blob, format: ExportFormat): Promise<void> {
  const bytes = new Uint8Array(await blob.slice(0, 8).arrayBuffer())
  const signature = format === 'image/jpeg'
    ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)
  if (blob.type !== format || !signature) throw new Error(`当前浏览器无法导出所选 ${format === 'image/jpeg' ? 'JPEG' : 'PNG'} 格式，已停止下载，未改用其他格式。`)
}

/** The request deliberately contains NO preview bitmap, Blob, URL or dimensions. */
export async function renderExport(request: ExportRequest, signal: AbortSignal, progress: (phase: ExportPhase) => void = () => {}): Promise<ExportResult> {
  const started = performance.now()
  const { file, original, style, content, palette, options } = request
  if (options.format !== 'image/jpeg' && options.format !== 'image/png') throw new Error('不支持的导出格式。')
  if (options.format === 'image/jpeg' && (!Number.isInteger(options.quality) || options.quality < 10 || options.quality > 100)) throw new Error('JPEG 质量必须为 10–100%。')
  const photo = exportDimensions(original, options.scale)
  const layout = style.computeLayout(photo.width, photo.height)
  validateExportCanvas(layout.canvas)
  let decoded: OriginalBitmap | undefined
  let canvas: ExportCanvas | undefined
  try {
    signal.throwIfAborted()
    const fonts = style.fonts?.() ?? previewFonts()
    await waitForFonts(fonts.ready, signal)
    signal.throwIfAborted()
    progress('decoding')
    decoded = await decodeOriginal(file, signal)
    signal.throwIfAborted()
    if (decoded.dimensions.width !== original.width || decoded.dimensions.height !== original.height) {
      throw new Error('原图方向或尺寸与导入时不一致，已停止导出。')
    }
    progress('drawing')
    const target = createCanvas(layout.canvas, style.exportRaster)
    canvas = target.canvas
    // Some engines return a context for an unusable oversized canvas. Force a
    // backing allocation and verify its far corner instead of exporting blank pixels.
    try {
      target.context.fillStyle = '#010203'
      target.context.fillRect(layout.canvas.width - 1, layout.canvas.height - 1, 1, 1)
      if (target.context.getImageData(layout.canvas.width - 1, layout.canvas.height - 1, 1, 1).data[3] !== 255) throw new Error('Canvas allocation failed')
    } catch (cause: unknown) { throw new Error(capacityMessage(layout.canvas), { cause }) }
    await style.render({ context: target.context, bitmap: decoded.bitmap, content, palette, layout, fonts, signal })
    signal.throwIfAborted()
    // Pixels have been copied; never retain the original decoder during encoding.
    decoded.release(); decoded = undefined
    progress('encoding')
    let blob: Blob
    try { blob = await encode(canvas, options) }
    catch (cause: unknown) {
      throw new Error(`所选 ${options.format === 'image/jpeg' ? 'JPEG' : 'PNG'} 编码失败。${capacityMessage(layout.canvas)}`, { cause })
    }
    signal.throwIfAborted()
    await verifyExportFormat(blob, options.format)
    signal.throwIfAborted()
    return { blob, layout, format: options.format, path: target.path, elapsedMs: performance.now() - started }
  } finally {
    decoded?.release()
    if (canvas) { canvas.width = 0; canvas.height = 0 }
  }
}

export function exportFilename(file: File, styleId: string, options: ExportOptions): string {
  const base = Array.from(file.name.replace(/\.[^.]+$/u, ''), (char) =>
    char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char) ? '_' : char).join('') || 'photo'
  return `${base}-${styleId}-${options.scale}pct.${options.format === 'image/jpeg' ? 'jpg' : 'png'}`
}

/** One URL owned for one download. Give navigation time to consume it; revoke on
 * success, cancellation, click failure and unmount (via the caller's signal).
 */
export async function downloadExport(blob: Blob, filename: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  try {
    link.href = url; link.download = filename
    document.body.append(link)
    link.click()
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', abort) }
      const abort = () => { cleanup(); reject(signal.reason) }
      const timer = setTimeout(() => { cleanup(); resolve() }, 1000)
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })
  } finally {
    link.remove()
    URL.revokeObjectURL(url)
  }
}
