import type { LoadedPhoto } from './decode'
import type { FontResources, StyleContent, WatermarkStyleDefinition } from '../../styles/types'

let fonts: FontResources | undefined

async function loadPreviewFonts(): Promise<void> {
  const fontSet = document.fonts
  if (!fontSet || typeof fontSet.load !== 'function' || !fontSet.ready) {
    throw new Error('当前浏览器无法确认 Inter 字体已加载，已停止绘制预览或导出。')
  }
  try {
    const [light, regular] = await Promise.all([
      fontSet.load('300 32px Inter'), fontSet.load('400 16px Inter'),
    ])
    await fontSet.ready
    if (light.length === 0 || regular.length === 0) {
      throw new Error('未找到已打包的 Inter Light / Regular 字体。')
    }
  } catch (cause: unknown) {
    throw new Error('Inter Light / Regular 字体加载失败，已停止绘制预览或导出。', { cause })
  }
}

export function previewFonts(): FontResources {
  fonts ??= {
    family: 'Inter, sans-serif', lightWeight: 300, regularWeight: 400,
    ready: loadPreviewFonts().catch((reason: unknown) => { fonts = undefined; throw reason }),
  }
  return fonts
}

export function waitForFonts(ready: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', abort)
    const abort = () => { cleanup(); reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    // Attach both handlers even if already cancelled, so shared font failures are consumed.
    ready.then(() => { cleanup(); resolve() }, (reason: unknown) => { cleanup(); reject(reason) })
    if (signal.aborted) abort()
  })
}

export interface PreviewTimings {
  readonly drawMs: number
  readonly commitMs: number
  readonly fontMs: number
}

export async function renderPreview(
  photo: LoadedPhoto, style: WatermarkStyleDefinition, content: StyleContent, signal: AbortSignal,
  palette: readonly string[], target: HTMLCanvasElement,
): Promise<PreviewTimings> {
  signal.throwIfAborted()
  const fontStarted = performance.now()
  const fontResources = style.fonts?.() ?? previewFonts()
  await waitForFonts(fontResources.ready, signal)
  signal.throwIfAborted()
  const fontMs = performance.now() - fontStarted
  const drawStarted = performance.now()
  const layout = style.computeLayout(photo.preview.width, photo.preview.height)
  let canvas: OffscreenCanvas | HTMLCanvasElement | undefined
  let context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null
  try {
    if (typeof OffscreenCanvas === 'function') {
      try {
        canvas = new OffscreenCanvas(layout.canvas.width, layout.canvas.height)
        context = canvas.getContext('2d')
      } catch {
        // Some browsers expose OffscreenCanvas without a usable main-thread 2D context.
      }
      if (!context && canvas) { canvas.width = 0; canvas.height = 0; canvas = undefined }
    }
    if (!context) {
      const fallback = document.createElement('canvas')
      canvas = fallback
      fallback.width = layout.canvas.width
      fallback.height = layout.canvas.height
      context = fallback.getContext('2d')
    }
    if (!context || !canvas) throw new Error('当前浏览器无法创建预览画布。')
    signal.throwIfAborted()
    await style.render({ context, bitmap: photo.bitmap, content, palette, layout, fonts: fontResources, signal })
    signal.throwIfAborted()
    const drawMs = performance.now() - drawStarted
    const commitStarted = performance.now()
    const targetContext = target.getContext('2d')
    if (!targetContext) throw new Error('当前浏览器无法显示预览画布。')
    signal.throwIfAborted()
    // No await in this commit: even renderers ignoring cancellation only touch the buffer.
    // Check the destination before resizing so render/font/context errors keep the old frame.
    if (target.width !== layout.canvas.width) target.width = layout.canvas.width
    if (target.height !== layout.canvas.height) target.height = layout.canvas.height
    targetContext.globalCompositeOperation = 'copy'
    targetContext.drawImage(canvas, 0, 0)
    return { drawMs, commitMs: performance.now() - commitStarted, fontMs }
  } finally {
    if (canvas) { canvas.width = 0; canvas.height = 0 }
  }
}
