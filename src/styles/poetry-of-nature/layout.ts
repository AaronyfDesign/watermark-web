import type { TextRegion, WatermarkLayout } from '../types'
import { roundPixels } from '../../lib/image/dimensions'

/** The caller supplies rounded, orientation-corrected target photo dimensions. */
export function computePoetryOfNatureLayout(
  photoWidth: number,
  photoHeight: number,
): WatermarkLayout {
  if (
    !Number.isSafeInteger(photoWidth) ||
    !Number.isSafeInteger(photoHeight) ||
    photoWidth <= 0 ||
    photoHeight <= 0
  ) {
    throw new RangeError('Photo dimensions must be positive safe integers.')
  }

  const u = photoWidth
  const side = roundPixels(u, 30, 1000)
  const header = roundPixels(u, 185, 1000)
  const footer = roundPixels(u, 197, 1000)
  const photoBottom = header + photoHeight
  const canvas = { width: photoWidth + 2 * side, height: header + photoHeight + footer }

  if (!Number.isSafeInteger(canvas.width) || !Number.isSafeInteger(canvas.height)) {
    throw new RangeError('Layout dimensions exceed safe integer precision.')
  }

  const textBase = {
    height: 0.06 * u,
    fontWeight: 300,
    align: 'left',
    color: '#171715',
    letterSpacing: 0,
    overflow: 'shrink-to-fit',
  } as const satisfies Omit<TextRegion, 'x' | 'y' | 'width' | 'fontSize'>

  return {
    canvas,
    background: '#FCFCFA',
    photo: { x: side, y: header, width: photoWidth, height: photoHeight },
    text: {
      title: {
        ...textBase,
        x: side,
        y: 0.067 * u,
        width: u,
        fontSize: 0.044 * u,
      },
      photographedAt: {
        ...textBase,
        x: side,
        y: 0.12 * u,
        width: u,
        fontSize: 0.0175 * u,
        fontWeight: 400,
        color: '#8A8A84',
        letterSpacing: 0.18 * 0.0175 * u,
      },
      equipment: {
        ...textBase,
        x: side + 0.5 * u,
        y: photoBottom + 0.056 * u,
        width: 0.5 * u,
        fontSize: 0.034 * u,
        align: 'right',
      },
      parameters: {
        ...textBase,
        x: side + 0.5 * u,
        y: photoBottom + 0.112 * u,
        width: 0.5 * u,
        fontSize: 0.015 * u,
        fontWeight: 400,
        align: 'right',
        color: '#8A8A84',
      },
    },
    palette: {
      x: side,
      y: photoBottom + 0.051 * u,
      width: 0.437 * u,
      height: 0.034 * u,
    },
  }
}
