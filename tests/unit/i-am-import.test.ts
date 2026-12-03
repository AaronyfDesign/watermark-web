import { Blob as NodeBlob, File as NodeFile } from 'node:buffer'
import { parse } from 'exifr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodePreview } from '../../src/lib/image/decode'
import { createIAmInitialContent } from '../../src/styles/i-am-slogan/content'
import { iAmSloganStyle } from '../../src/styles/i-am-slogan/definition'
import { editorReducer, initialEditorState } from '../../src/state/editor'
import { EXIF_OPTIONS, ORIENTATION_OPTIONS, formatExif, readExif, readOrientation } from '../../src/lib/image/exif'
import { encodeSyntheticImage, SYNTHETIC_ORIENTATIONS } from '../fixtures/synthetic-images'

// Keep the real parser and generated image bytes; adapt only jsdom's Blob boundary.
vi.mock('exifr', async (importOriginal) => {
  const actual = await importOriginal<typeof import('exifr')>()
  return { ...actual, parse: vi.fn(async (input: Blob, options: Parameters<typeof actual.parse>[1]) =>
    actual.parse(new Uint8Array(await input.arrayBuffer()), options)) }
})
vi.mock('../../src/lib/image/exif', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/image/exif')>()
  return { ...actual, readExif: vi.fn(actual.readExif), formatExif: vi.fn(actual.formatExif) }
})

const file = () => new NodeFile([new Uint8Array([255, 216, 255, 0])], 'slogan.jpg', { type: 'image/jpeg' }) as unknown as File
const blob = () => new NodeBlob(['test']) as unknown as Blob
const removed = vi.fn()
class MockImage {
  naturalWidth = 4000
  naturalHeight = 6000
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  set src(_url: string) { queueMicrotask(() => this.onload?.()) }
  removeAttribute = removed
}

beforeEach(() => {
  vi.stubGlobal('Image', MockImage)
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1365, height: 2048, close: vi.fn() })))
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:i-am-import')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})
afterEach(() => vi.unstubAllGlobals())

describe('P08 orientation-only metadata isolation', () => {
  it.each(['jpeg', 'png', 'webp'] as const)('reads only real Orientation from synthetic %s bytes', async (format) => {
    for (const orientation of SYNTHETIC_ORIENTATIONS) {
      const bytes = await encodeSyntheticImage({ format, orientation })
      expect(await readOrientation(new NodeBlob([bytes]) as unknown as Blob)).toEqual({ orientation })
      expect(parse).toHaveBeenLastCalledWith(expect.anything(), ORIENTATION_OPTIONS)
    }
    expect(ORIENTATION_OPTIONS).toMatchObject({
      pick: ['Orientation'], exif: false, gps: false, xmp: false, makerNote: false,
      ifd1: false, translateValues: false, reviveValues: false,
    })
    expect(readExif).not.toHaveBeenCalled()
    expect(formatExif).not.toHaveBeenCalled()
  })

  it.each(['jpeg', 'png', 'webp'] as const)('defaults missing %s orientation to 1 without display metadata', async (format) => {
    const bytes = await encodeSyntheticImage({ format, metadata: false })
    expect(await readOrientation(new NodeBlob([bytes]) as unknown as Blob)).toEqual({ orientation: 1 })
    expect(readExif).not.toHaveBeenCalled()
    expect(formatExif).not.toHaveBeenCalled()
  })

  it('ignores inherited orientation and never accesses photographic, GPS or XMP getters', async () => {
    const readForbidden = vi.fn(() => { throw new Error('Display metadata must not be accessed') })
    const result = { Orientation: 6 }
    for (const key of ['Make', 'Model', 'DateTimeOriginal', 'ISO', 'GPSLatitude', 'XMP']) {
      Object.defineProperty(result, key, { get: readForbidden })
    }
    vi.mocked(parse).mockResolvedValueOnce(result).mockResolvedValueOnce(Object.create({ Orientation: 8 }))
    expect(await readOrientation(blob())).toEqual({ orientation: 6 })
    expect(await readOrientation(blob())).toEqual({ orientation: 1 })
    expect(readForbidden).not.toHaveBeenCalled()
  })

  it.each([undefined, null, {}, { Orientation: 0 }, { Orientation: 9 }, { Orientation: '6' }, { Orientation: NaN }])('normalizes invalid parser output %j', async (result) => {
    vi.mocked(parse).mockResolvedValueOnce(result)
    expect(await readOrientation(blob())).toEqual({ orientation: 1 })
  })

  it('keeps malformed direction metadata non-fatal without an EXIF display warning', async () => {
    vi.mocked(parse).mockRejectedValueOnce(new Error('damaged tiff'))
    const result = await decodePreview(file(), new AbortController().signal, 'orientation-only')
    expect(result).toMatchObject({ orientation: 1, metadata: {}, warning: '照片方向信息无法读取。' })
    expect(readExif).not.toHaveBeenCalled()
    expect(formatExif).not.toHaveBeenCalled()
    result.release()
  })
})

describe('P08 preview decoding preserves native ownership and fallback', () => {
  it('keeps the old two-argument EXIF path and its six display fields', async () => {
    vi.mocked(parse).mockResolvedValueOnce({ Orientation: 6, Make: 'SYNTHETIC', Model: 'CAMERA', ISO: 800 })
    const source = file()
    const result = await decodePreview(source, new AbortController().signal)
    expect(readExif).toHaveBeenCalledExactlyOnceWith(source)
    expect(parse).toHaveBeenCalledExactlyOnceWith(source, EXIF_OPTIONS)
    expect(formatExif).toHaveBeenCalledOnce()
    expect(result.orientation).toBe(6)
    expect(result.metadata).toEqual({ photographedAt: '', equipment: 'SYNTHETIC CAMERA', focalLength: '', aperture: '', shutterSpeed: '', iso: 'ISO800' })
    result.release()
  })

  it('returns empty metadata while keeping native oriented dimensions and idempotent bitmap release', async () => {
    vi.mocked(parse).mockResolvedValueOnce({ Orientation: 6, Make: 'must not display' })
    const source = file()
    const result = await decodePreview(source, new AbortController().signal, 'orientation-only')
    expect(result).toMatchObject({ original: { width: 4000, height: 6000 }, preview: { width: 1365, height: 2048 }, orientation: 6, metadata: {}, decodePath: 'bitmap-resize' })
    expect(createImageBitmap).toHaveBeenCalledExactlyOnceWith(source, { imageOrientation: 'from-image', resizeWidth: 1365, resizeHeight: 2048, resizeQuality: 'high' })
    expect(readExif).not.toHaveBeenCalled()
    expect(formatExif).not.toHaveBeenCalled()
    const bitmap = result.bitmap as ImageBitmap
    expect(bitmap.close).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:i-am-import')
    result.release(); result.release()
    expect(bitmap.close).toHaveBeenCalledOnce()
  })

  it.each(['missing', 'rejects', 'ignores-resize'] as const)('uses only a small oriented canvas when bitmap decoding %s', async (mode) => {
    vi.mocked(parse).mockResolvedValueOnce({ Orientation: 8 })
    const full = { width: 4000, height: 6000, close: vi.fn() }
    if (mode === 'missing') vi.stubGlobal('createImageBitmap', undefined)
    else if (mode === 'rejects') vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error('unavailable'))
    else vi.mocked(createImageBitmap).mockResolvedValueOnce(full as unknown as ImageBitmap)
    const context = { drawImage: vi.fn(), rotate: vi.fn(), transform: vi.fn() }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
    const result = await decodePreview(file(), new AbortController().signal, 'orientation-only')
    expect(result).toMatchObject({ orientation: 8, metadata: {}, decodePath: 'canvas-fallback' })
    expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(expect.any(MockImage), 0, 0, 1365, 2048)
    expect(context.rotate).not.toHaveBeenCalled()
    expect(context.transform).not.toHaveBeenCalled()
    expect(full.close).toHaveBeenCalledTimes(mode === 'ignores-resize' ? 1 : 0)
    result.release(); result.release()
    expect([result.bitmap.width, result.bitmap.height]).toEqual([0, 0])
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce()
    expect(readExif).not.toHaveBeenCalled()
    expect(formatExif).not.toHaveBeenCalled()
  })

  it('keeps initialized and user-entered session text through real orientation-only imports without rerolling', async () => {
    const random = vi.fn(() => 0.99)
    let state = initialEditorState(createIAmInitialContent(random), iAmSloganStyle.fields)
    vi.mocked(parse).mockResolvedValueOnce({ Orientation: 6, Make: 'must not display' }).mockResolvedValueOnce({ Orientation: 6, Make: 'must not display' })
    const first = await decodePreview(file(), new AbortController().signal, 'orientation-only')
    const second = await decodePreview(file(), new AbortController().signal, 'orientation-only')
    try {
      state = editorReducer(state, { type: 'loaded', requestId: 0, photo: first, defaults: iAmSloganStyle.defaultContent })
      expect(state.content.statement).toBe('whatever it takes')
      state = editorReducer(state, { type: 'edit', key: 'statement', value: '我的宣言 café 🌱', commit: true })
      state = editorReducer(state, { type: 'loaded', requestId: 0, photo: second, defaults: iAmSloganStyle.defaultContent })
      expect(state.content).toEqual({ ...iAmSloganStyle.defaultContent, statement: '我的宣言 CAFé 🌱' })
      expect(state.photo).toBe(second)
      expect(random).toHaveBeenCalledOnce()
      expect(readExif).not.toHaveBeenCalled()
      expect(formatExif).not.toHaveBeenCalled()
      expect((first.bitmap as ImageBitmap).close).not.toHaveBeenCalled()
      expect((second.bitmap as ImageBitmap).close).not.toHaveBeenCalled()
    } finally {
      first.release(); second.release()
    }
    expect((first.bitmap as ImageBitmap).close).toHaveBeenCalledOnce()
    expect((second.bitmap as ImageBitmap).close).toHaveBeenCalledOnce()
  })

  it('aborts after metadata parsing before allocating a URL or decoder', async () => {
    const controller = new AbortController()
    vi.mocked(parse).mockImplementationOnce(async () => { controller.abort(); return { Orientation: 6 } })
    await expect(decodePreview(file(), controller.signal, 'orientation-only')).rejects.toMatchObject({ name: 'AbortError' })
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(createImageBitmap).not.toHaveBeenCalled()
  })

  it('releases a late bitmap and URL when cancellation races with decoding', async () => {
    const controller = new AbortController()
    const small = { width: 1365, height: 2048, close: vi.fn() }
    vi.mocked(parse).mockResolvedValueOnce({ Orientation: 6 })
    vi.mocked(createImageBitmap).mockImplementationOnce(async () => { controller.abort(); return small as unknown as ImageBitmap })
    await expect(decodePreview(file(), controller.signal, 'orientation-only')).rejects.toMatchObject({ name: 'AbortError' })
    expect(small.close).toHaveBeenCalledOnce()
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:i-am-import')
  })
})
