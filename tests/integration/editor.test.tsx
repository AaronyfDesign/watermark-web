import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorPage } from '../../src/pages/EditorPage'
import { PhotoPreview } from '../../src/components/PhotoPreview'
import { decodePreview } from '../../src/lib/image/decode'
import type { LoadedPhoto } from '../../src/lib/image/decode'
import { renderPreview } from '../../src/lib/image/preview'
import { EXIF_MANAGED_FIELDS, formatExif } from '../../src/lib/image/exif'
import { downloadExport, renderExport } from '../../src/lib/image/export'
import type { PreviewTimings } from '../../src/lib/image/preview'
import { extractPhotoPalette } from '../../src/lib/palette/photo-palette'
import type { PaletteCount } from '../../src/lib/palette/extractor'
import type { PhotoPaletteResult } from '../../src/lib/palette/photo-palette'
import { usePhotoPalette } from '../../src/lib/palette/use-palette'
import { poetryOfNatureStyle as style } from '../../src/styles/poetry-of-nature/definition'
import { testStyle } from '../fixtures/test-style'
import { collectUiMicrocopyViolations, uiMicrocopyRules } from '../assertions/ui-microcopy'
import type { WatermarkStyleDefinition } from '../../src/styles/types'
vi.mock('../../src/lib/image/decode', () => ({ decodePreview: vi.fn() }))
vi.mock('../../src/lib/image/preview', () => ({ renderPreview: vi.fn() }))
vi.mock('../../src/lib/image/export', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/lib/image/export')>(),
  renderExport: vi.fn(), downloadExport: vi.fn(),
}))
vi.mock('../../src/lib/palette/photo-palette', () => ({ extractPhotoPalette: vi.fn() }))
const colors = Object.freeze(['#123456', '#345678', '#56789a', '#789abc', '#9abcde'])
const exifValues = Object.freeze({
  photographedAt: '2026.12.02 09:30:05', equipment: 'NIKON Z 8',
  focalLength: '61mm', aperture: 'f/5.0', shutterSpeed: '1/50', iso: 'ISO5000',
})
const emptyExif = { photographedAt: '', equipment: '', focalLength: '', aperture: '', shutterSpeed: '', iso: '' }
const editedExif = Object.freeze({
  photographedAt: '2026.11.30 18:20:45', equipment: 'Canon EOS R5',
  focalLength: '35mm', aperture: 'f/2.8', shutterSpeed: '1/125', iso: 'ISO400',
})
const exifLabels = { photographedAt: '拍摄时间', equipment: '器材名称', focalLength: '焦距', aperture: '光圈', shutterSpeed: '快门', iso: 'ISO' }

function expectExifInputs(values: typeof emptyExif) {
  for (const key of EXIF_MANAGED_FIELDS) {
    const input = screen.getByRole('textbox', { name: exifLabels[key] }) as HTMLInputElement
    expect(input).toHaveAttribute('id', `editor-text-${key}`)
    expect(input.closest('label')).toHaveAttribute('for', input.id)
    expect(input).toHaveValue(values[key])
    expect(input.readOnly).toBe(false)
    expect(input).not.toHaveAttribute('readonly')
    expect(input).toBeEnabled()
    expect(input).not.toHaveAttribute('aria-describedby')
    expect(input).not.toHaveAccessibleDescription()
    expect(document.getElementById(`${input.id}-description`)).not.toBeInTheDocument()
    expect(input).toHaveAttribute('placeholder', '未记录')
  }
}
async function editExifInputs(user: ReturnType<typeof userEvent.setup>, values: typeof emptyExif) {
  for (const key of EXIF_MANAGED_FIELDS) {
    const input = screen.getByRole('textbox', { name: exifLabels[key] }) as HTMLInputElement
    const clearing = user.clear(input)
    await vi.advanceTimersByTimeAsync(0)
    await clearing
    expect(input).toHaveValue('')
    if (values[key]) {
      const typing = user.type(input, values[key])
      await vi.advanceTimersByTimeAsync(0)
      await typing
    }
    expect(input).toHaveValue(values[key])
    expect(input).toHaveFocus()
    input.select()
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(values[key].length)
    if (values[key]) {
      const copying = user.copy()
      await vi.advanceTimersByTimeAsync(0)
      expect((await copying)?.getData('text/plain')).toBe(values[key])
    }
  }
}
function paletteResult(palette: readonly string[] = colors, mode: PhotoPaletteResult['mode'] = 'worker'): PhotoPaletteResult {
  return { colors: palette, clusters: palette.map((color) => ({ color, population: 10, proportion: 1 / palette.length })), mode, sample: { width: 96, height: 64 }, computeMs: 2.5, totalMs: 12.5 }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((success, failure) => { resolve = success; reject = failure })
  return { promise, resolve, reject }
}
function paletteStatus(): HTMLElement {
  const status = document.getElementById('palette-status')
  if (!status) throw new Error('Palette status element is missing')
  return status
}
function expectNoHints() { expect(collectUiMicrocopyViolations(document, uiMicrocopyRules)).toEqual([]) }
function expectPaletteMessage(message: string | null) {
  const settings = paletteStatus()
  expect(settings.tagName).toBe('DIV')
  expect(settings).toHaveClass('palette-settings')
  expect(settings).not.toHaveAttribute('role')
  expect(settings.querySelector('select')).toBe(screen.getByRole('combobox', { name: '主色块数量' }))
  const messages = settings.querySelectorAll('p[role="status"]')
  expect(messages).toHaveLength(message === null ? 0 : 1)
  if (message !== null) {
    expect(messages[0]).toBeVisible()
    expect(messages[0]).toHaveAttribute('aria-live', 'polite')
    expect(messages[0]).toHaveAttribute('aria-atomic', 'true')
    expect(messages[0]!.textContent).toBe(message)
  } else {
    expect(settings.querySelector('p')).not.toBeInTheDocument()
    const copy = settings.cloneNode(true) as HTMLElement
    for (const control of copy.querySelectorAll('label, select')) control.remove()
    expect(copy.textContent?.trim()).toBe('')
  }
  expectNoHints()
}
async function dropPhoto(image: LoadedPhoto) {
  await act(async () => {
    fireEvent.drop(screen.getByRole('region', { name: '照片上传区域' }), { dataTransfer: { files: [image.file] } })
  })
  expectNoHints()
}
const frames = new Map<number, FrameRequestCallback>()
const timings: PreviewTimings = { drawMs: 7, commitMs: 2, fontMs: 3 }
const imageDecode = vi.fn()
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
let frameId = 0
let photoId = 0
let canvasContexts: Map<HTMLCanvasElement, CanvasRenderingContext2D>
function previewCanvas(): HTMLCanvasElement {
  const canvas = screen.getByRole('img', { name: '当前照片的水印编辑预览' })
  expect(canvas).toBeInstanceOf(HTMLCanvasElement)
  return canvas as HTMLCanvasElement
}
const commitPreview: typeof renderPreview = async (image, definition, _content, signal, _palette, target) => {
  signal.throwIfAborted()
  const layout = definition.computeLayout(image.preview.width, image.preview.height)
  target.width = layout.canvas.width
  target.height = layout.canvas.height
  return timings
}
function photo(name = 'one.jpg'): LoadedPhoto {
  return { file: new File(['photo'], name, { type: 'image/jpeg' }), bitmap: {} as ImageBitmap, original: { width: 6000, height: 4000 }, preview: { width: 2048, height: 1365 }, orientation: 1, metadata: {}, decodeMs: ++photoId, decodePath: 'bitmap-resize', release: vi.fn() }
}
async function frame() {
  await act(async () => { const jobs = [...frames.values()]; frames.clear(); for (const job of jobs) job(0) })
  expectNoHints()
}
async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}
beforeEach(() => {
  // Keep the production deadline active, but never let wall-clock time race manual frames.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  frames.clear()
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => frames.delete(id)))
  vi.stubGlobal('Image', vi.fn(class { decode = imageDecode }))
  vi.stubGlobal('createImageBitmap', vi.fn())
  vi.stubGlobal('OffscreenCanvas', undefined)
  vi.spyOn(URL, 'createObjectURL')
  vi.spyOn(URL, 'revokeObjectURL')
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
  canvasContexts = new Map()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let context = canvasContexts.get(this)
    if (!context) {
      context = { canvas: this, drawImage: vi.fn(), globalCompositeOperation: 'source-over' } as unknown as CanvasRenderingContext2D
      canvasContexts.set(this, context)
    }
    return context
  })
  Object.defineProperty(document, 'fonts', { configurable: true, value: {
    load: vi.fn().mockResolvedValue([{ family: 'Inter' }]), ready: Promise.resolve(),
  } })
  vi.mocked(decodePreview).mockReset()
  vi.mocked(renderPreview).mockReset().mockImplementation(commitPreview)
  vi.mocked(renderExport).mockReset().mockImplementation(async ({ style, original, options }) => ({
    blob: new Blob(['export'], { type: options.format }), layout: style.computeLayout(original.width, original.height),
    format: options.format, path: 'html-canvas', elapsedMs: 20,
  }))
  vi.mocked(downloadExport).mockReset().mockResolvedValue(undefined)
  vi.mocked(extractPhotoPalette).mockReset().mockImplementation(async (_photo: LoadedPhoto, count: PaletteCount) => paletteResult(colors.slice(0, count)))
})
afterEach(() => {
  cleanup()
  expect(Image).not.toHaveBeenCalled()
  expect(imageDecode).not.toHaveBeenCalled()
  expect(createImageBitmap).not.toHaveBeenCalled()
  expect(HTMLCanvasElement.prototype.toBlob).not.toHaveBeenCalled()
  expect(URL.createObjectURL).not.toHaveBeenCalled()
  expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  for (const canvas of canvasContexts.keys()) expect([canvas.width, canvas.height]).toEqual([0, 0])
  expect(vi.getTimerCount()).toBe(0)
  expect(frames.size).toBe(0)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
  else Reflect.deleteProperty(document, 'fonts')
})

describe('real editor wiring and scheduled previews', () => {
  it('retains the import status and real photo data without instructional tails', async () => {
    const image = photo('business-data.jpg')
    const pending = deferred<LoadedPhoto>()
    vi.mocked(decodePreview).mockReturnValueOnce(pending.promise)
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await dropPhoto(image)
    expect(screen.getByRole('status').textContent).toBe('正在读取照片…')
    expect(screen.getByRole('status')).toBeVisible()
    expect(screen.getByRole('button', { name: '选择照片' })).toBeEnabled()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    await act(async () => pending.resolve(image))
    await frame()
    const info = document.querySelector('.photo-info')
    expect(info).toBeVisible()
    expect(info).toHaveTextContent(image.file.name)
    expect(info).toHaveTextContent('6000 × 4000')
    expect(info).toHaveTextContent('2048 × 1365')
    expect(info).toHaveAttribute('data-decode-ms', image.decodeMs.toFixed(1))
    expect(info).toHaveAttribute('data-decode-path', image.decodePath)
    const replace = screen.getByRole('button', { name: '更换照片' })
    expect(replace).toBeEnabled()
    expect(replace.closest('.photo-toolbar')).toBeInTheDocument()
    expect(document.querySelector('.upload-placeholder')).not.toBeInTheDocument()
    expectPaletteMessage('已提取 5 个主色')
  })

  it('keeps the choose-photo button and keyboard focus through loading, failure and first successful import', async () => {
    const image = photo()
    const pending = deferred<LoadedPhoto>()
    vi.mocked(decodePreview).mockRejectedValueOnce(new Error('图片解码失败')).mockReturnValueOnce(pending.promise)
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    const choose = screen.getByRole('button', { name: '选择照片' })
    choose.focus()
    await dropPhoto(image)
    expect(screen.getByRole('alert')).toHaveTextContent('图片解码失败')
    expect(choose).toHaveFocus()
    await dropPhoto(image)
    expect(choose).toHaveFocus()
    expect(screen.getByRole('button', { name: '选择照片' })).toBe(choose)
    await act(async () => pending.resolve(image))
    await frame()
    expect(screen.getByRole('button', { name: '更换照片' })).toBe(choose)
    expect(choose).toHaveFocus()
  })

  it('preserves business values matching deleted copy through import, title editing and export without false positives', async () => {
    const image = { ...photo('请更换照片.jpg'), metadata: { equipment: '来自 EXIF，暂不可修改' } }
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await dropPhoto(image)
    await frame()
    expect(screen.getByText('请更换照片.jpg')).toBeVisible()
    expectExifInputs({ ...emptyExif, equipment: image.metadata.equipment })
    const title = screen.getByRole('textbox', { name: '标题' })
    fireEvent.change(title, { target: { value: '请刷新后重试' } })
    await frame()
    expect(title).toHaveValue('请刷新后重试')
    const content = vi.mocked(renderPreview).mock.calls.at(-1)![2]
    expect(content).toMatchObject({ title: '请刷新后重试', equipment: image.metadata.equipment })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '导出并下载' })) })
    expect(vi.mocked(renderExport).mock.calls[0]![0].content).toBe(content)
    expect(screen.getByText(/已生成并发起下载/)).toHaveTextContent('请更换照片-poetry-of-nature-100pct.jpg')
    expectNoHints()
    expect(decodePreview).toHaveBeenCalledOnce()
    expect(extractPhotoPalette).toHaveBeenCalledOnce()
  })

  it.each([false, true])('autofills and edits all six EXIF fields and the title, shares preview/export content and releases replacement resources (new EXIF present: %s)', async (replacementHasExif) => {
    const metadata = Object.freeze(formatExif({ DateTimeOriginal: '2026:12:02 09:30:05', Make: 'NIKON CORPORATION', Model: 'NIKON Z 8', FocalLength: 61, FNumber: 5, ExposureTime: 0.02, ISO: 5000 }))
    expect(metadata).toEqual(exifValues)
    const first = { ...photo(), metadata }
    const replacementExif = { photographedAt: '2025.01.02 03:04:05', equipment: 'FUJIFILM X-T5', focalLength: '23mm', aperture: 'f/4.0', shutterSpeed: '1/250', iso: 'ISO800' }
    const second = { ...photo('two.jpg'), metadata: Object.freeze({
      ...(replacementHasExif ? formatExif({ DateTimeOriginal: '2025:01:02 03:04:05', Make: 'FUJIFILM', Model: 'X-T5', FocalLength: 23, FNumber: 4, ExposureTime: 1 / 250, ISO: 800 }) : {}),
      title: 'EXIF must not replace the default title',
    }) }
    const replacementValues = replacementHasExif ? replacementExif : emptyExif
    expect(second.metadata).toEqual({ ...(replacementHasExif ? replacementExif : {}), title: 'EXIF must not replace the default title' })
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const view = render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    const firstUpload = user.upload(screen.getByLabelText('选择本地照片'), first.file)
    // Drain userEvent/RTL's zero-delay tasks without advancing the preview deadline.
    await vi.advanceTimersByTimeAsync(0)
    await firstUpload
    await act(async () => {})
    expect(screen.getByLabelText('标题')).toBeInTheDocument()
    await frame()
    const oldCanvas = previewCanvas()
    const oldSequence = Number(oldCanvas.dataset.renderSequence)
    const oldRevision = oldCanvas.dataset.revision
    const originalContent = vi.mocked(renderPreview).mock.calls[0]![2]
    expect(originalContent).toEqual({ ...style.defaultContent, ...exifValues })
    expectExifInputs(exifValues)
    await editExifInputs(user, editedExif)
    expectExifInputs(editedExif)
    expect(originalContent).toEqual({ ...style.defaultContent, ...exifValues })
    expect(first.metadata).toBe(metadata)
    expect(metadata).toEqual(exifValues)
    expect(frames.size).toBe(1)
    expect(renderPreview).toHaveBeenCalledOnce()
    expect(oldCanvas).toHaveAttribute('data-revision', oldRevision)
    expect(oldCanvas).toHaveAttribute('data-render-sequence', String(oldSequence))
    const title = screen.getByRole('textbox', { name: '标题' })
    expect(title).not.toHaveAttribute('readonly')
    expect(title).toBeEnabled()
    expect(title).toHaveAttribute('id', 'editor-text-title')
    expect(title).toHaveAttribute('placeholder', 'POETRY OF NATURE')
    expect(title).not.toHaveAttribute('aria-describedby')
    expect(screen.getByRole('heading', { level: 2, name: '照片设置' })).toBeVisible()
    expect(screen.getByRole('heading', { level: 2, name: '导出设置' })).toBeVisible()
    fireEvent.change(title, { target: { value: 'Poetry of winter' } })
    const typing = user.type(title, '!')
    await vi.advanceTimersByTimeAsync(0)
    await typing
    expect(title).toHaveValue('Poetry of winter!')
    expect(frames.size).toBe(1)
    expect(renderPreview).toHaveBeenCalledTimes(1)
    await frame()
    expect(decodePreview).toHaveBeenCalledOnce()
    expect(decodePreview).toHaveBeenCalledExactlyOnceWith(first.file, expect.any(AbortSignal))
    expect(vi.mocked(decodePreview).mock.calls[0]).toHaveLength(2)
    expect(extractPhotoPalette).toHaveBeenCalledExactlyOnceWith(first, 5, expect.any(AbortSignal))
    expect(renderPreview).toHaveBeenCalledTimes(2)
    expect(vi.mocked(renderPreview).mock.calls[1]![0]).toBe(first)
    const editedContent = vi.mocked(renderPreview).mock.calls[1]![2]
    expect(editedContent).not.toBe(originalContent)
    expect(editedContent).toEqual({ ...style.defaultContent, ...editedExif, title: 'Poetry of winter!' })
    expectExifInputs(editedExif)
    expect(vi.mocked(renderPreview).mock.calls[1]![4]).toEqual(colors)
    expect(previewCanvas()).toBe(oldCanvas)
    expect(Number(oldCanvas.dataset.renderSequence)).toBe(oldSequence + 1)
    const textEdits = EXIF_MANAGED_FIELDS.reduce((total, key) => total + 1 + editedExif[key].length, 2)
    expect(oldCanvas).toHaveAttribute('data-revision', String(Number(oldRevision) + textEdits))
    const exportButton = screen.getByRole('button', { name: '导出并下载' })
    expect(exportButton).toBeEnabled()
    const exporting = user.click(exportButton)
    await vi.advanceTimersByTimeAsync(0)
    await exporting
    await act(async () => {})
    expect(renderExport).toHaveBeenCalledOnce()
    const [exportRequest, exportSignal] = vi.mocked(renderExport).mock.calls[0]!
    expect(exportRequest.content).toBe(editedContent)
    expect(exportRequest.content).toEqual({ ...style.defaultContent, ...editedExif, title: 'Poetry of winter!' })
    expect(first.metadata).toEqual(exifValues)
    expect(exportRequest.file).toBe(first.file)
    expect(exportRequest.style).toBe(style)
    expect(exportRequest.palette).toBe(vi.mocked(renderPreview).mock.calls[1]![4])
    expect(exportSignal.aborted).toBe(false)
    const exported = await vi.mocked(renderExport).mock.results[0]!.value
    expect(downloadExport).toHaveBeenCalledExactlyOnceWith(exported.blob, 'one-poetry-of-nature-100pct.jpg', exportSignal)
    expect(screen.getByText(/已生成并发起下载/)).toBeVisible()
    expect(decodePreview).toHaveBeenCalledOnce()
    expect(extractPhotoPalette).toHaveBeenCalledOnce()
    expect(renderPreview).toHaveBeenCalledTimes(2)
    const secondUpload = user.upload(screen.getByLabelText('选择本地照片'), second.file)
    await vi.advanceTimersByTimeAsync(0)
    await secondUpload
    await act(async () => {})
    expect(first.release).toHaveBeenCalledOnce()
    expect(screen.getByLabelText('标题')).toHaveValue('POETRY OF NATURE')
    expectExifInputs(replacementValues)
    expect(extractPhotoPalette).toHaveBeenCalledTimes(2)
    expect(extractPhotoPalette).toHaveBeenLastCalledWith(second, 5, expect.any(AbortSignal))
    const nextCanvas = previewCanvas()
    expect(nextCanvas).not.toBe(oldCanvas)
    expect(oldCanvas).not.toBeInTheDocument()
    expect([oldCanvas.width, oldCanvas.height]).toEqual([0, 0])
    expect([nextCanvas.width, nextCanvas.height]).toEqual([0, 0])
    expect(nextCanvas).not.toHaveAttribute('data-render-sequence')
    await frame()
    expect(Number(nextCanvas.dataset.renderSequence)).toBe(oldSequence + 2)
    expect(vi.mocked(renderPreview).mock.calls[1]![5]).toBe(oldCanvas)
    expect(vi.mocked(renderPreview).mock.calls[2]![5]).toBe(nextCanvas)
    expect(vi.mocked(renderPreview).mock.calls[2]![2]).toEqual({ ...style.defaultContent, ...replacementValues })
    expect(editedContent).toEqual({ ...style.defaultContent, ...editedExif, title: 'Poetry of winter!' })
    expect(first.metadata).toEqual(exifValues)
    expect([nextCanvas.width, nextCanvas.height]).toEqual([2170, 2147])
    expect(nextCanvas).toBeVisible()
    view.unmount()
    expect(second.release).toHaveBeenCalledOnce()
    expect([nextCanvas.width, nextCanvas.height]).toEqual([0, 0])
    expect(vi.mocked(renderPreview).mock.calls.every((call) => call[3].aborted)).toBe(true)
  })
  it('starts missing EXIF empty despite forged defaults and passes all six manually entered fields to preview/export', async () => {
    const image = { ...photo('no-exif.png'), metadata: Object.freeze({}) }
    const custom = { ...style, defaultContent: Object.freeze({ ...style.defaultContent, ...exifValues }) }
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    render(<MemoryRouter><EditorPage style={custom} /></MemoryRouter>)
    for (const value of Object.values(exifValues)) expect(screen.queryByText(value, { exact: true })).not.toBeInTheDocument()
    await dropPhoto(image)
    await frame()
    expectExifInputs(emptyExif)
    const originalContent = vi.mocked(renderPreview).mock.calls[0]![2]
    expect(originalContent).toEqual({ ...style.defaultContent, ...emptyExif })
    await editExifInputs(user, editedExif)
    expectExifInputs(editedExif)
    expect(frames.size).toBe(1)
    expect(renderPreview).toHaveBeenCalledOnce()
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: 'No EXIF title' } })
    await frame()
    const content = vi.mocked(renderPreview).mock.calls.at(-1)![2]
    expect(content).not.toBe(originalContent)
    expect(content).toEqual({ ...style.defaultContent, ...editedExif, title: 'No EXIF title' })
    expect(originalContent).toEqual({ ...style.defaultContent, ...emptyExif })
    expect(image.metadata).toEqual({})
    expectExifInputs(editedExif)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '导出并下载' })) })
    expect(renderExport).toHaveBeenCalledOnce()
    expect(vi.mocked(renderExport).mock.calls[0]![0].content).toBe(content)
    expect(vi.mocked(renderExport).mock.calls[0]![0].content).toEqual({ ...style.defaultContent, ...editedExif, title: 'No EXIF title' })
    expect(vi.mocked(renderExport).mock.calls[0]![0].file).toBe(image.file)
    expect(downloadExport).toHaveBeenCalledOnce()
    expect(image.metadata).toEqual({})
    expect(custom.defaultContent).toEqual({ ...style.defaultContent, ...exifValues })
    expect(decodePreview).toHaveBeenCalledOnce()
    expect(extractPhotoPalette).toHaveBeenCalledOnce()
    expect(renderPreview).toHaveBeenCalledTimes(2)
  })
  it('routes drop through the same decoder and preserves the edited six fields and good preview after a bad file', async () => {
    const first = { ...photo(), metadata: exifValues }
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockRejectedValueOnce(new Error('图片解码失败：文件损坏'))
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    const drop = screen.getByRole('region', { name: '照片上传区域' })
    await dropPhoto(first)
    expect(screen.getByLabelText('标题')).toBeInTheDocument()
    // Palette completion replaces the pending preview frame; flush only after it settles.
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'ready')
    expectExifInputs(exifValues)
    for (const key of EXIF_MANAGED_FIELDS) fireEvent.change(screen.getByRole('textbox', { name: exifLabels[key] }), { target: { value: editedExif[key] } })
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: 'Keep my edited photo' } })
    await frame()
    const goodPreview = previewCanvas()
    expect(goodPreview).toBeVisible()
    const goodSequence = goodPreview.getAttribute('data-render-sequence')
    const goodContent = vi.mocked(renderPreview).mock.calls.at(-1)![2]
    expect(goodContent).toEqual({ ...style.defaultContent, ...editedExif, title: 'Keep my edited photo' })
    expectExifInputs(editedExif)
    await act(async () => {
      fireEvent.drop(drop, { dataTransfer: { files: [new File(['bad'], 'bad.jpg')] } })
    })
    expect(screen.getByRole('alert').textContent).toBe('图片解码失败：文件损坏')
    expectNoHints()
    expect(previewCanvas()).toBeVisible()
    expect(previewCanvas()).toBe(goodPreview)
    expect(previewCanvas()).toHaveAttribute('data-render-sequence', goodSequence)
    expect([previewCanvas().width, previewCanvas().height]).toEqual([2170, 2147])
    expect(first.release).not.toHaveBeenCalled()
    expect(renderPreview).toHaveBeenCalledOnce()
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![2]).toBe(goodContent)
    expectExifInputs(editedExif)
    expect(screen.getByLabelText('标题')).toHaveValue('Keep my edited photo')
    expect(first.metadata).toEqual(exifValues)
    expect(decodePreview).toHaveBeenCalledTimes(2)
    expect(extractPhotoPalette).toHaveBeenCalledOnce()
    fireEvent.drop(drop, { dataTransfer: { files: [first.file, first.file] } })
    expect(screen.getByRole('alert')).toHaveTextContent('一次选择一张')
  })
  it('does not expose empty controls on failed first upload', async () => {
    vi.mocked(decodePreview).mockRejectedValue(new Error('不支持的文件格式'))
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await act(async () => {
      fireEvent.drop(screen.getByRole('region', { name: '照片上传区域' }), { dataTransfer: { files: [new File(['x'], 'x.svg')] } })
    })
    expect(screen.getByRole('alert').textContent).toBe('不支持的文件格式')
    expectNoHints()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('img', { name: '当前照片的水印编辑预览' })).not.toBeInTheDocument()
  })
  it('discards late preview metrics after a newer edit', async () => {
    let finish!: (result: PreviewTimings) => void
    vi.mocked(renderPreview).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const image = photo()
    const view = render(<PhotoPreview photo={image} style={style} content={style.defaultContent} revision={1} palette={colors} />)
    await frame()
    view.rerender(<PhotoPreview photo={image} style={style} content={{ ...style.defaultContent, title: 'new' }} revision={2} palette={colors} />)
    await frame()
    expect(previewCanvas()).toHaveAttribute('data-revision', '2')
    const sequence = previewCanvas().dataset.renderSequence
    expect(vi.mocked(renderPreview).mock.calls[0]![3].aborted).toBe(true)
    await act(async () => finish({ drawMs: 999, commitMs: 999, fontMs: 999 }))
    expect(previewCanvas()).toHaveAttribute('data-revision', '2')
    expect(previewCanvas()).toHaveAttribute('data-render-sequence', sequence)
    expect(previewCanvas()).toHaveAttribute('data-draw-ms', '7.0')
  })
  it('redraws when only palette changes and commits its colors with a new sequence on the same canvas', async () => {
    const image = photo()
    const view = render(<PhotoPreview photo={image} style={style} content={style.defaultContent} revision={1} palette={colors} />)
    await frame()
    const oldCanvas = previewCanvas()
    const oldSequence = Number(oldCanvas.dataset.renderSequence)
    const nextColors = colors.slice(0, 4)
    view.rerender(<PhotoPreview photo={image} style={style} content={style.defaultContent} revision={1} palette={nextColors} />)
    expect(frames.size).toBe(1)
    await frame()
    expect(renderPreview).toHaveBeenCalledTimes(2)
    expect(vi.mocked(renderPreview).mock.calls[1]![4]).toBe(nextColors)
    expect(previewCanvas()).toHaveAttribute('data-palette-colors', JSON.stringify(nextColors))
    expect(previewCanvas()).toHaveAttribute('data-revision', '1')
    expect(previewCanvas()).toBe(oldCanvas)
    expect(Number(oldCanvas.dataset.renderSequence)).toBe(oldSequence + 1)
    expect(extractPhotoPalette).not.toHaveBeenCalled()
  })
  it('shows font failures explicitly and does not publish a fake successful preview', async () => {
    vi.mocked(renderPreview).mockRejectedValueOnce(new Error('Inter Light / Regular 字体加载失败，已停止绘制预览'))
    render(<PhotoPreview photo={photo()} style={style} content={style.defaultContent} revision={1} palette={colors} />)
    await frame()
    expect(screen.getByRole('alert').textContent).toBe('Inter Light / Regular 字体加载失败，已停止绘制预览')
    expectNoHints()
    expect([previewCanvas().width, previewCanvas().height]).toEqual([0, 0])
    expect(previewCanvas()).not.toHaveAttribute('data-revision')
    expect(previewCanvas()).not.toHaveAttribute('data-render-sequence')
    expect(screen.getByRole('figure', { name: '照片编辑预览' })).toHaveAttribute('aria-busy', 'false')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })
})

describe('direct canvas commits and lifecycle', () => {
  async function useActualPreview() {
    vi.resetModules()
    const actual = await vi.importActual<typeof import('../../src/lib/image/preview')>('../../src/lib/image/preview')
    vi.mocked(renderPreview).mockImplementation(actual.renderPreview)
  }

  it('starts at zero, keeps one visible canvas and measures total time from effect start independently of rAF', async () => {
    let now = 100
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const image = photo()
    const view = render(<PhotoPreview photo={image} style={style} content={style.defaultContent} revision={1} palette={colors} />)
    const canvas = previewCanvas()
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    expect(canvas).not.toHaveAttribute('data-render-sequence')
    expect(canvas).not.toHaveAttribute('src')
    expect(screen.getByRole('figure', { name: '照片编辑预览' })).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('status')).toHaveTextContent('正在绘制小图预览')
    vi.mocked(renderPreview).mockImplementationOnce(async (...args) => {
      now += 12
      return commitPreview(...args)
    })
    now += 16
    await frame()
    expect(previewCanvas()).toBe(canvas)
    expect(canvas).toBeVisible()
    expect(canvas).toHaveAttribute('data-revision', '1')
    expect(canvas).toHaveAttribute('data-render-ms', '28.0')
    expect(canvas).toHaveAttribute('data-raf-ms', '16.0')
    expect(canvas).toHaveAttribute('data-schedule-ms', '16.0')
    expect(canvas).toHaveAttribute('data-scheduled-by', 'raf')
    expect(canvas).toHaveAttribute('data-raf-budget-ms', '32')
    expect(canvas).toHaveAttribute('data-draw-ms', '7.0')
    expect(canvas).toHaveAttribute('data-commit-ms', '2.0')
    expect(canvas).toHaveAttribute('data-font-ms', '3.0')
    expect(canvas).toHaveAttribute('data-palette-colors', JSON.stringify(colors))
    expect(Number(canvas.dataset.renderSequence)).toBeGreaterThan(0)
    expect([canvas.width, canvas.height]).toEqual([2170, 2147])
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByRole('figure', { name: '照片编辑预览' })).toHaveAttribute('aria-busy', 'false')
    expect(document.querySelectorAll('.photo-preview canvas')).toHaveLength(1)
    expect(document.querySelector('.photo-preview img')).toBeNull()
    view.unmount()
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    expect(image.release).not.toHaveBeenCalled()
  })

  it('coalesces edits in StrictMode and cancels a queued frame before unmount', async () => {
    const image = photo()
    const view = render(<StrictMode><PhotoPreview photo={image} style={style} content={style.defaultContent} revision={1} palette={colors} /></StrictMode>)
    const canvas = previewCanvas()
    expect(frames.size).toBe(1)
    const cancelledFrame = [...frames.values()][0]!
    view.rerender(<StrictMode><PhotoPreview photo={image} style={style} content={{ ...style.defaultContent, title: 'latest' }} revision={2} palette={colors} /></StrictMode>)
    expect(frames.size).toBe(1)
    await act(async () => cancelledFrame(0))
    expect(renderPreview).not.toHaveBeenCalled()
    await frame()
    expect(renderPreview).toHaveBeenCalledOnce()
    expect(canvas).toHaveAttribute('data-revision', '2')
    expect([canvas.width, canvas.height]).toEqual([2170, 2147])
    view.rerender(<StrictMode><PhotoPreview photo={image} style={style} content={style.defaultContent} revision={3} palette={colors} /></StrictMode>)
    expect(frames.size).toBe(1)
    view.unmount()
    expect(frames.size).toBe(0)
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    await frame()
    expect(renderPreview).toHaveBeenCalledOnce()
    expect(decodePreview).not.toHaveBeenCalled()
    expect(extractPhotoPalette).not.toHaveBeenCalled()
  })

  it.each(['resolve', 'reject'] as const)('never lets an obsolete renderer that ignores signal %s into the visible canvas', async (outcome) => {
    await useActualPreview()
    const image = photo()
    const pending = deferred<void>()
    const draw = vi.fn<WatermarkStyleDefinition['render']>().mockResolvedValue(undefined)
    draw.mockImplementationOnce(async ({ context, bitmap }) => {
      await pending.promise
      context.drawImage(bitmap, 0, 0)
    })
    const custom = { ...style, render: draw }
    const view = render(<PhotoPreview photo={image} style={custom} content={style.defaultContent} revision={1} palette={colors} />)
    const canvas = previewCanvas()
    await frame()
    const buffer = draw.mock.calls[0]![0].context.canvas
    expect(buffer).not.toBe(canvas)
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    view.rerender(<PhotoPreview photo={image} style={custom} content={{ ...style.defaultContent, title: 'latest' }} revision={2} palette={colors.slice(0, 4)} />)
    expect(draw.mock.calls[0]![0].signal!.aborted).toBe(true)
    await frame()
    const snapshot = { ...canvas.dataset }
    expect(canvasContexts.get(canvas)!.drawImage).toHaveBeenCalledOnce()
    expect(canvas).toHaveAttribute('data-revision', '2')
    expect(canvas).toHaveAttribute('data-palette-colors', JSON.stringify(colors.slice(0, 4)))
    await act(async () => outcome === 'resolve' ? pending.resolve() : pending.reject(new Error('obsolete error')))
    expect(canvasContexts.get(canvas)!.drawImage).toHaveBeenCalledOnce()
    expect({ ...canvas.dataset }).toEqual(snapshot)
    expect([buffer.width, buffer.height]).toEqual([0, 0])
    expect([canvas.width, canvas.height]).toEqual([2170, 2147])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    view.unmount()
    expect([canvas.width, canvas.height]).toEqual([0, 0])
  })

  it.each([new Error('renderer failed'), 'non-Error failure'])('retains pixels and all commit attributes on a renderer failure and recovers on the next edit: %s', async (reason) => {
    await useActualPreview()
    const image = photo()
    const draw = vi.fn<WatermarkStyleDefinition['render']>().mockResolvedValue(undefined)
    const custom = { ...style, render: draw }
    const view = render(<PhotoPreview photo={image} style={custom} content={style.defaultContent} revision={1} palette={colors} />)
    await frame()
    const canvas = previewCanvas()
    const snapshot = { ...canvas.dataset }
    const width = vi.spyOn(canvas, 'width', 'set')
    const height = vi.spyOn(canvas, 'height', 'set')
    draw.mockImplementationOnce(async ({ context, bitmap }) => {
      context.drawImage(bitmap, 0, 0)
      throw reason
    })
    view.rerender(<PhotoPreview photo={image} style={custom} content={{ ...style.defaultContent, title: 'failed' }} revision={2} palette={colors.slice(0, 4)} />)
    expect({ ...canvas.dataset }).toEqual(snapshot)
    await frame()
    expect(previewCanvas()).toBe(canvas)
    expect(canvas).toBeVisible()
    expect({ ...canvas.dataset }).toEqual(snapshot)
    expect(canvasContexts.get(canvas)!.drawImage).toHaveBeenCalledOnce()
    expect(width).not.toHaveBeenCalled()
    expect(height).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe(reason instanceof Error ? reason.message : '预览绘制失败。')
    view.rerender(<PhotoPreview photo={image} style={custom} content={{ ...style.defaultContent, title: 'recovered' }} revision={3} palette={colors} />)
    await frame()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(canvas).toHaveAttribute('data-revision', '3')
    expect(Number(canvas.dataset.renderSequence)).toBe(Number(snapshot.renderSequence) + 1)
    expect(canvasContexts.get(canvas)!.drawImage).toHaveBeenCalledTimes(2)
  })

  it.each(['resolve', 'reject'] as const)('releases the visible canvas on unmount and the pending buffer when its renderer later %s', async (outcome) => {
    await useActualPreview()
    const image = photo()
    const pending = deferred<void>()
    const draw = vi.fn<WatermarkStyleDefinition['render']>().mockResolvedValue(undefined)
    const custom = { ...style, render: draw }
    const view = render(<PhotoPreview photo={image} style={custom} content={style.defaultContent} revision={1} palette={colors} />)
    await frame()
    const canvas = previewCanvas()
    draw.mockImplementationOnce(async ({ context, bitmap }) => {
      await pending.promise
      context.drawImage(bitmap, 0, 0)
    })
    view.rerender(<PhotoPreview photo={image} style={custom} content={{ ...style.defaultContent, title: 'pending' }} revision={2} palette={colors} />)
    await frame()
    const buffer = draw.mock.calls[1]![0].context.canvas
    view.unmount()
    expect(draw.mock.calls[1]![0].signal!.aborted).toBe(true)
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    await act(async () => outcome === 'resolve' ? pending.resolve() : pending.reject(new Error('late error')))
    expect([buffer.width, buffer.height]).toEqual([0, 0])
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    expect(canvasContexts.get(canvas)!.drawImage).toHaveBeenCalledOnce()
    expect(image.release).not.toHaveBeenCalled()
    expect(frames.size).toBe(0)
  })

  it('keys same-name photo replacements, clears the old canvas and isolates its late buffer', async () => {
    await useActualPreview()
    vi.stubGlobal('devicePixelRatio', 3)
    const first = photo('same.jpg')
    const second = { ...photo('same.jpg'), preview: { width: 1000, height: 1500 } }
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const pending = deferred<void>()
    const draw = vi.fn<WatermarkStyleDefinition['render']>().mockResolvedValue(undefined)
    const custom = { ...style, render: draw }
    const view = render(<MemoryRouter><EditorPage style={custom} /></MemoryRouter>)
    await dropPhoto(first)
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'ready')
    await frame()
    const oldCanvas = previewCanvas()
    const oldSequence = Number(oldCanvas.dataset.renderSequence)
    draw.mockImplementationOnce(async ({ context, bitmap }) => {
      await pending.promise
      context.drawImage(bitmap, 0, 0)
    })
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: 'unfinished old photo' } })
    await frame()
    const buffer = draw.mock.calls[1]![0].context.canvas
    await dropPhoto(second)
    expect(first.release).toHaveBeenCalledOnce()
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'ready')
    const current = previewCanvas()
    expect(current).not.toBe(oldCanvas)
    expect(oldCanvas).not.toBeInTheDocument()
    expect([oldCanvas.width, oldCanvas.height]).toEqual([0, 0])
    expect([current.width, current.height]).toEqual([0, 0])
    expect(draw.mock.calls[1]![0].signal!.aborted).toBe(true)
    await frame()
    const layout = style.computeLayout(second.preview.width, second.preview.height)
    expect([current.width, current.height]).toEqual([layout.canvas.width, layout.canvas.height])
    expect(Number(current.dataset.renderSequence)).toBe(oldSequence + 1)
    expect(canvasContexts.get(current)!.drawImage).toHaveBeenCalledOnce()
    await act(async () => pending.resolve())
    expect([buffer.width, buffer.height]).toEqual([0, 0])
    expect([oldCanvas.width, oldCanvas.height]).toEqual([0, 0])
    expect(Number(current.dataset.renderSequence)).toBe(oldSequence + 1)
    expect(canvasContexts.get(current)!.drawImage).toHaveBeenCalledOnce()
    expect(canvasContexts.get(oldCanvas)!.drawImage).toHaveBeenCalledOnce()
    expect(decodePreview).toHaveBeenCalledTimes(2)
    expect(extractPhotoPalette).toHaveBeenCalledTimes(2)
    view.unmount()
    expect([current.width, current.height]).toEqual([0, 0])
    expect(first.release).toHaveBeenCalledOnce()
    expect(second.release).toHaveBeenCalledOnce()
  })

  it.each(['edit', 'unmount'] as const)('cancels pending font readiness on %s without allocating buffers or publishing a stale commit', async (action) => {
    await useActualPreview()
    const ready = deferred<void>()
    Object.defineProperty(document, 'fonts', { configurable: true, value: {
      load: vi.fn().mockResolvedValue([{ family: 'Inter' }]), ready: ready.promise,
    } })
    const image = photo()
    const draw = vi.fn<WatermarkStyleDefinition['render']>().mockResolvedValue(undefined)
    const custom = { ...style, render: draw }
    const view = render(<PhotoPreview photo={image} style={custom} content={style.defaultContent} revision={1} palette={colors} />)
    const canvas = previewCanvas()
    const create = vi.spyOn(document, 'createElement')
    await frame()
    expect(draw).not.toHaveBeenCalled()
    const old = vi.mocked(renderPreview).mock.results[0]!.value
    if (action === 'edit') view.rerender(<PhotoPreview photo={image} style={custom} content={{ ...style.defaultContent, title: 'new' }} revision={2} palette={colors} />)
    else view.unmount()
    await act(async () => { await expect(old).rejects.toMatchObject({ name: 'AbortError' }) })
    expect(create).not.toHaveBeenCalledWith('canvas')
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    expect(canvas).not.toHaveAttribute('data-render-sequence')
    if (action === 'edit') await frame()
    await act(async () => ready.resolve())
    if (action === 'edit') {
      expect(draw).toHaveBeenCalledOnce()
      expect(canvas).toHaveAttribute('data-revision', '2')
      expect(canvasContexts.get(canvas)!.drawImage).toHaveBeenCalledOnce()
    } else {
      expect(draw).not.toHaveBeenCalled()
      expect([canvas.width, canvas.height]).toEqual([0, 0])
      expect(create).not.toHaveBeenCalledWith('canvas')
    }
    expect(decodePreview).not.toHaveBeenCalled()
    expect(extractPhotoPalette).not.toHaveBeenCalled()
  })
})

describe('bounded rAF and deadline scheduling', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'setTimeout')
    vi.spyOn(globalThis, 'clearTimeout')
  })

  function deadlineCallbacks() {
    return vi.mocked(setTimeout).mock.calls.filter(([, delay]) => delay === 32).map(([callback]) => {
      if (typeof callback !== 'function') throw new Error('Expected a deadline callback')
      return () => callback()
    })
  }

  it('lets rAF win, clears the deadline and ignores cancelled callbacks even while drawing', async () => {
    const pending = deferred<PreviewTimings>()
    vi.mocked(renderPreview).mockReturnValueOnce(pending.promise)
    render(<PhotoPreview photo={photo()} style={style} content={style.defaultContent} revision={1} palette={colors} />)
    const canvas = previewCanvas()
    const lateDeadline = deadlineCallbacks()[0]!
    const deadlineId = vi.mocked(setTimeout).mock.results[0]!.value
    const lateFrame = [...frames.values()][0]!
    expect(vi.getTimerCount()).toBe(1)
    await advance(16)
    await frame()
    expect(renderPreview).toHaveBeenCalledOnce()
    expect(clearTimeout).toHaveBeenCalledWith(deadlineId)
    expect(vi.getTimerCount()).toBe(0)
    expect(frames.size).toBe(0)
    await act(async () => { lateDeadline(); lateFrame(999) })
    expect(renderPreview).toHaveBeenCalledOnce()
    expect(canvas).not.toHaveAttribute('data-render-sequence')
    await advance(4)
    await act(async () => pending.resolve(await commitPreview(...vi.mocked(renderPreview).mock.calls[0]!)))
    expect(canvas).toHaveAttribute('data-scheduled-by', 'raf')
    expect(canvas).toHaveAttribute('data-schedule-ms', '16.0')
    expect(canvas).toHaveAttribute('data-raf-ms', '16.0')
    expect(canvas).toHaveAttribute('data-render-ms', '20.0')
    expect(canvas).toHaveAttribute('data-raf-budget-ms', '32')
    const committed = { ...canvas.dataset }
    await advance(1000)
    await act(async () => { lateDeadline(); lateFrame(2000) })
    expect(renderPreview).toHaveBeenCalledOnce()
    expect({ ...canvas.dataset }).toEqual(committed)
  })

  it('lets the 32ms deadline win, cancels rAF and never counts a late rAF as another render', async () => {
    const pending = deferred<PreviewTimings>()
    vi.mocked(renderPreview).mockReturnValueOnce(pending.promise)
    render(<PhotoPreview photo={photo()} style={style} content={style.defaultContent} revision={1} palette={colors} />)
    const canvas = previewCanvas()
    const [id, lateFrame] = [...frames.entries()][0]!
    const lateDeadline = deadlineCallbacks()[0]!
    await advance(31)
    expect(renderPreview).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    await advance(1)
    expect(renderPreview).toHaveBeenCalledOnce()
    expect(cancelAnimationFrame).toHaveBeenCalledWith(id)
    expect(frames.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    await act(async () => { lateFrame(1000); lateDeadline() })
    expect(renderPreview).toHaveBeenCalledOnce()
    await advance(12)
    await act(async () => pending.resolve(await commitPreview(...vi.mocked(renderPreview).mock.calls[0]!)))
    expect(canvas).toHaveAttribute('data-scheduled-by', 'deadline')
    expect(canvas).toHaveAttribute('data-schedule-ms', '32.0')
    expect(canvas).toHaveAttribute('data-raf-ms', '')
    expect(canvas).toHaveAttribute('data-raf-budget-ms', '32')
    expect(canvas).toHaveAttribute('data-render-ms', '44.0')
    expect(canvas).toHaveAttribute('data-draw-ms', '7.0')
    expect(canvas).toHaveAttribute('data-commit-ms', '2.0')
    expect(canvas).toHaveAttribute('data-font-ms', '3.0')
    const committed = { ...canvas.dataset }
    await advance(1000)
    await act(async () => { lateFrame(2000); lateDeadline() })
    expect(renderPreview).toHaveBeenCalledOnce()
    expect({ ...canvas.dataset }).toEqual(committed)
  })

  it('records actual delayed scheduling instead of reporting the fixed budget as elapsed time', async () => {
    let now = 100
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    render(<PhotoPreview photo={photo()} style={style} content={style.defaultContent} revision={1} palette={colors} />)
    now = 147
    await advance(32)
    expect(previewCanvas()).toHaveAttribute('data-schedule-ms', '47.0')
    expect(previewCanvas()).toHaveAttribute('data-render-ms', '47.0')
    expect(previewCanvas()).toHaveAttribute('data-raf-budget-ms', '32')
    expect(previewCanvas()).toHaveAttribute('data-scheduled-by', 'deadline')
    expect(previewCanvas()).toHaveAttribute('data-raf-ms', '')
  })

  it('clears and restores rAF timing as successive commits alternate scheduling sources', async () => {
    const image = photo()
    const view = render(<PhotoPreview photo={image} style={style} content={style.defaultContent} revision={1} palette={colors} />)
    await advance(8)
    await frame()
    const canvas = previewCanvas()
    const sequence = Number(canvas.dataset.renderSequence)
    expect(canvas).toHaveAttribute('data-raf-ms', '8.0')
    view.rerender(<PhotoPreview photo={image} style={style} content={style.defaultContent} revision={2} palette={colors} />)
    expect(canvas).toHaveAttribute('data-scheduled-by', 'raf')
    await advance(32)
    expect(canvas).toHaveAttribute('data-scheduled-by', 'deadline')
    expect(canvas).toHaveAttribute('data-raf-ms', '')
    expect(canvas).toHaveAttribute('data-schedule-ms', '32.0')
    expect(Number(canvas.dataset.renderSequence)).toBe(sequence + 1)
    view.rerender(<PhotoPreview photo={image} style={style} content={style.defaultContent} revision={3} palette={colors} />)
    await advance(12)
    await frame()
    expect(canvas).toHaveAttribute('data-scheduled-by', 'raf')
    expect(canvas).toHaveAttribute('data-raf-ms', '12.0')
    expect(canvas).toHaveAttribute('data-schedule-ms', '12.0')
    expect(Number(canvas.dataset.renderSequence)).toBe(sequence + 2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([false, true])('keeps only the latest timer through rapid edits (StrictMode: %s)', async (strict) => {
    const image = photo()
    const view = render(<PhotoPreview photo={image} style={style} content={style.defaultContent} revision={1} palette={colors} />, { reactStrictMode: strict })
    expect(deadlineCallbacks()).toHaveLength(strict ? 2 : 1)
    expect(vi.getTimerCount()).toBe(1)
    expect(frames.size).toBe(1)
    for (let revision = 2; revision <= 6; revision += 1) {
      await advance(8)
      view.rerender(<PhotoPreview photo={image} style={style} content={{ ...style.defaultContent, title: `Edit ${revision}` }} revision={revision} palette={colors} />)
      expect(vi.getTimerCount()).toBe(1)
      expect(frames.size).toBe(1)
    }
    const callbacks = deadlineCallbacks()
    expect(callbacks).toHaveLength(strict ? 7 : 6)
    await act(async () => {
      for (const callback of callbacks.slice(0, -1)) callback()
      for (const [callback] of vi.mocked(requestAnimationFrame).mock.calls.slice(0, -1)) callback(1000)
    })
    expect(renderPreview).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    await advance(31)
    expect(renderPreview).not.toHaveBeenCalled()
    await advance(1)
    expect(renderPreview).toHaveBeenCalledOnce()
    expect(vi.mocked(renderPreview).mock.calls[0]![2].title).toBe('Edit 6')
    expect(previewCanvas()).toHaveAttribute('data-revision', '6')
    expect(previewCanvas()).toHaveAttribute('data-schedule-ms', '32.0')
    expect(previewCanvas()).toHaveAttribute('data-scheduled-by', 'deadline')
    expect(previewCanvas()).toHaveAttribute('data-raf-ms', '')
    expect(vi.getTimerCount()).toBe(0)
    expect(frames.size).toBe(0)
  })

  it.each([false, true])('clears both pending callbacks on unmount and ignores them even if cancellation loses the race (old preview: %s)', async (committed) => {
    const image = photo()
    const abort = vi.spyOn(AbortController.prototype, 'abort')
    const view = render(<PhotoPreview photo={image} style={style} content={style.defaultContent} revision={1} palette={colors} />)
    const canvas = previewCanvas()
    if (committed) {
      await frame()
      view.rerender(<PhotoPreview photo={image} style={style} content={style.defaultContent} revision={2} palette={colors} />)
    }
    const lateDeadline = deadlineCallbacks().at(-1)!
    const lateFrame = [...frames.values()][0]!
    const previous = { ...canvas.dataset }
    expect(vi.getTimerCount()).toBe(1)
    view.unmount()
    expect(abort).toHaveBeenCalledTimes(committed ? 2 : 1)
    expect(vi.getTimerCount()).toBe(0)
    expect(frames.size).toBe(0)
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    await act(async () => { lateDeadline(); lateFrame(1000) })
    await advance(1000)
    expect(renderPreview).toHaveBeenCalledTimes(committed ? 1 : 0)
    expect({ ...canvas.dataset }).toEqual(previous)
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    expect(image.release).not.toHaveBeenCalled()
  })

  it('cancels the old deadline on a same-name photo replacement and only commits the new photo', async () => {
    const first = photo('same.jpg')
    const second = photo('same.jpg')
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const view = render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await dropPhoto(first)
    const oldCanvas = previewCanvas()
    const oldDeadline = deadlineCallbacks().at(-1)!
    const oldFrame = [...frames.values()][0]!
    await advance(8)
    await dropPhoto(second)
    const current = previewCanvas()
    expect(current).not.toBe(oldCanvas)
    expect(first.release).toHaveBeenCalledOnce()
    expect([oldCanvas.width, oldCanvas.height]).toEqual([0, 0])
    expect(vi.getTimerCount()).toBe(1)
    expect(frames.size).toBe(1)
    await act(async () => { oldDeadline(); oldFrame(1000) })
    await advance(24)
    expect(renderPreview).not.toHaveBeenCalled()
    await advance(8)
    expect(renderPreview).toHaveBeenCalledOnce()
    expect(vi.mocked(renderPreview).mock.calls[0]![0]).toBe(second)
    expect(vi.mocked(renderPreview).mock.calls[0]![5]).toBe(current)
    expect(current).toHaveAttribute('data-scheduled-by', 'deadline')
    expect(current).toHaveAttribute('data-schedule-ms', '32.0')
    expect(current).toHaveAttribute('data-raf-ms', '')
    const previous = { ...current.dataset }
    await act(async () => { oldDeadline(); oldFrame(2000) })
    expect(renderPreview).toHaveBeenCalledOnce()
    expect({ ...current.dataset }).toEqual(previous)
    expect(oldCanvas).not.toHaveAttribute('data-render-sequence')
    view.unmount()
    expect(vi.mocked(renderPreview).mock.calls[0]![3].aborted).toBe(true)
    expect([current.width, current.height]).toEqual([0, 0])
    expect(second.release).toHaveBeenCalledOnce()
  })

  it.each(['resolve', 'reject'] as const)('aborts deadline-started work on unmount and ignores its late %s', async (outcome) => {
    const pending = deferred<PreviewTimings>()
    vi.mocked(renderPreview).mockReturnValueOnce(pending.promise)
    const view = render(<PhotoPreview photo={photo()} style={style} content={style.defaultContent} revision={1} palette={colors} />)
    const canvas = previewCanvas()
    const lateFrame = [...frames.values()][0]!
    await advance(32)
    const signal = vi.mocked(renderPreview).mock.calls[0]![3]
    expect(signal.aborted).toBe(false)
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => {
      lateFrame(1000)
      if (outcome === 'resolve') pending.resolve(timings)
      else pending.reject(new Error('late deadline failure'))
    })
    expect(renderPreview).toHaveBeenCalledOnce()
    expect(canvas).not.toHaveAttribute('data-render-sequence')
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    expect(vi.getTimerCount()).toBe(0)
    expect(frames.size).toBe(0)
  })

  it('renders ten text edits 150ms apart by deadline without waiting for rAF or decoding/clustering again', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    const image = photo()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await dropPhoto(image)
    await frame()
    const canvas = previewCanvas()
    const sequence = Number(canvas.dataset.renderSequence)
    for (let edit = 1; edit <= 10; edit += 1) {
      fireEvent.change(screen.getByLabelText('标题'), { target: { value: `Text edit ${edit}` } })
      await advance(31)
      expect(renderPreview).toHaveBeenCalledTimes(edit)
      await advance(1)
      expect(renderPreview).toHaveBeenCalledTimes(edit + 1)
      expect(previewCanvas()).toBe(canvas)
      expect(canvas).toHaveAttribute('data-scheduled-by', 'deadline')
      expect(canvas).toHaveAttribute('data-schedule-ms', '32.0')
      expect(canvas).toHaveAttribute('data-raf-ms', '')
      expect(Number(canvas.dataset.renderSequence)).toBe(sequence + edit)
      expect(vi.mocked(renderPreview).mock.calls.at(-1)![2].title).toBe(`Text edit ${edit}`)
      expect(vi.getTimerCount()).toBe(0)
      expect(frames.size).toBe(0)
      await advance(118)
    }
    expect(decodePreview).toHaveBeenCalledOnce()
    expect(extractPhotoPalette).toHaveBeenCalledOnce()
  })
})

describe('style-declared editor controls', () => {
  it('honors a four-color default and the style-defined select label and options', async () => {
    const image = photo()
    const fourStyle: WatermarkStyleDefinition = {
      ...style,
      defaultContent: { ...style.defaultContent, paletteCount: 4 },
      fields: style.fields.map((field) => field.key === 'paletteCount' ? {
        key: 'paletteCount', label: '自定义色数', type: 'select',
        options: [{ label: '四种主色', value: 4 }, { label: '五种主色', value: 5 }],
      } : field),
    }
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    render(<MemoryRouter><EditorPage style={fourStyle} /></MemoryRouter>)
    expect(screen.getByRole('combobox', { name: '自定义色数' })).toHaveValue('4')
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['四种主色', '五种主色'])
    expect(paletteStatus()).toHaveAttribute('data-palette-count', '4')
    await dropPhoto(image)
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'ready')
    expect(extractPhotoPalette).toHaveBeenCalledExactlyOnceWith(image, 4, expect.any(AbortSignal))
    await frame()
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![2].paletteCount).toBe(4)
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![4]).toEqual(colors.slice(0, 4))
    expect(fourStyle.defaultContent.paletteCount).toBe(4)
    expect(style.defaultContent.paletteCount).toBe(5)
  })

  it('keeps the P02 registered style isolated and renders its own generic select after upload', async () => {
    const first = { ...photo(), metadata: { title: 'EXIF title', paletteCount: 5, equipment: 'camera' } }
    const second = photo('next.jpg')
    const availableStyle: WatermarkStyleDefinition = { ...testStyle, renderingStatus: 'available' }
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    render(<MemoryRouter><EditorPage style={availableStyle} /></MemoryRouter>)
    expect(screen.queryByRole('combobox', { name: '主色块数量' })).not.toBeInTheDocument()
    expect(document.getElementById('palette-status')).toBeNull()
    await dropPhoto(first)
    expect(screen.getByLabelText('测试说明')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '测试数量' })).toHaveValue('4')
    expect(screen.getByRole('option', { name: '4' })).toBeInTheDocument()
    await frame()
    expect(previewCanvas()).toBeVisible()
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![2]).toEqual(testStyle.defaultContent)
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![4]).toEqual([])
    fireEvent.change(screen.getByLabelText('测试说明'), { target: { value: 'Edited caption' } })
    await frame()
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![2]).toEqual({ caption: 'Edited caption', frameCount: 4 })
    await dropPhoto(second)
    expect(first.release).toHaveBeenCalledOnce()
    await frame()
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![2]).toEqual(testStyle.defaultContent)
    expect(extractPhotoPalette).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('标题')).not.toBeInTheDocument()
    expect(screen.queryByText('POETRY OF NATURE')).not.toBeInTheDocument()
  })

  it('does not extract when paletteCount exists in defaults but is not declared as a select', async () => {
    const image = photo()
    const noPaletteField = { ...style, fields: style.fields.filter((field) => field.key !== 'paletteCount') }
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    render(<MemoryRouter><EditorPage style={noPaletteField} /></MemoryRouter>)
    await dropPhoto(image)
    expect(screen.getByLabelText('标题')).toBeInTheDocument()
    await frame()
    expect(document.getElementById('palette-status')).toBeNull()
    expect(screen.queryByRole('combobox', { name: '主色块数量' })).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '尺寸比例' })).toHaveValue('100')
    expect(screen.getByRole('combobox', { name: '导出格式' })).toHaveValue('image/jpeg')
    expect(extractPhotoPalette).not.toHaveBeenCalled()
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![2]).toEqual(style.defaultContent)
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![4]).toEqual([])
  })

  it('keeps number, string and boolean option values distinct and does not extract for generic selection changes', async () => {
    const first = photo()
    const second = photo('next.jpg')
    const typedStyle: WatermarkStyleDefinition = {
      ...style,
      defaultContent: { ...style.defaultContent, choice: 4 },
      fields: [...style.fields, {
        key: 'choice', label: '通用选项', type: 'select',
        options: [
          { label: '数字四', value: 4 }, { label: '字符串四', value: '4' },
          { label: '开启', value: true }, { label: '关闭', value: false },
        ],
      }],
    }
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    render(<MemoryRouter><EditorPage style={typedStyle} /></MemoryRouter>)
    await dropPhoto(first)
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'ready')
    const select = screen.getByRole('combobox', { name: '通用选项' })
    expect(select).toHaveValue('4')
    expect(select).not.toHaveAttribute('aria-describedby')
    expect(select).not.toHaveAccessibleDescription()
    expectNoHints()
    for (const [label, value] of [['字符串四', '4'], ['数字四', 4], ['开启', true], ['关闭', false]] as const) {
      const selection = user.selectOptions(select, screen.getByRole('option', { name: label }))
      await vi.advanceTimersByTimeAsync(0)
      await selection
      await frame()
      expect(vi.mocked(renderPreview).mock.calls.at(-1)![2].choice).toBe(value)
      expect(select).toHaveValue(JSON.stringify(value))
      expect(extractPhotoPalette).toHaveBeenCalledOnce()
    }
    fireEvent.change(select, { target: { value: 'not-declared' } })
    expect(extractPhotoPalette).toHaveBeenCalledOnce()
    await dropPhoto(second)
    expect(first.release).toHaveBeenCalledOnce()
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'ready')
    await frame()
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![2].choice).toBe(false)
    expect(extractPhotoPalette).toHaveBeenCalledTimes(2)
  })
})

describe('P07 photo palette integration', () => {
  it('starts at five with no invented colors, remains editable while pending, and exposes one verifiable status', async () => {
    const image = photo()
    const pending = deferred<PhotoPaletteResult>()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    vi.mocked(extractPhotoPalette).mockReturnValueOnce(pending.promise)
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    expect(screen.getByRole('combobox', { name: '主色块数量' })).toHaveValue('5')
    expect(screen.getByRole('combobox', { name: '主色块数量' })).toBeDisabled()
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'idle')
    expect(paletteStatus()).toHaveAttribute('data-palette-colors', '[]')
    expectPaletteMessage(null)
    expect(paletteStatus()).not.toHaveAttribute('role', 'status')
    expect(paletteStatus()).toHaveAttribute('data-palette-count', '5')
    expect(Number(paletteStatus().dataset.paletteJob)).toBeGreaterThan(0)
    for (const attribute of ['mode', 'ms', 'total-ms', 'sample']) expect(paletteStatus()).toHaveAttribute(`data-palette-${attribute}`, '')
    expect(paletteStatus()).toHaveAttribute('data-palette-retained', 'false')
    expect(extractPhotoPalette).not.toHaveBeenCalled()
    await dropPhoto(image)
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'extracting')
    expect(paletteStatus()).toHaveAttribute('data-palette-colors', '[]')
    expectPaletteMessage('正在提取主色…')
    expect(screen.getByRole('combobox', { name: '主色块数量' })).toBeEnabled()
    await frame()
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![4]).toEqual([])
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: 'Editable while extracting' } })
    await frame()
    expect(screen.getByLabelText('标题')).toHaveValue('Editable while extracting')
    expect(extractPhotoPalette).toHaveBeenCalledOnce()
    const job = paletteStatus().getAttribute('data-palette-job')
    await act(async () => pending.resolve(paletteResult()))
    await frame()
    const status = paletteStatus()
    expect(document.querySelectorAll('#palette-status')).toHaveLength(1)
    expectPaletteMessage('已提取 5 个主色')
    expect(status).toHaveAttribute('data-palette-status', 'ready')
    expect(status).toHaveAttribute('data-palette-colors', JSON.stringify(colors))
    expect(status).toHaveAttribute('data-palette-count', '5')
    expect(status).toHaveAttribute('data-palette-job', job)
    expect(status).toHaveAttribute('data-palette-mode', 'worker')
    expect(status).toHaveAttribute('data-palette-ms', '2.5')
    expect(status).toHaveAttribute('data-palette-total-ms', '12.5')
    expect(status).toHaveAttribute('data-palette-sample', '96x64')
    expect(status).toHaveAttribute('data-palette-retained', 'false')
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![4]).toBe(colors)
    expect(extractPhotoPalette).toHaveBeenCalledOnce()
    expect(screen.queryByText(/占位色/)).not.toBeInTheDocument()
    expect(screen.queryByText(/支持原图重新绘制导出/)).not.toBeInTheDocument()
    expectNoHints()
    expect(screen.getByRole('button', { name: '导出并下载' })).toBeEnabled()
  })

  it('only changing count re-extracts on the same photo, retaining previous colors until replacement', async () => {
    const image = photo()
    const next = photo('next.jpg')
    const pending = deferred<PhotoPaletteResult>()
    vi.mocked(decodePreview).mockResolvedValueOnce(image).mockResolvedValueOnce(next)
    vi.mocked(extractPhotoPalette).mockResolvedValueOnce(paletteResult()).mockReturnValueOnce(pending.promise)
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await dropPhoto(image)
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'ready')
    await frame()
    const firstJob = Number(paletteStatus().getAttribute('data-palette-job'))
    const select = screen.getByRole('combobox', { name: '主色块数量' })
    fireEvent.change(select, { target: { value: '4' } })
    expect(extractPhotoPalette).toHaveBeenCalledTimes(2)
    expect(extractPhotoPalette).toHaveBeenLastCalledWith(image, 4, expect.any(AbortSignal))
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'extracting')
    expect(paletteStatus()).toHaveAttribute('data-palette-count', '4')
    expect(paletteStatus()).toHaveAttribute('data-palette-colors', JSON.stringify(colors))
    expect(paletteStatus()).toHaveAttribute('data-palette-retained', 'true')
    expectPaletteMessage('正在提取主色…')
    for (const attribute of ['mode', 'ms', 'total-ms', 'sample']) expect(paletteStatus()).toHaveAttribute(`data-palette-${attribute}`, '')
    expect(Number(paletteStatus().getAttribute('data-palette-job'))).toBeGreaterThan(firstJob)
    fireEvent.change(select, { target: { value: '4' } })
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: 'Keep editing' } })
    await frame()
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![4]).toBe(colors)
    expect(extractPhotoPalette).toHaveBeenCalledTimes(2)
    expect(decodePreview).toHaveBeenCalledOnce()
    const four = colors.slice(1)
    await act(async () => pending.resolve(paletteResult(four, 'main-thread')))
    await frame()
    expect(paletteStatus()).toHaveAttribute('data-palette-colors', JSON.stringify(four))
    expect(paletteStatus()).toHaveAttribute('data-palette-mode', 'main-thread')
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![4]).toBe(four)
    await dropPhoto(next)
    expect(extractPhotoPalette).toHaveBeenCalledTimes(3)
    expect(extractPhotoPalette).toHaveBeenLastCalledWith(next, 4, expect.any(AbortSignal))
    expect(screen.getByRole('combobox', { name: '主色块数量' })).toHaveValue('4')
  })

  it('retains colors while replacing the photo, then replaces them with explicit gray on failure', async () => {
    const first = photo()
    const second = photo('failed-palette.jpg')
    const pending = deferred<PhotoPaletteResult>()
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    vi.mocked(extractPhotoPalette).mockResolvedValueOnce(paletteResult()).mockReturnValueOnce(pending.promise)
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await dropPhoto(first)
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'ready')
    const firstSignal = vi.mocked(extractPhotoPalette).mock.calls[0]![2]
    await dropPhoto(second)
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'extracting')
    expect(firstSignal.aborted).toBe(true)
    expect(first.release).toHaveBeenCalledOnce()
    expect(paletteStatus()).toHaveAttribute('data-palette-colors', JSON.stringify(colors))
    expectPaletteMessage('正在提取主色…')
    await frame()
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![0]).toBe(second)
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![4]).toBe(colors)
    await act(async () => pending.reject(new Error('无法读取像素')))
    const gray = Array.from({ length: 5 }, () => '#8a8a84')
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'fallback')
    expect(paletteStatus()).toHaveAttribute('data-palette-colors', JSON.stringify(gray))
    expect(paletteStatus()).toHaveAttribute('data-palette-mode', 'fallback')
    expect(paletteStatus()).toHaveAttribute('data-palette-ms', '')
    expect(paletteStatus()).toHaveAttribute('data-palette-sample', '')
    expect(paletteStatus()).toHaveAttribute('data-palette-retained', 'false')
    expect(Number(paletteStatus().getAttribute('data-palette-total-ms'))).toBeGreaterThanOrEqual(0)
    expectPaletteMessage('主色提取失败：无法读取像素')
    await frame()
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![4]).toEqual(gray)
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: 'Still editable' } })
    expect(extractPhotoPalette).toHaveBeenCalledTimes(2)
    await act(async () => {
      fireEvent.change(screen.getByRole('combobox', { name: '主色块数量' }), { target: { value: '4' } })
    })
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'ready')
    expect(paletteStatus()).toHaveAttribute('data-palette-colors', JSON.stringify(colors.slice(0, 4)))
    expectPaletteMessage('已提取 4 个主色')
  })

  it.each([4, 5] as const)('uses exactly %i neutral grays when first extraction fails', async (count) => {
    const image = photo()
    const pending = deferred<PhotoPaletteResult>()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    vi.mocked(extractPhotoPalette).mockReturnValue(pending.promise)
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await dropPhoto(image)
    expect(screen.getByLabelText('标题')).toBeInTheDocument()
    if (count === 4) fireEvent.change(screen.getByRole('combobox', { name: '主色块数量' }), { target: { value: '4' } })
    await act(async () => pending.reject('non-Error failure'))
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'fallback')
    expect(paletteStatus()).toHaveAttribute('data-palette-count', String(count))
    expect(paletteStatus()).toHaveAttribute('data-palette-colors', JSON.stringify(Array.from({ length: count }, () => '#8a8a84')))
    expectPaletteMessage('主色提取失败：无法提取照片主色。')
  })

  it.each(['resolve', 'reject'] as const)('ignores stale photo tasks that %s after the newest photo is ready', async (outcome) => {
    const first = photo()
    const second = photo('current.jpg')
    const old = deferred<PhotoPaletteResult>()
    const current = deferred<PhotoPaletteResult>()
    const currentColors = [...colors].reverse()
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    vi.mocked(extractPhotoPalette).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await dropPhoto(first)
    expect(extractPhotoPalette).toHaveBeenCalledOnce()
    const oldSignal = vi.mocked(extractPhotoPalette).mock.calls[0]![2]
    await dropPhoto(second)
    expect(extractPhotoPalette).toHaveBeenCalledTimes(2)
    expect(oldSignal.aborted).toBe(true)
    await act(async () => current.resolve(paletteResult(currentColors)))
    const job = paletteStatus().getAttribute('data-palette-job')
    await act(async () => outcome === 'resolve' ? old.resolve(paletteResult()) : old.reject(new Error('stale failure')))
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'ready')
    expect(paletteStatus()).toHaveAttribute('data-palette-colors', JSON.stringify(currentColors))
    expect(paletteStatus()).toHaveAttribute('data-palette-job', job)
    await frame()
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![0]).toBe(second)
    expect(vi.mocked(renderPreview).mock.calls.at(-1)![4]).toBe(currentColors)
  })

  it('cancels a superseded count and cannot mistake an older five-color result for a newer five-color job', async () => {
    const image = photo()
    const oldFive = deferred<PhotoPaletteResult>()
    const oldFour = deferred<PhotoPaletteResult>()
    const newFive = deferred<PhotoPaletteResult>()
    const latestColors = [...colors].reverse()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    vi.mocked(extractPhotoPalette).mockReturnValueOnce(oldFive.promise).mockReturnValueOnce(oldFour.promise).mockReturnValueOnce(newFive.promise)
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await dropPhoto(image)
    expect(screen.getByLabelText('标题')).toBeInTheDocument()
    const select = screen.getByRole('combobox', { name: '主色块数量' })
    fireEvent.change(select, { target: { value: '4' } })
    fireEvent.change(select, { target: { value: '5' } })
    expect(extractPhotoPalette).toHaveBeenCalledTimes(3)
    expect(vi.mocked(extractPhotoPalette).mock.calls[0]![2].aborted).toBe(true)
    expect(vi.mocked(extractPhotoPalette).mock.calls[1]![2].aborted).toBe(true)
    expect(vi.mocked(extractPhotoPalette).mock.calls[2]![2].aborted).toBe(false)
    await act(async () => newFive.resolve(paletteResult(latestColors)))
    const job = paletteStatus().getAttribute('data-palette-job')
    await act(async () => { oldFive.resolve(paletteResult()); oldFour.reject(new Error('cancelled count')) })
    expect(paletteStatus()).toHaveAttribute('data-palette-status', 'ready')
    expect(paletteStatus()).toHaveAttribute('data-palette-colors', JSON.stringify(latestColors))
    expect(paletteStatus()).toHaveAttribute('data-palette-job', job)
  })

  it('aborts on unmount and never reclaims the editor-owned photo or publishes the late result', async () => {
    const image = photo()
    const pending = deferred<PhotoPaletteResult>()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    vi.mocked(extractPhotoPalette).mockReturnValueOnce(pending.promise)
    const view = render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await dropPhoto(image)
    expect(screen.getByLabelText('标题')).toBeInTheDocument()
    const signal = vi.mocked(extractPhotoPalette).mock.calls[0]![2]
    view.unmount()
    expect(signal.aborted).toBe(true)
    expect(image.release).toHaveBeenCalledOnce()
    await act(async () => pending.resolve(paletteResult()))
    expect(frames.size).toBe(0)
    expect(renderPreview).not.toHaveBeenCalled()
    expect(image.release).toHaveBeenCalledOnce()
  })

  it('keys the hook only on photo/count, not text or future export settings, and clears on removal', async () => {
    const image = photo()
    const initialProps = { image: null as LoadedPhoto | null, count: 5 as 4 | 5, title: 'Title', exportFormat: 'jpeg' }
    const view = renderHook(({ image, count }: typeof initialProps) => usePhotoPalette(image, count), { initialProps })
    expect(view.result.current.status).toBe('idle')
    expect(view.result.current.colors).toEqual([])
    expect(extractPhotoPalette).not.toHaveBeenCalled()
    await act(async () => view.rerender({ ...initialProps, image }))
    expect(view.result.current.status).toBe('ready')
    const previous = view.result.current
    view.rerender({ ...initialProps, image, title: 'New title', exportFormat: 'png' })
    expect(extractPhotoPalette).toHaveBeenCalledOnce()
    expect(view.result.current).toBe(previous)
    const signal = vi.mocked(extractPhotoPalette).mock.calls[0]![2]
    view.rerender(initialProps)
    expect(signal.aborted).toBe(true)
    expect(view.result.current.status).toBe('idle')
    expect(view.result.current.colors).toEqual([])
    expect(image.release).not.toHaveBeenCalled()
  })

  it('supports disabling extraction with a null count, aborts old work and clears retained colors', async () => {
    const image = photo()
    const pending = deferred<PhotoPaletteResult>()
    const view = renderHook(({ count }: { count: PaletteCount | null }) => usePhotoPalette(image, count), { initialProps: { count: null as PaletteCount | null } })
    expect(view.result.current.status).toBe('idle')
    expect(view.result.current.colors).toEqual([])
    expect(extractPhotoPalette).not.toHaveBeenCalled()
    await act(async () => view.rerender({ count: 5 }))
    expect(view.result.current.status).toBe('ready')
    vi.mocked(extractPhotoPalette).mockReturnValueOnce(pending.promise)
    view.rerender({ count: 4 })
    expect(view.result.current.colors).toEqual(colors)
    const signal = vi.mocked(extractPhotoPalette).mock.calls[1]![2]
    view.rerender({ count: null })
    expect(signal.aborted).toBe(true)
    expect(view.result.current).toMatchObject({ status: 'idle', colors: [], count: null, mode: null })
    await act(async () => pending.resolve(paletteResult(colors.slice(0, 4))))
    expect(view.result.current).toMatchObject({ status: 'idle', colors: [], count: null })
    expect(extractPhotoPalette).toHaveBeenCalledTimes(2)
    expect(image.release).not.toHaveBeenCalled()
  })

  it('invalidates the first StrictMode setup even if its extraction ignores cancellation', async () => {
    const image = photo()
    const stale = deferred<PhotoPaletteResult>()
    vi.mocked(extractPhotoPalette).mockReturnValueOnce(stale.promise)
    const view = renderHook(() => usePhotoPalette(image, 5), { wrapper: StrictMode })
    await act(async () => {})
    expect(view.result.current.status).toBe('ready')
    expect(extractPhotoPalette).toHaveBeenCalledTimes(2)
    expect(vi.mocked(extractPhotoPalette).mock.calls[0]![2].aborted).toBe(true)
    const state = view.result.current
    await act(async () => stale.resolve(paletteResult([...colors].reverse())))
    expect(view.result.current).toBe(state)
    view.unmount()
    expect(vi.mocked(extractPhotoPalette).mock.calls[1]![2].aborted).toBe(true)
    expect(image.release).not.toHaveBeenCalled()
  })
})
