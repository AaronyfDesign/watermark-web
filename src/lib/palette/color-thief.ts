import { extractPalette, MmcqQuantizer, validateOptions } from 'colorthief/internals'
import type { PaletteCount, PaletteExtractor, PalettePixels, PaletteResult } from './extractor'

// Verified against colorthief@3.5.0 src/pipeline.ts. Its legacy worker:true is
// a no-op, and its empty-filter fallback can re-include transparent pixels.
export const COLOR_THIEF_OPTIONS = Object.freeze({
  colorSpace: 'oklch' as const, gamut: 'srgb' as const, quality: 1,
  ignoreWhite: false, alphaThreshold: 1, minSaturation: 0,
})
const quantizer = new MmcqQuantizer()

export function quantizePalette(image: PalettePixels, count: PaletteCount): PaletteResult {
  if (count !== 4 && count !== 5) throw new RangeError('色块数量仅支持 4 或 5。')
  const size = image.width * image.height
  if (!Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height) || image.width < 1 || image.height < 1 || size > 30_000 || image.data.length !== size * 4) {
    throw new RangeError('主色样本必须为不超过 30000 像素的 RGBA 小图。')
  }
  // Compact first so *all* library paths (including its average fallback) can
  // only see visible pixels. Keep partial alpha, white, cream and near-black.
  const visible = new Uint8ClampedArray(image.data.length)
  let length = 0
  for (let offset = 0; offset < image.data.length; offset += 4) {
    if (image.data[offset + 3] === 0) continue
    visible.set(image.data.subarray(offset, offset + 4), length)
    length += 4
  }
  if (!length) throw new Error('照片完全透明，没有可提取的可见颜色。')
  const result = extractPalette(visible.subarray(0, length), length / 4, 1,
    validateOptions({ ...COLOR_THIEF_OPTIONS, colorCount: count }), quantizer)
  const clusters = (result ?? []).filter((color) => color.population > 0)
    .map((color) => ({ color: color.hex(), population: color.population, proportion: color.proportion }))
    .sort((a, b) => b.population - a.population || parseInt(a.color.slice(1), 16) - parseInt(b.color.slice(1), 16))
  if (!clusters.length) throw new Error('没有获得有效主色，请更换照片。')
  // Repeat only for display, keeping each cluster's copies together in the
  // population/hex order above. Real cluster populations stay unchanged.
  const repeats = Math.floor(count / clusters.length)
  const remainder = count % clusters.length
  const colors = clusters.flatMap((cluster, index) =>
    Array.from({ length: repeats + (index < remainder ? 1 : 0) }, () => cluster.color))
  return { colors, clusters }
}

export const colorThiefExtractor: PaletteExtractor = {
  async extractPalette(image, count, signal) {
    signal.throwIfAborted()
    const result = quantizePalette(image, count)
    signal.throwIfAborted()
    return result
  },
}
