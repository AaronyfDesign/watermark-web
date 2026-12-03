import { formatExif, normalizeOrientation, readExif, readOrientation } from './exif'
import type { StyleContent } from '../../styles/types'

export const PREVIEW_MAX_EDGE = 2048
export type PreviewBitmap = ImageBitmap | HTMLCanvasElement
export interface Dimensions { readonly width: number; readonly height: number }
export interface LoadedPhoto {
  readonly file: File
  readonly bitmap: PreviewBitmap
  /** Already orientation-corrected; future 100% export must use these dimensions. */
  readonly original: Dimensions
  readonly preview: Dimensions
  readonly orientation: number
  readonly metadata: StyleContent
  readonly warning?: string | undefined
  readonly decodeMs: number
  readonly decodePath: 'bitmap-resize' | 'canvas-fallback'
  readonly release: () => void
}

export function orientedDimensions(width: number, height: number, orientation: number): Dimensions {
  return orientation >= 5 && orientation <= 8 ? { width: height, height: width } : { width, height }
}

export function previewDimensions(width: number, height: number): Dimensions {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error('照片尺寸无效，无法生成预览。')
  }
  const scale = Math.min(1, PREVIEW_MAX_EDGE / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

export async function validateImage(file: Blob): Promise<void> {
  if (!file.size) throw new Error('文件为空。')
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const jpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => b[i] === v)
  const webp = String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP'
  if (!jpeg && !png && !webp) throw new Error('不支持的文件格式（仅支持 JPEG、PNG、WebP）。')
}

function loadImage(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.decoding = 'async'
    const cleanup = () => { image.onload = null; image.onerror = null; signal.removeEventListener('abort', abort) }
    const abort = () => { cleanup(); image.removeAttribute('src'); reject(new DOMException('已取消图片加载', 'AbortError')) }
    image.onload = () => { cleanup(); resolve(image) }
    image.onerror = () => { cleanup(); image.removeAttribute('src'); reject(new Error('图片解码失败：文件可能损坏，或当前浏览器不支持该图片编码。')) }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    else image.src = url
  })
}

export function releaseBitmap(bitmap: PreviewBitmap): void {
  if ('close' in bitmap) bitmap.close()
  else { bitmap.width = 0; bitmap.height = 0 }
}

export interface OriginalBitmap {
  readonly bitmap: ImageBitmap | HTMLImageElement
  readonly dimensions: Dimensions
  readonly release: () => void
}

/** Decode the File itself, without resize options or preview intermediates. */
export async function decodeOriginal(file: File, signal: AbortSignal): Promise<OriginalBitmap> {
  signal.throwIfAborted()
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | undefined
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      signal.throwIfAborted()
      const owned = bitmap
      let released = false
      return {
        bitmap: owned, dimensions: { width: owned.width, height: owned.height },
        release: () => { if (!released) { released = true; owned.close() } },
      }
    } catch {
      bitmap?.close()
      signal.throwIfAborted()
      // Older implementations may not support the options. The image decoder
      // also applies orientation once, with no additional transform or canvas.
    }
  }
  const url = URL.createObjectURL(file)
  let image: HTMLImageElement | undefined
  let transferred = false
  try {
    image = await loadImage(url, signal)
    signal.throwIfAborted()
    const owned = image
    let released = false
    transferred = true
    return {
      bitmap: owned, dimensions: { width: owned.naturalWidth, height: owned.naturalHeight },
      release: () => {
        if (!released) { released = true; owned.removeAttribute('src'); URL.revokeObjectURL(url) }
      },
    }
  } finally {
    if (!transferred) { image?.removeAttribute('src'); URL.revokeObjectURL(url) }
  }
}

/** Both native paths apply EXIF exactly once. Never rotate an already oriented source. */
export async function decodePreview(file: File, signal: AbortSignal, mode: 'exif' | 'orientation-only' = 'exif'): Promise<LoadedPhoto> {
  const started = performance.now()
  await validateImage(file)
  signal.throwIfAborted()
  const metadata = mode === 'orientation-only' ? await readOrientation(file) : await readExif(file)
  signal.throwIfAborted()
  const url = URL.createObjectURL(file)
  let image: HTMLImageElement | undefined
  let bitmap: PreviewBitmap | undefined
  let transferred = false
  try {
    image = await loadImage(url, signal)
    signal.throwIfAborted()
    // naturalWidth/Height are orientation-corrected in the supported modern browsers.
    // Probe actual decoder dimensions, never trust stale EXIF PixelX/YDimension tags.
    const original = { width: image.naturalWidth, height: image.naturalHeight }
    const preview = previewDimensions(original.width, original.height)
    let decodePath: LoadedPhoto['decodePath'] = 'bitmap-resize'
    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(file, {
          imageOrientation: 'from-image', resizeWidth: preview.width,
          resizeHeight: preview.height, resizeQuality: 'high',
        })
      } catch {
        signal.throwIfAborted()
      }
    }
    signal.throwIfAborted()
    if (!bitmap || bitmap.width !== preview.width || bitmap.height !== preview.height) {
      if (bitmap) releaseBitmap(bitmap)
      bitmap = undefined
      // Only a small canvas is allocated, even if native resize options are ignored.
      const canvas = document.createElement('canvas')
      canvas.width = preview.width
      canvas.height = preview.height
      bitmap = canvas
      const context = canvas.getContext('2d')
      if (!context) throw new Error('当前浏览器无法创建照片预览画布。')
      context.imageSmoothingEnabled = true
      context.imageSmoothingQuality = 'high'
      context.drawImage(image, 0, 0, preview.width, preview.height)
      decodePath = 'canvas-fallback'
    }
    signal.throwIfAborted()
    const owned = bitmap
    let released = false
    transferred = true
    return {
      file, bitmap: owned, original, preview,
      orientation: 'exif' in metadata ? normalizeOrientation(metadata.exif.Orientation) : metadata.orientation,
      metadata: 'exif' in metadata ? formatExif(metadata.exif) : {}, warning: metadata.warning,
      decodeMs: performance.now() - started, decodePath,
      release: () => { if (!released) { released = true; releaseBitmap(owned) } },
    }
  } finally {
    image?.removeAttribute('src')
    URL.revokeObjectURL(url)
    if (!transferred && bitmap) releaseBitmap(bitmap)
  }
}
