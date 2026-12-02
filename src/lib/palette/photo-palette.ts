import type { LoadedPhoto, Dimensions } from '../image/decode'
import type { PaletteCount, PaletteResult } from './extractor'
import type { PaletteResponse } from '../../workers/palette.worker'
import { colorThiefExtractor } from './color-thief'
import { paletteSampleDimensions, readPhotoSample } from './sample'

export interface PhotoPaletteResult extends PaletteResult {
  readonly mode: 'worker' | 'main-thread'
  readonly sample: Dimensions
  readonly computeMs: number
  readonly totalMs: number
}

function extractInWorker(photo: LoadedPhoto, count: PaletteCount, signal: AbortSignal): Promise<Omit<PhotoPaletteResult, 'totalMs'>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../../workers/palette.worker.ts', import.meta.url), { type: 'module' })
    let settled = false
    const cleanup = () => {
      settled = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      worker.terminate()
    }
    const fail = (error: unknown) => { if (!settled) { cleanup(); reject(error) } }
    const abort = () => fail(signal.reason ?? new DOMException('主色计算已取消', 'AbortError'))
    const timeout = setTimeout(() => fail(new Error('主色计算超时，改用兼容模式。')), 15_000)
    worker.onmessage = ({ data }: MessageEvent<PaletteResponse>) => {
      if (settled) return
      cleanup()
      if (data.ok) resolve({ ...data.result, mode: 'worker', sample: data.sample, computeMs: data.computeMs })
      else reject(new Error(data.message))
    }
    worker.onerror = (event) => { event.preventDefault(); fail(new Error('主色后台计算不可用。')) }
    worker.onmessageerror = () => fail(new Error('主色后台结果无法读取。'))
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) { abort(); return }
    // Clone only the <=2048px photo, never detach the bitmap used by previews.
    // Sampling + getImageData + quantization all happen inside the worker.
    try {
      void createImageBitmap(photo.bitmap).then((bitmap) => {
        if (settled) { bitmap.close(); return }
        try { worker.postMessage({ bitmap, count }, [bitmap]) }
        catch (error) { bitmap.close(); fail(error) }
      }, fail)
    } catch (error) {
      fail(error)
    }
  })
}

/** Scheduling depends exclusively on photo identity and requested swatch count. */
export async function extractPhotoPalette(photo: LoadedPhoto, count: PaletteCount, signal: AbortSignal): Promise<PhotoPaletteResult> {
  signal.throwIfAborted()
  const started = performance.now()
  if (typeof Worker === 'function' && typeof OffscreenCanvas === 'function' && typeof createImageBitmap === 'function') {
    try {
      const result = await extractInWorker(photo, count, signal)
      signal.throwIfAborted()
      return { ...result, totalMs: performance.now() - started }
    } catch {
      signal.throwIfAborted()
      // Includes CSP/startup failures and missing worker 2D capabilities.
    }
  }
  // Yield before the small synchronous quantizer so controls remain usable.
  // This is the *same* sampling/options/algorithm, not an RGB substitute.
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  signal.throwIfAborted()
  const computeStarted = performance.now()
  const sample = paletteSampleDimensions(photo.preview.width, photo.preview.height)
  const pixels = readPhotoSample(photo.bitmap, sample)
  const result = await colorThiefExtractor.extractPalette(pixels, count, signal)
  signal.throwIfAborted()
  return { ...result, mode: 'main-thread', sample, computeMs: performance.now() - computeStarted, totalMs: performance.now() - started }
}
