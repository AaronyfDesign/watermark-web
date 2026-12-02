export type PaletteCount = 4 | 5

/** A bounded, photo-only, sRGB sample. Independent of any quantization library. */
export interface PalettePixels {
  readonly data: Uint8ClampedArray
  readonly width: number
  readonly height: number
}
export interface PaletteCluster {
  readonly color: string
  readonly population: number
  readonly proportion: number
}
export interface PaletteResult {
  readonly colors: readonly string[]
  /** Real clusters only; repeated display swatches do not inflate populations. */
  readonly clusters: readonly PaletteCluster[]
}
export interface PaletteExtractor {
  extractPalette(imageData: PalettePixels, count: PaletteCount, signal: AbortSignal): Promise<PaletteResult>
}
