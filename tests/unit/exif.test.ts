import { Blob as NodeBlob } from 'node:buffer'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { parse } from 'exifr'
import { EXIF_FIELDS, EXIF_MANAGED_FIELDS, EXIF_OPTIONS, exifInput, formatDate, formatEquipment, formatExif, isExifManagedField, normalizeOrientation, readExif } from '../../src/lib/image/exif'
vi.mock('exifr', () => ({ parse: vi.fn() }))
const Blob = NodeBlob as unknown as typeof globalThis.Blob

describe('whitelisted EXIF', () => {
  it('declares exactly six readonly managed keys and an exact formatted Record type', () => {
    type ManagedField = 'photographedAt' | 'equipment' | 'focalLength' | 'aperture' | 'shutterSpeed' | 'iso'
    expectTypeOf(EXIF_MANAGED_FIELDS).toEqualTypeOf<readonly ['photographedAt', 'equipment', 'focalLength', 'aperture', 'shutterSpeed', 'iso']>()
    expectTypeOf(formatExif).returns.toEqualTypeOf<Record<ManagedField, string>>()
    expect(EXIF_MANAGED_FIELDS).toEqual(['photographedAt', 'equipment', 'focalLength', 'aperture', 'shutterSpeed', 'iso'])
    expect(Object.isFrozen(EXIF_MANAGED_FIELDS)).toBe(true)
    expect(Object.keys(formatExif({}))).toEqual(EXIF_MANAGED_FIELDS)
    for (const key of EXIF_MANAGED_FIELDS) expect(isExifManagedField(key)).toBe(true)
    for (const key of ['title', 'caption', 'paletteCount', 'ISO', 'Make', 'GPSLatitude', 'toString', '__proto__', '']) expect(isExifManagedField(key)).toBe(false)
    const key = 'equipment' as string
    if (isExifManagedField(key)) expectTypeOf(key).toEqualTypeOf<ManagedField>()
  })
  it('formats all six whitelisted values exactly without extra content keys', () => {
    expect(formatExif({ DateTimeOriginal: '2026:12:02 09:30:05', Make: 'NIKON CORPORATION', Model: 'NIKON Z 8', FocalLength: 61, FNumber: 5, ExposureTime: 0.02, ISO: 5000 })).toEqual({
      photographedAt: '2026.12.02 09:30:05', equipment: 'NIKON Z 8', focalLength: '61mm', aperture: 'f/5.0', shutterSpeed: '1/50', iso: 'ISO5000',
    })
  })
  it('disables GPS and all unrelated metadata at parser input, then whitelists output', async () => {
    vi.mocked(parse).mockResolvedValue({ Make: 'Nikon', Orientation: 6, GPSLatitude: 1, latitude: 2, MakerNote: 'secret' })
    const file = new Blob(['test'])
    const result = await readExif(file)
    expect(parse).toHaveBeenCalledExactlyOnceWith(file, EXIF_OPTIONS)
    expect(EXIF_OPTIONS).toMatchObject({ gps: false, xmp: false, makerNote: false, ifd1: false, reviveValues: false, translateValues: false })
    expect(EXIF_OPTIONS.pick).toEqual([...EXIF_FIELDS])
    expect(EXIF_FIELDS.some((key) => /gps|latitude|longitude/iu.test(key))).toBe(false)
    expect(result.exif).toEqual({ Make: 'Nikon', Orientation: 6 })
  })
  it('locates WebP EXIF without parsing any tags, including odd chunk padding', async () => {
    const bytes = new Uint8Array(36)
    bytes.set(new TextEncoder().encode('RIFF'), 0)
    bytes.set(new TextEncoder().encode('WEBP'), 8)
    bytes.set(new TextEncoder().encode('JUNK'), 12)
    new DataView(bytes.buffer).setUint32(16, 1, true)
    bytes.set(new TextEncoder().encode('EXIF'), 22)
    new DataView(bytes.buffer).setUint32(26, 6, true)
    bytes.set(new TextEncoder().encode('IItest'), 30)
    const input = await exifInput(new Blob([bytes]))
    expect(await input?.text()).toBe('IItest')
    expect(await exifInput(new Blob([bytes.slice(0, 12)]))).toBeUndefined()
  })
  it('handles absent and damaged metadata without inventing camera settings', async () => {
    vi.mocked(parse).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('bad tiff'))
    expect(await readExif(new Blob())).toEqual({ exif: {} })
    expect(await readExif(new Blob())).toEqual({ exif: {}, warning: '拍摄信息无法读取，EXIF 字段已保留为空且暂不可修改；照片方向由浏览器解码校正。' })
    expect(Object.values(formatExif({}))).toEqual(['', '', '', '', '', ''])
  })
  it.each(['2026:12:02 09:30:05', '2026:12:02 09:30:05\0'])('preserves wall-clock time: %s', (value) => {
    expect(formatDate(value)).toBe('2026.12.02 09:30:05')
  })
  it.each(['2026:02:30 09:00:00', '2026:13:02 09:00:00', '2026:12:02 24:00:00', '', null])('rejects invalid date %s', (value) => expect(formatDate(value)).toBe(''))
  it('deduplicates only complete camera brand prefixes', () => {
    expect(formatEquipment('NIKON CORPORATION', 'NIKON Z 8')).toBe('NIKON Z 8')
    expect(formatEquipment('Canon', 'Canon EOS R5')).toBe('Canon EOS R5')
    expect(formatEquipment('SONY', 'ILCE-7M4')).toBe('SONY ILCE-7M4')
    expect(formatEquipment('', 'X100V')).toBe('X100V')
  })
  it('formats rational numbers and slow shutter speeds', () => {
    expect(formatExif({ FocalLength: 61, FNumber: 5, ExposureTime: 0.02, ISO: [5000] })).toMatchObject({ focalLength: '61mm', aperture: 'f/5.0', shutterSpeed: '1/50', iso: 'ISO5000' })
    expect(formatExif({ ExposureTime: 2.5 }).shutterSpeed).toBe('2.5s')
    expect(formatExif({ FNumber: NaN, ISO: -1 }).iso).toBe('')
  })
  it.each([0, 9, NaN, undefined, 'Rotate 90 CW'])('defaults unknown orientation %s to 1', (value) => expect(normalizeOrientation(value)).toBe(1))
})
