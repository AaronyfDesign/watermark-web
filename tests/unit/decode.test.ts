import { File as NodeFile } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeOriginal, decodePreview, orientedDimensions, previewDimensions, validateImage } from '../../src/lib/image/decode'
import { readExif } from '../../src/lib/image/exif'
vi.mock('../../src/lib/image/exif', async (original) => ({ ...await original<object>(), readExif: vi.fn() }))
const file = () => new NodeFile([new Uint8Array([255, 216, 255, 0])], 'photo.jpg', { type: 'image/jpeg' }) as unknown as File
let width = 6000
let height = 4000
let failImage = false
const removed = vi.fn()
class MockImage {
  naturalWidth = width
  naturalHeight = height
  onload?: () => void
  onerror?: () => void
  set src(_url: string) { queueMicrotask(() => failImage ? this.onerror?.() : this.onload?.()) }
  removeAttribute = removed
}
const bitmap = (w: number, h: number) => ({ width: w, height: h, close: vi.fn() })
beforeEach(() => {
  width = 6000; height = 4000; failImage = false
  vi.stubGlobal('Image', MockImage)
  vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap(2048, 1365)))
  vi.stubGlobal('devicePixelRatio', 3)
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.mocked(readExif).mockResolvedValue({ exif: {} })
})
afterEach(() => vi.unstubAllGlobals())

describe('actual decoder and bounded preview', () => {
  it.each([1, 3, 6, 8])('keeps orientation %s in one native decoder coordinate space', async (orientation) => {
    const expected = orientedDimensions(6000, 4000, orientation)
    width = expected.width; height = expected.height
    vi.mocked(readExif).mockResolvedValue({ exif: { Orientation: orientation } })
    const small = previewDimensions(width, height)
    const decoded = bitmap(small.width, small.height)
    vi.mocked(createImageBitmap).mockResolvedValue(decoded as unknown as ImageBitmap)
    const photo = await decodePreview(file(), new AbortController().signal)
    expect(photo.original).toEqual(expected)
    expect(photo.preview).toEqual(small)
    expect(createImageBitmap).toHaveBeenCalledExactlyOnceWith(photo.file, { imageOrientation: 'from-image', resizeWidth: small.width, resizeHeight: small.height, resizeQuality: 'high' })
    expect(Math.max(photo.bitmap.width, photo.bitmap.height)).toBe(2048)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test')
    expect(decoded.close).not.toHaveBeenCalled()
    photo.release(); photo.release()
    expect(decoded.close).toHaveBeenCalledOnce()
  })
  it.each(['unavailable', 'rejects', 'ignores-resize'])('falls back to a small, already-oriented canvas when bitmap %s', async (mode) => {
    width = 4000; height = 6000
    const full = bitmap(4000, 6000)
    if (mode === 'unavailable') vi.stubGlobal('createImageBitmap', undefined)
    else if (mode === 'rejects') vi.mocked(createImageBitmap).mockRejectedValue(new Error('unsupported options'))
    else vi.mocked(createImageBitmap).mockResolvedValue(full as unknown as ImageBitmap)
    const context = { drawImage: vi.fn(), rotate: vi.fn(), transform: vi.fn() }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
    const photo = await decodePreview(file(), new AbortController().signal)
    expect(photo.decodePath).toBe('canvas-fallback')
    expect([photo.bitmap.width, photo.bitmap.height]).toEqual([1365, 2048])
    expect(context.drawImage).toHaveBeenCalledWith(expect.any(MockImage), 0, 0, 1365, 2048)
    expect(context.rotate).not.toHaveBeenCalled()
    expect(context.transform).not.toHaveBeenCalled()
    if (mode === 'ignores-resize') expect(full.close).toHaveBeenCalledOnce()
    photo.release()
    expect([photo.bitmap.width, photo.bitmap.height]).toEqual([0, 0])
  })
  it('rejects damaged image bytes even when extension, MIME and signature look supported', async () => {
    failImage = true
    await expect(decodePreview(file(), new AbortController().signal)).rejects.toThrow('图片解码失败')
    expect(createImageBitmap).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce()
  })
  it('closes late bitmaps after cancellation', async () => {
    const controller = new AbortController()
    const decoded = bitmap(2048, 1365)
    vi.mocked(createImageBitmap).mockImplementation(async () => { controller.abort(); return decoded as unknown as ImageBitmap })
    await expect(decodePreview(file(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(decoded.close).toHaveBeenCalledOnce()
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce()
  })
  it('does not upscale and rejects invalid sizes', () => {
    expect(previewDimensions(800, 600)).toEqual({ width: 800, height: 600 })
    expect(previewDimensions(1, 9000)).toEqual({ width: 1, height: 2048 })
    expect(() => previewDimensions(0, 10)).toThrow()
  })
  it.each([
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    new TextEncoder().encode('RIFF0000WEBP'),
    new Uint8Array([255, 216, 255]),
  ])('accepts supported signatures, not just MIME', async (bytes) => {
    await expect(validateImage(new NodeFile([bytes], 'wrong.extension') as unknown as File)).resolves.toBeUndefined()
  })
  it('rejects SVG/GIF/disguised and empty files', async () => {
    for (const bytes of ['<svg/>', 'GIF89a', 'not an image']) {
      await expect(validateImage(new NodeFile([bytes], 'fake.jpg', { type: 'image/jpeg' }) as unknown as File)).rejects.toMatchObject({
        message: '不支持的文件格式（仅支持 JPEG、PNG、WebP）。',
      })
    }
    await expect(validateImage(new NodeFile([], 'empty.jpg') as unknown as File)).rejects.toMatchObject({ message: '文件为空。' })
  })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((success, failure) => { resolve = success; reject = failure })
  return { promise, resolve, reject }
}

// Native decoder mocks expose already-oriented dimensions. Actual EXIF pixel
// rotation remains a browser test, not something jsdom can prove.
describe('decodeOriginal full-resolution ownership', () => {
  const images: OriginalImage[] = []
  let imageMode: 'load' | 'error' | 'pending'
  class OriginalImage {
    naturalWidth = width
    naturalHeight = height
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    decoding = ''
    currentSrc = ''
    set src(url: string) {
      this.currentSrc = url
      if (imageMode !== 'pending') queueMicrotask(() => imageMode === 'error' ? this.onerror?.() : this.onload?.())
    }
    removeAttribute = vi.fn((attribute: string) => { if (attribute === 'src') this.currentSrc = '' })
    constructor() { images.push(this) }
  }
  beforeEach(() => {
    images.length = 0
    imageMode = 'load'
    vi.stubGlobal('Image', OriginalImage)
    vi.spyOn(document, 'createElement')
  })
  afterEach(() => {
    expect(document.createElement).not.toHaveBeenCalledWith('canvas')
    expect(readExif).not.toHaveBeenCalled()
    for (const image of images) {
      expect(image.currentSrc).toBe('')
      expect(image.onload).toBeNull()
      expect(image.onerror).toBeNull()
    }
  })

  it.each([
    { orientation: 1, width: 6000, height: 4000 },
    { orientation: 3, width: 6000, height: 4000 },
    { orientation: 6, width: 4000, height: 6000 },
    { orientation: 8, width: 4000, height: 6000 },
  ])('keeps native orientation $orientation exactly once without any resize options', async (expected) => {
    const originalFile = file()
    const full = bitmap(expected.width, expected.height)
    vi.mocked(createImageBitmap).mockResolvedValue(full as unknown as ImageBitmap)
    vi.mocked(readExif).mockResolvedValue({ exif: { Orientation: expected.orientation } })
    const photo = await decodeOriginal(originalFile, new AbortController().signal)
    expect(createImageBitmap).toHaveBeenCalledExactlyOnceWith(originalFile, { imageOrientation: 'from-image' })
    expect(photo.bitmap).toBe(full)
    expect(photo.dimensions).toEqual({ width: expected.width, height: expected.height })
    expect(Math.max(photo.dimensions.width, photo.dimensions.height)).toBe(6000)
    expect(images).toHaveLength(0)
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(full.close).not.toHaveBeenCalled()
    photo.release(); photo.release()
    expect(full.close).toHaveBeenCalledOnce()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })

  it('re-decodes the same File instead of returning or closing its preview bitmap', async () => {
    const originalFile = file()
    const small = bitmap(2048, 1365)
    const full = bitmap(6000, 4000)
    vi.mocked(createImageBitmap)
      .mockResolvedValueOnce(small as unknown as ImageBitmap)
      .mockResolvedValueOnce(full as unknown as ImageBitmap)
    const preview = await decodePreview(originalFile, new AbortController().signal)
    vi.mocked(readExif).mockClear()
    const original = await decodeOriginal(originalFile, new AbortController().signal)
    expect(createImageBitmap).toHaveBeenCalledTimes(2)
    expect(createImageBitmap).toHaveBeenNthCalledWith(1, originalFile, {
      imageOrientation: 'from-image', resizeWidth: 2048, resizeHeight: 1365, resizeQuality: 'high',
    })
    expect(createImageBitmap).toHaveBeenNthCalledWith(2, originalFile, { imageOrientation: 'from-image' })
    expect(original.bitmap).toBe(full)
    expect(original.bitmap).not.toBe(preview.bitmap)
    expect(original.dimensions).toEqual({ width: 6000, height: 4000 })
    expect(preview.preview).toEqual({ width: 2048, height: 1365 })
    expect(small.close).not.toHaveBeenCalled()
    original.release(); original.release()
    expect(full.close).toHaveBeenCalledOnce()
    expect(small.close).not.toHaveBeenCalled()
    preview.release()
    expect(small.close).toHaveBeenCalledOnce()
  })

  describe.each(['unavailable', 'rejects', 'throws'] as const)('HTML fallback when createImageBitmap %s', (mode) => {
    beforeEach(() => {
      if (mode === 'unavailable') vi.stubGlobal('createImageBitmap', undefined)
      else if (mode === 'rejects') vi.mocked(createImageBitmap).mockRejectedValue(new Error('options unsupported'))
      else vi.mocked(createImageBitmap).mockImplementation(() => { throw new Error('bitmap unavailable') })
    })
    it.each([
      { orientation: 1, width: 6000, height: 4000 },
      { orientation: 3, width: 6000, height: 4000 },
      { orientation: 6, width: 4000, height: 6000 },
      { orientation: 8, width: 4000, height: 6000 },
    ])('retains native orientation $orientation and its source URL until explicit release', async (expected) => {
      width = expected.width; height = expected.height
      vi.mocked(readExif).mockResolvedValue({ exif: { Orientation: expected.orientation } })
      const originalFile = file()
      const controller = new AbortController()
      const add = vi.spyOn(controller.signal, 'addEventListener')
      const remove = vi.spyOn(controller.signal, 'removeEventListener')
      const photo = await decodeOriginal(originalFile, controller.signal)
      const image = images[0]!
      expect(images).toHaveLength(1)
      expect(photo.bitmap).toBe(image)
      expect(photo.dimensions).toEqual({ width: expected.width, height: expected.height })
      expect(image.decoding).toBe('async')
      expect(image.currentSrc).toBe('blob:test')
      expect(URL.createObjectURL).toHaveBeenCalledExactlyOnceWith(originalFile)
      expect(URL.revokeObjectURL).not.toHaveBeenCalled()
      expect(image.removeAttribute).not.toHaveBeenCalled()
      expect(image.onload).toBeNull()
      expect(image.onerror).toBeNull()
      expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]![1])
      if (mode !== 'unavailable') expect(createImageBitmap).toHaveBeenCalledExactlyOnceWith(originalFile, { imageOrientation: 'from-image' })
      photo.release(); photo.release()
      expect(image.removeAttribute).toHaveBeenCalledExactlyOnceWith('src')
      expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:test')
    })
  })

  it('cleans the fallback URL and listeners when the image decoder reports damage', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    imageMode = 'error'
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    await expect(decodeOriginal(file(), controller.signal)).rejects.toThrow('图片解码失败')
    expect(images[0]!.removeAttribute).toHaveBeenCalledExactlyOnceWith('src')
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:test')
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]![1])
  })

  it('does no native decoding or URL allocation if already cancelled', async () => {
    const controller = new AbortController()
    const reason = new DOMException('already cancelled', 'AbortError')
    controller.abort(reason)
    await expect(decodeOriginal(file(), controller.signal)).rejects.toBe(reason)
    expect(createImageBitmap).not.toHaveBeenCalled()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    expect(images).toHaveLength(0)
  })

  it.each(['resolve', 'reject'] as const)('closes any late bitmap and never falls back when cancelled decode later %s', async (outcome) => {
    const pending = deferred<ImageBitmap>()
    const full = bitmap(6000, 4000)
    const controller = new AbortController()
    const reason = new DOMException('cancel native decode', 'AbortError')
    vi.mocked(createImageBitmap).mockReturnValue(pending.promise)
    const result = decodeOriginal(file(), controller.signal)
    const rejected = expect(result).rejects.toBe(reason)
    controller.abort(reason)
    if (outcome === 'resolve') pending.resolve(full as unknown as ImageBitmap)
    else pending.reject(new Error('late bitmap rejection'))
    await rejected
    expect(full.close).toHaveBeenCalledTimes(outcome === 'resolve' ? 1 : 0)
    expect(images).toHaveLength(0)
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })

  it('cancels a pending fallback promptly and ignores its late onload after releasing the URL', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    imageMode = 'pending'
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const result = decodeOriginal(file(), controller.signal)
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    const image = images[0]!
    const lateLoad = image.onload!
    controller.abort()
    await rejected
    expect(image.removeAttribute).toHaveBeenCalledExactlyOnceWith('src')
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:test')
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]![1])
    lateLoad()
    await Promise.resolve()
    expect(image.currentSrc).toBe('')
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce()
  })

  it('releases the image and URL when abort races with a successful fallback onload', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    imageMode = 'pending'
    const controller = new AbortController()
    const reason = new DOMException('cancel after onload', 'AbortError')
    const result = decodeOriginal(file(), controller.signal)
    const rejected = expect(result).rejects.toBe(reason)
    const image = images[0]!
    image.onload!()
    controller.abort(reason)
    await rejected
    expect(image.removeAttribute).toHaveBeenCalledExactlyOnceWith('src')
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:test')
  })

  it('leaves a transferred fallback image owned by the caller after a later abort', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    const controller = new AbortController()
    const photo = await decodeOriginal(file(), controller.signal)
    controller.abort()
    expect(images[0]!.currentSrc).toBe('blob:test')
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    photo.release(); photo.release()
    expect(images[0]!.removeAttribute).toHaveBeenCalledExactlyOnceWith('src')
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:test')
  })

  it('keeps a completed bitmap caller-owned after abort and closes it exactly once on release', async () => {
    const full = bitmap(6000, 4000)
    vi.mocked(createImageBitmap).mockResolvedValue(full as unknown as ImageBitmap)
    const controller = new AbortController()
    const photo = await decodeOriginal(file(), controller.signal)
    controller.abort()
    expect(full.close).not.toHaveBeenCalled()
    photo.release(); photo.release()
    expect(full.close).toHaveBeenCalledOnce()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })
})
