/** Positive pixel dimensions: exact integer ratio, nearest integer, ties upward.
 * Never delegate rounding to Canvas IDL coercion or CSS/devicePixelRatio.
 */
export function roundPixels(value: number, numerator: number, denominator: number): number {
  if (![value, numerator, denominator].every((n) => Number.isSafeInteger(n) && n > 0)
    || !Number.isSafeInteger(value * numerator * 2 + denominator)) {
    throw new RangeError('像素尺寸超出安全整数范围。')
  }
  return Math.floor((value * numerator * 2 + denominator) / (denominator * 2))
}
