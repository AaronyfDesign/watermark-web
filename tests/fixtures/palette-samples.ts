import type { PalettePixels } from '../../src/lib/palette/extractor'

export type Rgba = readonly [number, number, number, number]

/** Small, deterministic RGBA buffers; no decoder, canvas, random seed or network. */
export function rgbaPixels(width: number, height: number, pixelAt: (x: number, y: number) => Rgba): PalettePixels {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixelAt(x, y), (y * width + x) * 4)
  }
  return { data, width, height }
}

export function solidPixels(color: Rgba, width = 16, height = 12): PalettePixels {
  return rgbaPixels(width, height, () => color)
}

const saturatedColors: readonly Rgba[] = [
  [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255],
  [255, 255, 0, 255], [0, 255, 255, 255], [255, 0, 255, 255],
]

export const paletteSamples = {
  pureBlack: solidPixels([0, 0, 0, 255]),
  pureWhite: solidPixels([255, 255, 255, 255]),
  solid: solidPixels([48, 96, 144, 255]),
  blackWhite: rgbaPixels(16, 12, (x) => x < 12 ? [0, 0, 0, 255] : [255, 255, 255, 255]),
  lightCream: rgbaPixels(24, 16, (x, y) => [241 + x / 2, 234 + y, 211 + (x + y) / 2, 255]),
  saturated: rgbaPixels(24, 12, (x) => saturatedColors[Math.floor(x / 4)]!),
  dark: rgbaPixels(24, 16, (x, y) => [2 + x, 3 + y, 5 + (x + y) / 2, 255]),
  // Synthetic sky, foliage and earth gradients, NOT a real-photo acceptance fixture.
  photographyLikeGradient: rgbaPixels(32, 24, (x, y) => {
    const light = x / 31
    if (y < 9) return [100 + 75 * light + y * 3, 150 + 50 * light + y * 2, 185 + 45 * light, 255]
    if (y < 17) return [30 + 55 * light + y, 60 + 65 * light, 25 + 35 * light, 255]
    return [90 + 65 * light + (y - 17) * 3, 65 + 50 * light, 40 + 35 * light, 255]
  }),
} satisfies Record<string, PalettePixels>

const visibleColors: readonly Rgba[] = [
  [255, 255, 255, 1], [8, 16, 24, 2], [48, 96, 144, 64], [48, 96, 144, 124],
]

export const transparencySamples = {
  // The fully transparent magenta dominates the byte buffer but must never be counted.
  mixed: rgbaPixels(24, 8, (x) => x < 16 ? [255, 0, 255, 0] : visibleColors[Math.floor((x - 16) / 2)]!),
  visibleOnly: rgbaPixels(8, 8, (x) => visibleColors[Math.floor(x / 2)]!),
  opaqueVisible: rgbaPixels(8, 8, (x) => {
    const [r, g, b] = visibleColors[Math.floor(x / 2)]!
    return [r, g, b, 255]
  }),
  fullyTransparent: rgbaPixels(16, 12, (x, y) => [x * 17, y * 23, (x + y) * 9, 0]),
} satisfies Record<string, PalettePixels>
