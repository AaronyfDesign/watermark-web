import { parse } from 'exifr'
export const EXIF_FIELDS = [
  'Orientation', 'DateTimeOriginal', 'Make', 'Model',
  'FocalLength', 'FNumber', 'ExposureTime', 'ISO',
] as const

// No location block, maker notes, thumbnails or unrelated metadata is parsed.
export const EXIF_OPTIONS = {
  pick: [...EXIF_FIELDS],
  gps: false, ifd1: false, interop: false, makerNote: false, userComment: false,
  xmp: false, icc: false, iptc: false, jfif: false, ihdr: false,
  translateValues: false, reviveValues: false,
}

export const ORIENTATION_OPTIONS = { ...EXIF_OPTIONS, pick: ['Orientation'], exif: false }

export const EXIF_MANAGED_FIELDS = Object.freeze([
  'photographedAt', 'equipment', 'focalLength', 'aperture', 'shutterSpeed', 'iso',
] as const)
export type ExifManagedField = typeof EXIF_MANAGED_FIELDS[number]

export function isExifManagedField(key: string): key is ExifManagedField {
  return EXIF_MANAGED_FIELDS.some((field) => field === key)
}

export type SafeExif = Partial<Record<typeof EXIF_FIELDS[number], unknown>>

export function normalizeOrientation(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8 ? value : 1
}

export function formatDate(value: unknown): string {
  // EXIF is a local wall-clock value, not UTC; never pass it through Date/timezone conversion.
  if (typeof value !== 'string') return ''
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})\0?$/u.exec(value.trim())
  if (!match) return ''
  const [, year, month, day, hour, minute, second] = match
  const days = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate()
  if (Number(year) < 1 || Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > days || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return ''
  return `${year}.${month}.${day} ${hour}:${minute}:${second}`
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\0/gu, '').trim() : ''
}

export function formatEquipment(make: unknown, model: unknown): string {
  const brand = text(make).replace(/\s+(corporation|corp\.?|inc\.?)$/iu, '')
  const camera = text(model)
  if (!brand) return camera
  if (!camera) return brand
  const upper = camera.toLocaleUpperCase()
  const prefix = brand.toLocaleUpperCase()
  return upper === prefix || upper.startsWith(`${prefix} `) || upper.startsWith(`${prefix}-`)
    ? camera : `${brand} ${camera}`
}

function positive(value: unknown): number | undefined {
  const scalar = Array.isArray(value) ? value[0] : value
  return typeof scalar === 'number' && Number.isFinite(scalar) && scalar > 0 ? scalar : undefined
}

export function formatExif(exif: SafeExif): Record<ExifManagedField, string> {
  const focal = positive(exif.FocalLength)
  const aperture = positive(exif.FNumber)
  const exposure = positive(exif.ExposureTime)
  const iso = positive(exif.ISO)
  return {
    photographedAt: formatDate(exif.DateTimeOriginal),
    equipment: formatEquipment(exif.Make, exif.Model),
    focalLength: focal ? `${Number(focal.toFixed(2))}mm` : '',
    aperture: aperture ? `f/${aperture.toFixed(1)}` : '',
    shutterSpeed: exposure ? (exposure <= 0.5 ? `1/${Math.round(1 / exposure)}` : `${Number(exposure.toFixed(3))}s`) : '',
    iso: iso ? `ISO${Math.round(iso)}` : '',
  }
}

/** exifr 7.1.3 has no WebP container parser; isolate its EXIF chunk, not its tags. */
export async function exifInput(input: Blob): Promise<Blob | undefined> {
  const header = new Uint8Array(await input.slice(0, 12).arrayBuffer())
  if (String.fromCharCode(...header.slice(0, 4)) !== 'RIFF' || String.fromCharCode(...header.slice(8, 12)) !== 'WEBP') return input
  let offset = 12
  while (offset + 8 <= input.size) {
    const bytes = await input.slice(offset, offset + 8).arrayBuffer()
    const view = new DataView(bytes)
    const type = String.fromCharCode(...new Uint8Array(bytes, 0, 4))
    const length = view.getUint32(4, true)
    const start = offset + 8
    if (start + length > input.size) throw new Error('Invalid WebP chunk')
    if (type === 'EXIF') {
      const prefix = new Uint8Array(await input.slice(start, start + 6).arrayBuffer())
      const skip = String.fromCharCode(...prefix) === 'Exif\0\0' ? 6 : 0
      return input.slice(start + skip, start + length)
    }
    offset = start + length + (length % 2)
  }
  return undefined
}

/** Orientation-only styles never read or format photographic display metadata. */
export async function readOrientation(input: Blob): Promise<{ orientation: number; warning?: string }> {
  try {
    const source = await exifInput(input)
    const result: unknown = source ? await parse(source, ORIENTATION_OPTIONS) : undefined
    const value = result && typeof result === 'object' && Object.hasOwn(result, 'Orientation')
      ? (result as Record<string, unknown>).Orientation : undefined
    return { orientation: normalizeOrientation(value) }
  } catch {
    // Native image decoders still apply orientation; a metadata failure is non-fatal.
    return { orientation: 1, warning: '照片方向信息无法读取。' }
  }
}

export async function readExif(input: Blob): Promise<{ exif: SafeExif; warning?: string }> {
  try {
    const source = await exifInput(input)
    const result: unknown = source ? await parse(source, EXIF_OPTIONS) : undefined
    const exif: SafeExif = {}
    if (result && typeof result === 'object') {
      for (const key of EXIF_FIELDS) {
        if (key in result) exif[key] = (result as Record<string, unknown>)[key]
      }
    }
    return { exif }
  } catch {
    // Metadata failure is independent from actual image decoding.
    return { exif: {}, warning: '拍摄信息无法读取。' }
  }
}
