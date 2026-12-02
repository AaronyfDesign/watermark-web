import { colorThiefExtractor } from '../lib/palette/color-thief'
import { paletteSampleDimensions, readPhotoSample } from '../lib/palette/sample'
import type { PaletteCount, PaletteResult } from '../lib/palette/extractor'
import type { Dimensions } from '../lib/image/decode'

export interface PaletteRequest { readonly bitmap: ImageBitmap; readonly count: PaletteCount }
export type PaletteResponse =
  | { readonly ok: true; readonly result: PaletteResult; readonly sample: Dimensions; readonly computeMs: number }
  | { readonly ok: false; readonly message: string }

self.onmessage = async ({ data }: MessageEvent<PaletteRequest>) => {
  const { bitmap, count } = data
  const started = performance.now()
  let response: PaletteResponse
  try {
    const sample = paletteSampleDimensions(bitmap.width, bitmap.height)
    const pixels = readPhotoSample(bitmap, sample)
    const result = await colorThiefExtractor.extractPalette(pixels, count, new AbortController().signal)
    response = { ok: true, result, sample, computeMs: performance.now() - started }
  } catch (error) {
    response = { ok: false, message: error instanceof Error ? error.message : '主色计算失败。' }
  } finally {
    bitmap.close()
  }
  self.postMessage(response)
}
