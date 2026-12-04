import { Blob as NodeBlob } from 'node:buffer'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../../src/App'
import { EditorPage } from '../../src/pages/EditorPage'
import { decodeOriginal, decodePreview } from '../../src/lib/image/decode'
import type { LoadedPhoto } from '../../src/lib/image/decode'
import { renderPreview } from '../../src/lib/image/preview'
import type { PreviewTimings } from '../../src/lib/image/preview'
import { downloadExport, exportDimensions, renderExport } from '../../src/lib/image/export'
import type { ExportResult } from '../../src/lib/image/export'
import { usePhotoPalette } from '../../src/lib/palette/use-palette'
import { extractPhotoPalette } from '../../src/lib/palette/photo-palette'
import type { PhotoPaletteResult } from '../../src/lib/palette/photo-palette'
import { iAmSloganStyle as style } from '../../src/styles/i-am-slogan/definition'
import { createIAmInitialContent } from '../../src/styles/i-am-slogan/content'
import { poetryOfNatureStyle } from '../../src/styles/poetry-of-nature/definition'
import type { StyleContent, WatermarkStyleDefinition } from '../../src/styles/types'
import { collectUiMicrocopyViolations, uiMicrocopyRules } from '../assertions/ui-microcopy'

vi.mock('../../src/lib/image/decode', () => ({ decodePreview: vi.fn(), decodeOriginal: vi.fn() }))
vi.mock('../../src/lib/image/preview', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/lib/image/preview')>(), renderPreview: vi.fn(),
}))
vi.mock('../../src/lib/image/export', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/lib/image/export')>(), renderExport: vi.fn(), downloadExport: vi.fn(),
}))
vi.mock('../../src/lib/palette/use-palette', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/palette/use-palette')>()
  return { ...actual, usePhotoPalette: vi.fn(actual.usePhotoPalette) }
})
vi.mock('../../src/lib/palette/photo-palette', () => ({ extractPhotoPalette: vi.fn() }))

const defaults = { statement: 'SLOGAN', position: 'center', watermarkScale: 100, backing: false, backingOpacity: 50 }
const exif = { photographedAt: '2026.12.02 09:30:05', equipment: 'NIKON Z 8', focalLength: '61mm', aperture: 'f/5.0', shutterSpeed: '1/50', iso: 'ISO5000' }
const exifLabels = { photographedAt: '拍摄时间', equipment: '器材名称', focalLength: '焦距', aperture: '光圈', shutterSpeed: '快门', iso: 'ISO' }
const colors = Object.freeze(['#123456', '#345678', '#56789a', '#789abc', '#9abcde'])
const frames = new Map<number, FrameRequestCallback>()
const timings: PreviewTimings = { drawMs: 4, commitMs: 1, fontMs: 2 }
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
let frameId = 0
let photoId = 0

function makeContext(canvas: HTMLCanvasElement) {
  return {
    canvas, font: '16px sans-serif', fillStyle: '', strokeStyle: '', lineWidth: 1,
    setLineDash: vi.fn(), letterSpacing: '0px', wordSpacing: '0px',
    globalAlpha: 1, globalCompositeOperation: 'source-over', textAlign: 'left', textBaseline: 'alphabetic',
    drawImage: vi.fn(), fillRect: vi.fn(), clearRect: vi.fn(), strokeRect: vi.fn(),
    fillText: vi.fn<CanvasRenderingContext2D['fillText']>(), strokeText: vi.fn(), save: vi.fn(), restore: vi.fn(),
    beginPath: vi.fn(), closePath: vi.fn(), rect: vi.fn(), clip: vi.fn(),
    moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), fill: vi.fn(),
    translate: vi.fn(), scale: vi.fn(), setTransform: vi.fn(), resetTransform: vi.fn(),
    measureText: vi.fn(function (this: { font: string }, value: string) {
      const fontSize = Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 16)
      return { width: Array.from(value).length * fontSize * 0.6, actualBoundingBoxAscent: fontSize * 0.8, actualBoundingBoxDescent: fontSize * 0.2 }
    }),
    getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) })),
  }
}
let contexts: Map<HTMLCanvasElement, ReturnType<typeof makeContext>>
function photo(name = 'slogan.jpg', metadata: StyleContent = {}): LoadedPhoto {
  return {
    file: new File(['photo'], name, { type: 'image/jpeg' }), bitmap: {} as ImageBitmap,
    original: { width: 6001, height: 4001 }, preview: { width: 2048, height: 1365 }, orientation: 1,
    metadata, decodeMs: ++photoId, decodePath: 'bitmap-resize', release: vi.fn(),
  }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((success, failure) => { resolve = success; reject = failure })
  return { promise, resolve, reject }
}
function noHints() { expect(collectUiMicrocopyViolations(document, uiMicrocopyRules)).toEqual([]) }
function noPalette() {
  expect(usePhotoPalette).not.toHaveBeenCalled()
  expect(extractPhotoPalette).not.toHaveBeenCalled()
  expect(Worker).not.toHaveBeenCalled()
  expect(document.querySelector('#palette-status, [data-palette-status], [data-palette-colors]')).toBeNull()
  expect(screen.queryByRole('combobox', { name: '主色块数量' })).not.toBeInTheDocument()
  expect(screen.queryByText(/正在提取主色|已提取.*主色|主色提取失败/)).not.toBeInTheDocument()
  noHints()
}
function statement() {
  const field = style.fields.find((candidate) => candidate.key === 'statement')!
  return screen.getByRole<HTMLInputElement>('textbox', { name: field.label })
}
function previewCanvas() { return screen.getByRole<HTMLCanvasElement>('img', { name: '当前照片的水印编辑预览' }) }
function latestPreview() {
  const call = vi.mocked(renderPreview).mock.calls.at(-1)
  if (!call) throw new Error('No preview has been rendered')
  return { photo: call[0], style: call[1], content: call[2], signal: call[3], palette: call[4], canvas: call[5] }
}
async function interact(task: Promise<unknown>) {
  await vi.advanceTimersByTimeAsync(0)
  await task
  await act(async () => {})
}
function setupUser() { return userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) }
async function upload(user: ReturnType<typeof setupUser>, image: LoadedPhoto) {
  await interact(user.upload(screen.getByLabelText('选择本地照片'), image.file))
  noHints()
}
async function frame() {
  await act(async () => {
    const pending = [...frames.values()]
    frames.clear()
    for (const callback of pending) callback(0)
  })
  noHints()
}
function renderEditor(definition: WatermarkStyleDefinition = style, reactStrictMode = false) {
  return render(<MemoryRouter><EditorPage style={definition} /></MemoryRouter>, { reactStrictMode })
}

beforeEach(() => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  frames.clear()
  contexts = new Map()
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => frames.delete(id)))
  vi.stubGlobal('Worker', vi.fn())
  vi.stubGlobal('OffscreenCanvas', undefined)
  vi.stubGlobal('createImageBitmap', vi.fn())
  vi.spyOn(URL, 'createObjectURL')
  vi.spyOn(URL, 'revokeObjectURL')
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let context = contexts.get(this)
    if (!context) { context = makeContext(this); contexts.set(this, context) }
    return context as unknown as CanvasRenderingContext2D
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(() => { throw new Error('Unexpected encoding in mocked editor test') })
  Object.defineProperty(document, 'fonts', { configurable: true, value: {
    load: vi.fn().mockResolvedValue([{ family: 'Inter' }]), ready: Promise.resolve(),
  } })
  vi.mocked(decodePreview).mockReset()
  vi.mocked(decodeOriginal).mockReset()
  vi.mocked(renderPreview).mockReset().mockImplementation(async (image, definition, _content, signal, _palette, target) => {
    signal.throwIfAborted()
    const layout = definition.computeLayout(image.preview.width, image.preview.height)
    target.width = layout.canvas.width; target.height = layout.canvas.height
    return timings
  })
  vi.mocked(renderExport).mockReset().mockImplementation(async (request) => {
    const size = exportDimensions(request.original, request.options.scale)
    return { blob: new Blob(['export'], { type: request.options.format }), layout: request.style.computeLayout(size.width, size.height), format: request.options.format, path: 'html-canvas', elapsedMs: 12 }
  })
  vi.mocked(downloadExport).mockReset().mockResolvedValue(undefined)
  vi.mocked(usePhotoPalette).mockClear()
  vi.mocked(extractPhotoPalette).mockReset().mockImplementation(async () => ({
    colors, clusters: [], mode: 'worker', sample: { width: 96, height: 64 }, computeMs: 2, totalMs: 4,
  }))
})
afterEach(() => {
  try {
    cleanup()
    expect(frames.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(createImageBitmap).not.toHaveBeenCalled()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    for (const canvas of contexts.keys()) expect([canvas.width, canvas.height]).toEqual([0, 0])
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
    else Reflect.deleteProperty(document, 'fonts')
  }
})

describe('P08 field-driven I AM editor', () => {
  it('imports orientation only, rejects polluted EXIF content, and exposes exactly five controls without a palette hook', async () => {
    const metadata = Object.freeze({ ...exif, title: 'forged title', statement: 'forged statement', position: 'lower', watermarkScale: 150, backing: true, backingOpacity: 100, paletteCount: 4, GPSLatitude: 42, XMP: 'private' })
    const image = photo('private-exif.jpg', metadata)
    const pending = deferred<PhotoPaletteResult>()
    vi.mocked(extractPhotoPalette).mockReturnValue(pending.promise)
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    const user = setupUser()
    renderEditor()
    noPalette()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    await upload(user, image)
    expect(decodePreview).toHaveBeenCalledExactlyOnceWith(image.file, expect.any(AbortSignal), 'orientation-only')
    expect(vi.mocked(decodePreview).mock.calls[0]).toHaveLength(3)
    const controls = screen.getByRole('complementary', { name: '照片设置' }).querySelector('.editor-fields')!
    expect(controls.querySelectorAll('input, select')).toHaveLength(5)
    expect(statement()).toHaveAttribute('id', 'editor-text-statement')
    expect(statement()).toHaveAttribute('maxlength', '120')
    expect(statement()).toHaveValue('SLOGAN')
    expect(statement()).not.toHaveAttribute('readonly')
    const position = screen.getByRole('combobox', { name: '位置' })
    expect(position).toHaveAttribute('id', 'editor-select-position')
    expect(position).toHaveValue(JSON.stringify('center'))
    expect(within(position).getAllByRole('option').map((option) => [option.textContent, option.getAttribute('value')])).toEqual([
      ['上部', JSON.stringify('upper')], ['居中', JSON.stringify('center')], ['下部', JSON.stringify('lower')],
    ])
    const size = screen.getByRole('slider', { name: '水印大小' })
    expect(size).toHaveAttribute('id', 'editor-range-watermarkScale')
    expect(size).toHaveAttribute('min', '50')
    expect(size).toHaveAttribute('max', '150')
    expect(size).toHaveAttribute('step', '1')
    expect(size).toHaveValue('100')
    const backing = screen.getByRole('switch', { name: '深色底衬' })
    expect(backing).toHaveAttribute('id', 'editor-toggle-backing')
    expect(backing).toHaveAttribute('type', 'checkbox')
    expect(backing).not.toBeChecked()
    const opacity = screen.getByRole('slider', { name: '底衬不透明度' })
    expect(opacity).toHaveAttribute('id', 'editor-range-backingOpacity')
    expect(opacity).toHaveAttribute('min', '0')
    expect(opacity).toHaveAttribute('max', '100')
    expect(opacity).toHaveAttribute('step', '1')
    expect(opacity).toHaveValue('50')
    expect(opacity.closest('label')?.querySelector('output')).toHaveTextContent('50%')
    expect(opacity).toBeDisabled()
    for (const control of [statement(), position, size, backing]) expect(control).toBeEnabled()
    for (const control of [statement(), position, size, backing, opacity]) {
      expect(control.closest('label')).toHaveAttribute('for', control.id)
      expect(control).not.toHaveAccessibleDescription()
      expect(control).not.toHaveAttribute('aria-describedby')
    }
    for (const label of ['标题', ...Object.values(exifLabels), '主色块数量', 'I AM', '前缀']) expect(screen.queryByLabelText(label)).not.toBeInTheDocument()
    await frame()
    expect(latestPreview().content).toEqual(defaults)
    expect(latestPreview().photo).toBe(image)
    expect(latestPreview().palette).toEqual([])
    expect([previewCanvas().width, previewCanvas().height]).toEqual([2048, 1365])
    expect(previewCanvas()).not.toHaveAttribute('data-palette-colors')
    const button = screen.getByRole('button', { name: '导出并下载' })
    expect(button).toBeEnabled()
    await interact(user.click(button))
    expect(renderExport).toHaveBeenCalledOnce()
    const request = vi.mocked(renderExport).mock.calls[0]![0]
    expect(request.content).toBe(latestPreview().content)
    expect(request.content).toEqual(defaults)
    expect(request.palette).toEqual([])
    expect(request).not.toHaveProperty('metadata')
    expect(metadata.statement).toBe('forged statement')
    expect(downloadExport).toHaveBeenCalledOnce()
    noPalette()
  })

  it('does not reveal editable fields or export on a failed first import and can retry', async () => {
    const image = photo()
    vi.mocked(decodePreview).mockRejectedValueOnce(new Error('图片解码失败')).mockResolvedValueOnce(image)
    const user = setupUser()
    renderEditor()
    await upload(user, image)
    expect(screen.getByRole('alert')).toHaveTextContent('图片解码失败')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '导出并下载' })).not.toBeInTheDocument()
    expect(renderPreview).not.toHaveBeenCalled()
    noPalette()
    await upload(user, image)
    await frame()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(statement()).toHaveValue('SLOGAN')
    expect(screen.getByRole('button', { name: '导出并下载' })).toBeEnabled()
    expect(decodePreview).toHaveBeenCalledTimes(2)
    expect(vi.mocked(decodePreview).mock.calls.every((call) => call.length === 3 && call[2] === 'orientation-only')).toBe(true)
    noPalette()
  })

  it('accepts actual character-by-character spaces instead of joining words and trims only on blur', async () => {
    const image = photo()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    const user = setupUser()
    renderEditor()
    await upload(user, image)
    await frame()
    const canvas = previewCanvas()
    await interact(user.clear(statement()))
    await interact(user.type(statement(), 'still'))
    await interact(user.type(statement(), ' '))
    expect(statement()).toHaveFocus()
    expect(statement()).toHaveValue('STILL ')
    await frame()
    await interact(user.type(statement(), 'blooming'))
    await frame()
    expect(statement()).toHaveValue('STILL BLOOMING')
    expect(latestPreview().content.statement).toBe('STILL BLOOMING')
    await interact(user.type(statement(), '   '))
    expect(statement().value).toMatch(/^STILL BLOOMING\s+$/u)
    await interact(user.tab())
    await frame()
    expect(statement()).toHaveValue('STILL BLOOMING')
    expect(latestPreview().content.statement).toBe('STILL BLOOMING')
    expect(previewCanvas()).toBe(canvas)
    expect(decodePreview).toHaveBeenCalledOnce()
    expect(decodeOriginal).not.toHaveBeenCalled()
    expect(HTMLCanvasElement.prototype.toBlob).not.toHaveBeenCalled()
    noPalette()
  })

  it('keeps the caret between words through consecutive lowercase inserts and range replacement', async () => {
    const image = photo()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    const user = setupUser()
    renderEditor()
    await upload(user, image)
    const input = statement()
    fireEvent.input(input, { target: { value: 'still blooming' } })
    await interact(user.click(input))
    input.setSelectionRange(6, 6)
    await interact(user.keyboard('new '))
    expect(input).toHaveValue('STILL NEW BLOOMING')
    expect([input.selectionStart, input.selectionEnd]).toEqual([10, 10])
    await interact(user.keyboard('day '))
    expect(input).toHaveValue('STILL NEW DAY BLOOMING')
    expect([input.selectionStart, input.selectionEnd]).toEqual([14, 14])

    input.setSelectionRange(6, 13, 'backward')
    await interact(user.keyboard('bright'))
    expect(input).toHaveValue('STILL BRIGHT BLOOMING')
    expect([input.selectionStart, input.selectionEnd]).toEqual([12, 12])
    await interact(user.keyboard('er'))
    expect(input).toHaveValue('STILL BRIGHTER BLOOMING')
    expect([input.selectionStart, input.selectionEnd]).toEqual([14, 14])
    expect(input).toHaveFocus()
    await frame()
    expect(latestPreview().content.statement).toBe('STILL BRIGHTER BLOOMING')
    expect(decodePreview).toHaveBeenCalledOnce()
    noPalette()
  })

  it.each(['e\u0301', '👩🏽‍🚀', '🇨🇳', '1\uFE0F\u20E3'])('keeps a complete %s when typed exactly at the UTF-16 cap', async (grapheme) => {
    const image = photo()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    const user = setupUser()
    renderEditor()
    await upload(user, image)
    const input = statement()
    await interact(user.clear(input))
    const prefix = 'A'.repeat(120 - grapheme.length)
    await interact(user.paste(prefix))
    await interact(user.keyboard(grapheme))
    const expected = prefix + grapheme.replace('e', 'E')
    expect(input).toHaveValue(expected)
    expect([input.selectionStart, input.selectionEnd]).toEqual([120, 120])
    await interact(user.tab())
    await frame()
    expect(input).toHaveValue(expected)
    expect(latestPreview().content.statement).toBe(expected)
    noPalette()
  })

  it('retains a pending emoji surrogate only as a draft, completes it or removes it on blur', async () => {
    const image = photo()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    const user = setupUser()
    renderEditor()
    await upload(user, image)
    const input = statement()
    await interact(user.clear(input))
    await interact(user.keyboard('hi \uD83C'))
    expect(input).toHaveValue('HI \uD83C')
    expect([input.selectionStart, input.selectionEnd]).toEqual([4, 4])
    await interact(user.keyboard('\uDF31'))
    expect(input).toHaveValue('HI 🌱')
    await interact(user.tab())
    expect(input).toHaveValue('HI 🌱')

    await interact(user.clear(input))
    await interact(user.paste('A'.repeat(119)))
    await interact(user.keyboard('\uD83C'))
    expect(input).toHaveValue('A'.repeat(119) + '\uD83C')
    await interact(user.tab())
    await frame()
    expect(input).toHaveValue('A'.repeat(119))
    expect(latestPreview().content.statement).toBe('A'.repeat(119))
    noPalette()
  })

  it.each(['e\u0301', '👩🏽‍🚀', '🇨🇳', '1\uFE0F\u20E3'])('does not let native paste clipping split the final %s grapheme', async (grapheme) => {
    const image = photo()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    const user = setupUser()
    renderEditor()
    await upload(user, image)
    const input = statement()
    await interact(user.clear(input))
    await interact(user.paste('a'.repeat(119) + grapheme + 'z'))
    expect(input).toHaveValue('A'.repeat(119))
    expect([input.selectionStart, input.selectionEnd]).toEqual([119, 119])
    await interact(user.tab())
    await frame()
    expect(latestPreview().content.statement).toBe('A'.repeat(119))
    noPalette()
  })

  it.each(['e\u0301', '👩🏽‍🚀'])('keeps the full IME candidate until the %s boundary can be normalized at composition end', async (grapheme) => {
    const image = photo()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    const user = setupUser()
    renderEditor()
    await upload(user, image)
    await frame()
    const input = statement()
    await interact(user.click(input))
    const raw = 'a'.repeat(119) + grapheme
    fireEvent.compositionStart(input)
    expect(input).not.toHaveAttribute('maxlength')
    // Some IMEs omit isComposing on the final input before compositionend.
    fireEvent.input(input, { target: { value: raw }, isComposing: false, inputType: 'insertCompositionText' })
    expect(input).toHaveValue(raw)
    expect(latestPreview().content.statement).toBe('SLOGAN')
    fireEvent.compositionEnd(input)
    expect(input).toHaveAttribute('maxlength', '120')
    expect(input).toHaveValue('A'.repeat(119))
    expect([input.selectionStart, input.selectionEnd]).toEqual([119, 119])
    await interact(user.tab())
    await frame()
    expect(latestPreview().content.statement).toBe('A'.repeat(119))
    expect(decodePreview).toHaveBeenCalledOnce()
    noPalette()
  })

  it.each([
    ['  hello   世界 🌱  ', 'HELLO 世界 🌱'],
    ['café straße 👩🏽‍🚀 中文', 'CAFé STRAßE 👩🏽‍🚀 中文'],
    ['a'.repeat(160), 'A'.repeat(120)],
    ['   ', ''],
  ])('supports real Unicode, long and empty input %j without decode or palette work', async (input, expected) => {
    const image = photo()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    const user = setupUser()
    renderEditor()
    await upload(user, image)
    await frame()
    await interact(user.clear(statement()))
    await interact(user.type(statement(), input))
    await interact(user.tab())
    await frame()
    expect(statement()).toHaveValue(expected)
    expect(statement().value.length).toBeLessThanOrEqual(120)
    expect(latestPreview().content).toEqual({ ...defaults, statement: expected })
    await interact(user.click(screen.getByRole('button', { name: '导出并下载' })))
    expect(vi.mocked(renderExport).mock.calls[0]![0].content).toBe(latestPreview().content)
    expect(vi.mocked(renderExport).mock.calls[0]![0].palette).toEqual([])
    if (!expected) {
      await interact(user.type(statement(), 'back again'))
      await frame()
      expect(latestPreview().content.statement).toBe('BACK AGAIN')
    }
    expect(decodePreview).toHaveBeenCalledOnce()
    expect(decodeOriginal).not.toHaveBeenCalled()
    noPalette()
  })

  it('changes all three positions, 50/100/150% scale and backing independently on the same preview', async () => {
    const image = photo()
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    const user = setupUser()
    renderEditor()
    await upload(user, image)
    await frame()
    const canvas = previewCanvas()
    let expected = { ...defaults }
    for (const position of ['upper', 'center', 'lower']) {
      const sequence = Number(canvas.dataset.renderSequence)
      await interact(user.selectOptions(screen.getByRole('combobox', { name: '位置' }), JSON.stringify(position)))
      await frame()
      expected = { ...expected, position }
      expect(latestPreview().content).toEqual(expected)
      expect(Number(canvas.dataset.renderSequence)).toBe(sequence + 1)
    }
    for (const watermarkScale of [50, 100, 150]) {
      fireEvent.change(screen.getByRole('slider', { name: '水印大小' }), { target: { value: String(watermarkScale) } })
      await frame()
      expected = { ...expected, watermarkScale }
      expect(latestPreview().content).toEqual(expected)
      expect(typeof latestPreview().content.watermarkScale).toBe('number')
    }
    for (const backing of [true, false, true]) {
      await interact(user.click(screen.getByRole('switch', { name: '深色底衬' })))
      await frame()
      expected = { ...expected, backing }
      expect(latestPreview().content).toEqual(expected)
      expect(screen.getByRole('switch', { name: '深色底衬' })).toHaveProperty('checked', backing)
    }
    expect(previewCanvas()).toBe(canvas)
    expect([canvas.width, canvas.height]).toEqual([2048, 1365])
    expect(latestPreview().palette).toEqual([])
    const content = latestPreview().content
    await interact(user.click(screen.getByRole('button', { name: '导出并下载' })))
    const request = vi.mocked(renderExport).mock.calls[0]![0]
    expect(request.content).toBe(content)
    expect(request.style.render).toBe(style.render)
    expect(request.style.computeLayout).toBe(style.computeLayout)
    expect(request.palette).toBe(latestPreview().palette)
    expect(request.file).toBe(image.file)
    expect(request.original).toBe(image.original)
    expect(style.defaultContent).toEqual(defaults)
    expect(decodePreview).toHaveBeenCalledOnce()
    expect(decodeOriginal).not.toHaveBeenCalled()
    noPalette()
  })

  describe.each([false, true])('session initialization (StrictMode=%s)', (strict) => {
    it.each([[0, 'SLOGAN'], [0.5, 'DEFAULT'], [0.99, 'whatever it takes']] as const)('initializes %s as %j only at mount, not during uploads, rerenders, preview or export', async (value, expected) => {
      const random = vi.fn(() => value)
      const createInitialContent = vi.fn(() => createIAmInitialContent(random))
      const definition = { ...style, createInitialContent }
      const first = photo('initial.jpg')
      const second = photo('replacement.jpg')
      const pending = deferred<LoadedPhoto>()
      vi.mocked(decodePreview).mockRejectedValueOnce(new Error('first failure')).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(second)
      const user = setupUser()
      const view = renderEditor(definition, strict)
      // React development StrictMode may invoke a mount initializer twice.
      const mountCalls = strict ? 2 : 1
      const expectNoReroll = () => {
        expect(random).toHaveBeenCalledTimes(mountCalls)
        expect(createInitialContent).toHaveBeenCalledTimes(mountCalls)
      }
      expectNoReroll()
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
      view.rerender(<MemoryRouter><EditorPage style={{ ...definition, fields: [...definition.fields] }} /></MemoryRouter>)
      fireEvent.dragOver(screen.getByRole('region', { name: '照片上传区域' }))
      fireEvent.dragLeave(screen.getByRole('region', { name: '照片上传区域' }))
      await upload(user, first)
      expect(screen.getByRole('alert')).toHaveTextContent('first failure')
      expectNoReroll()
      await upload(user, first)
      expect(screen.getByText('正在读取照片…')).toBeVisible()
      expectNoReroll()
      await act(async () => pending.resolve(first))
      await frame()
      expect(statement()).toHaveValue(expected)
      expect(latestPreview().content).toEqual({ ...defaults, statement: expected })
      const canvas = previewCanvas()
      await interact(user.selectOptions(screen.getByRole('combobox', { name: '位置' }), JSON.stringify('lower')))
      await frame()
      expectNoReroll()
      await upload(user, second)
      await frame()
      expect(statement()).toHaveValue(expected)
      expect(latestPreview().content).toEqual({ ...defaults, statement: expected, position: 'lower' })
      expect(first.release).toHaveBeenCalledOnce()
      expect([canvas.width, canvas.height]).toEqual([0, 0])
      await interact(user.click(screen.getByRole('button', { name: '导出并下载' })))
      expect(vi.mocked(renderExport).mock.calls.at(-1)![0].content).toBe(latestPreview().content)
      expectNoReroll()
      view.unmount()
      expect(second.release).toHaveBeenCalledOnce()
      const nextValue = value === 0 ? 0.5 : 0
      random.mockReturnValue(nextValue)
      const next = photo('new-session.jpg')
      vi.mocked(decodePreview).mockResolvedValueOnce(next)
      renderEditor(definition, strict)
      expect(random).toHaveBeenCalledTimes(mountCalls * 2)
      await upload(user, next)
      await frame()
      expect(statement()).toHaveValue(nextValue === 0.5 ? 'DEFAULT' : 'SLOGAN')
      expect(random).toHaveBeenCalledTimes(mountCalls * 2)
      noPalette()
    })
  })

  it.each([0, 50, 100])('enables the opacity slider only when backing is on and preserves opacity %s across toggles and replacements', async (backingOpacity) => {
    const first = photo('first.jpg')
    const second = photo('second.jpg')
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const user = setupUser()
    renderEditor()
    await upload(user, first)
    await frame()
    const canvas = previewCanvas()
    const opacity = screen.getByRole<HTMLInputElement>('slider', { name: '底衬不透明度' })
    const backing = screen.getByRole('switch', { name: '深色底衬' })
    expect(opacity).toBeDisabled()
    expect(opacity).toHaveValue('50')
    backing.focus()
    await interact(user.tab())
    expect(opacity).not.toHaveFocus()
    await interact(user.click(backing))
    expect(opacity).toBeEnabled()
    await interact(user.tab())
    expect(opacity).toHaveFocus()
    fireEvent.change(opacity, { target: { value: String(backingOpacity) } })
    await frame()
    expect(opacity).toHaveValue(String(backingOpacity))
    expect(opacity.closest('label')?.querySelector('output')).toHaveTextContent(`${backingOpacity}%`)
    expect(latestPreview().content).toEqual({ ...defaults, backing: true, backingOpacity })
    expect(typeof latestPreview().content.backingOpacity).toBe('number')
    await interact(user.click(screen.getByRole('button', { name: '导出并下载' })))
    expect(vi.mocked(renderExport).mock.calls.at(-1)![0].content).toBe(latestPreview().content)
    await interact(user.click(backing))
    await frame()
    expect(opacity).toBeDisabled()
    expect(opacity).toHaveValue(String(backingOpacity))
    expect(latestPreview().content).toEqual({ ...defaults, backing: false, backingOpacity })
    expect(previewCanvas()).toBe(canvas)
    await upload(user, second)
    await frame()
    const retained = screen.getByRole('slider', { name: '底衬不透明度' })
    expect(retained).toBeDisabled()
    expect(retained).toHaveValue(String(backingOpacity))
    await interact(user.click(screen.getByRole('switch', { name: '深色底衬' })))
    await frame()
    expect(retained).toBeEnabled()
    expect(latestPreview().content).toEqual({ ...defaults, backing: true, backingOpacity })
    expect(latestPreview().photo).toBe(second)
    expect(first.release).toHaveBeenCalledOnce()
    noPalette()
  })

  it.each(['my own words', 'café 世界 👩🏽‍🚀', ''])('preserves committed user input %j on upload and export instead of restoring a random candidate', async (value) => {
    const first = photo('first.jpg')
    const second = photo('second.jpg')
    const random = vi.fn(() => 0.99)
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const user = setupUser()
    renderEditor({ ...style, createInitialContent: () => createIAmInitialContent(random) })
    await upload(user, first)
    expect(statement()).toHaveValue('whatever it takes')
    await interact(user.clear(statement()))
    if (value) await interact(user.type(statement(), value))
    await interact(user.tab())
    const expected = value.replace(/[a-z]/gu, (letter) => letter.toUpperCase())
    await frame()
    expect(statement()).toHaveValue(expected)
    await upload(user, second)
    await frame()
    expect(statement()).toHaveValue(expected)
    expect(latestPreview().content).toEqual({ ...defaults, statement: expected })
    await interact(user.click(screen.getByRole('button', { name: '导出并下载' })))
    expect(vi.mocked(renderExport).mock.calls.at(-1)![0].content.statement).toBe(expected)
    expect(random).toHaveBeenCalledOnce()
    expect(first.release).toHaveBeenCalledOnce()
    noPalette()
  })

  it('retains the last good I AM preview after a failed replacement and recovers without palette work', async () => {
    const first = photo()
    const recovered = photo('recovered.jpg')
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockRejectedValueOnce(new Error('图片解码失败：文件损坏')).mockResolvedValueOnce(recovered)
    const user = setupUser()
    const view = renderEditor()
    await upload(user, first)
    await interact(user.clear(statement()))
    await interact(user.type(statement(), 'keep my words'))
    await frame()
    const canvas = previewCanvas()
    const content = latestPreview().content
    const snapshot = { ...canvas.dataset }
    await upload(user, photo('broken.jpg'))
    expect(screen.getByRole('alert')).toHaveTextContent('图片解码失败：文件损坏')
    expect(statement()).toHaveValue('KEEP MY WORDS')
    expect(previewCanvas()).toBe(canvas)
    expect({ ...canvas.dataset }).toEqual(snapshot)
    expect(latestPreview().content).toBe(content)
    expect(first.release).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '导出并下载' })).toBeEnabled()
    await upload(user, recovered)
    await frame()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(statement()).toHaveValue('KEEP MY WORDS')
    expect(latestPreview().content).toEqual(content)
    expect(first.release).toHaveBeenCalledOnce()
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    expect(previewCanvas()).not.toBe(canvas)
    expect(latestPreview().photo).toBe(recovered)
    expect(decodePreview).toHaveBeenCalledTimes(3)
    view.unmount()
    expect(recovered.release).toHaveBeenCalledOnce()
    noPalette()
  })

  it('releases replaced and unmounted resources, cancels stale preview/export and ignores late work', async () => {
    const first = photo('same.jpg')
    const second = { ...photo('same.jpg'), original: { width: 4001, height: 6001 }, preview: { width: 1365, height: 2048 }, orientation: 6 }
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const user = setupUser()
    const view = renderEditor()
    await upload(user, first)
    await frame()
    const oldCanvas = previewCanvas()
    const preview = deferred<PreviewTimings>()
    vi.mocked(renderPreview).mockReturnValueOnce(preview.promise)
    await interact(user.type(statement(), '!'))
    await frame()
    const oldPreviewSignal = latestPreview().signal
    const exported = deferred<ExportResult>()
    vi.mocked(renderExport).mockReturnValueOnce(exported.promise)
    await interact(user.click(screen.getByRole('button', { name: '导出并下载' })))
    const [oldRequest, oldExportSignal] = vi.mocked(renderExport).mock.calls[0]!
    await upload(user, second)
    expect(first.release).toHaveBeenCalledOnce()
    expect(oldPreviewSignal.aborted).toBe(true)
    expect(oldExportSignal.aborted).toBe(true)
    expect(vi.mocked(decodePreview).mock.calls[0]![1].aborted).toBe(true)
    expect([oldCanvas.width, oldCanvas.height]).toEqual([0, 0])
    const canvas = previewCanvas()
    expect(canvas).not.toBe(oldCanvas)
    expect(statement()).toHaveValue('SLOGAN!')
    await frame()
    expect(latestPreview().content.statement).toBe('SLOGAN!')
    expect([canvas.width, canvas.height]).toEqual([1365, 2048])
    expect(latestPreview().photo).toBe(second)
    const committed = { ...canvas.dataset }
    await act(async () => {
      preview.resolve({ drawMs: 999, commitMs: 999, fontMs: 999 })
      exported.resolve({ blob: new Blob(['stale']), layout: oldRequest.style.computeLayout(6001, 4001), format: 'image/jpeg', path: 'html-canvas', elapsedMs: 999 })
    })
    expect({ ...canvas.dataset }).toEqual(committed)
    expect(downloadExport).not.toHaveBeenCalled()
    expect(screen.queryByText(/已生成并发起下载/)).not.toBeInTheDocument()
    view.unmount()
    expect(second.release).toHaveBeenCalledOnce()
    expect(first.release).toHaveBeenCalledOnce()
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    expect(vi.mocked(renderPreview).mock.calls.every((call) => call[3].aborted)).toBe(true)
    expect(vi.mocked(decodePreview).mock.calls.every((call) => call[1].aborted)).toBe(true)
    noPalette()
  })

  it('releases a decoder result that arrives after leaving the I AM route', async () => {
    const image = photo()
    const pending = deferred<LoadedPhoto>()
    vi.mocked(decodePreview).mockReturnValueOnce(pending.promise)
    const user = setupUser()
    const view = renderEditor()
    await upload(user, image)
    expect(screen.getByRole('status')).toHaveTextContent('正在读取照片')
    const signal = vi.mocked(decodePreview).mock.calls[0]![1]
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => pending.resolve(image))
    expect(image.release).toHaveBeenCalledOnce()
    expect(renderPreview).not.toHaveBeenCalled()
    expect(renderExport).not.toHaveBeenCalled()
    noPalette()
  })

  it('leaves Poetry title case, spacing, composition and focus under native input control', async () => {
    const image = photo('poetry.jpg', exif)
    vi.mocked(decodePreview).mockResolvedValueOnce(image)
    const user = setupUser()
    const view = render(<MemoryRouter><EditorPage style={poetryOfNatureStyle} /></MemoryRouter>)
    await upload(user, image)
    await frame()
    const title = screen.getByRole<HTMLInputElement>('textbox', { name: '标题' })
    expect(title).not.toHaveFocus()
    await interact(user.clear(title))
    await interact(user.type(title, '  Poetry  nature  '))
    title.setSelectionRange(10, 10)
    await interact(user.keyboard('of '))
    expect(title).toHaveValue('  Poetry  of nature  ')
    expect([title.selectionStart, title.selectionEnd]).toEqual([13, 13])
    title.setSelectionRange(2, 8, 'backward')
    await interact(user.keyboard('Soft'))
    expect(title).toHaveValue('  Soft  of nature  ')
    expect([title.selectionStart, title.selectionEnd]).toEqual([6, 6])
    const restore = vi.spyOn(title, 'setSelectionRange')
    fireEvent.compositionStart(title)
    fireEvent.input(title, { target: { value: '  诗 café  ' }, isComposing: true })
    fireEvent.compositionEnd(title)
    expect(title).toHaveValue('  诗 café  ')
    expect(restore).not.toHaveBeenCalled()
    await interact(user.tab())
    const focused = document.activeElement
    expect(title).not.toHaveFocus()
    view.rerender(<MemoryRouter><EditorPage style={poetryOfNatureStyle} /></MemoryRouter>)
    await frame()
    expect(title).toHaveValue('  诗 café  ')
    expect(document.activeElement).toBe(focused)
    expect(restore).not.toHaveBeenCalled()
    expect(latestPreview().content.title).toBe('  诗 café  ')
    expect(extractPhotoPalette).toHaveBeenCalledOnce()
    for (const [key, label] of Object.entries(exifLabels)) {
      const input = screen.getByRole('textbox', { name: label })
      expect(input).toHaveValue(exif[key as keyof typeof exif])
      expect(input).not.toHaveAttribute('readonly')
      expect(input).toBeEnabled()
    }
  })

  it('resets the actual Poetry title and refreshes EXIF on photo change rather than inheriting I AM preservation', async () => {
    const first = photo('poetry-first.jpg', exif)
    const second = photo('poetry-second.jpg', { equipment: 'NEXT CAMERA' })
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const user = setupUser()
    renderEditor(poetryOfNatureStyle)
    await upload(user, first)
    await frame()
    const title = screen.getByRole('textbox', { name: '标题' })
    await interact(user.clear(title))
    await interact(user.type(title, '  My own poem 中文  '))
    await interact(user.selectOptions(screen.getByRole('combobox', { name: '主色块数量' }), '4'))
    await frame()
    expect(title).toHaveValue('  My own poem 中文  ')
    await upload(user, second)
    await frame()
    expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('POETRY OF NATURE')
    expect(latestPreview().content).toEqual({ ...poetryOfNatureStyle.defaultContent, equipment: 'NEXT CAMERA', paletteCount: 4 })
    expect(first.release).toHaveBeenCalledOnce()
    expect(decodePreview).toHaveBeenNthCalledWith(2, second.file, expect.any(AbortSignal))
    expect(screen.queryByRole('slider', { name: '底衬不透明度' })).not.toBeInTheDocument()
  })

  it('switches I AM → Poetry → I AM with isolated fields, decoder modes, palette jobs and resources', async () => {
    const first = photo('first.jpg', exif)
    const poetry = photo('poetry.jpg', exif)
    const last = photo('last.jpg', { ...exif, statement: 'metadata must not leak' })
    vi.mocked(decodePreview).mockResolvedValueOnce(first).mockResolvedValueOnce(poetry).mockResolvedValueOnce(last)
    const user = setupUser()
    const router = createMemoryRouter([{ path: '*', element: <App /> }], { initialEntries: ['/editor/i-am-slogan'] })
    render(<RouterProvider router={router} />)
    await upload(user, first)
    await interact(user.clear(statement()))
    await interact(user.type(statement(), 'my own statement'))
    await interact(user.click(screen.getByRole('switch', { name: '深色底衬' })))
    await frame()
    noPalette()
    const firstCanvas = previewCanvas()
    await act(async () => { await router.navigate('/editor/poetry-of-nature') })
    expect(first.release).toHaveBeenCalledOnce()
    expect([firstCanvas.width, firstCanvas.height]).toEqual([0, 0])
    expect(screen.getByRole('heading', { level: 1, name: 'POETRY OF NATURE' })).toBeVisible()
    expect(document.getElementById('editor-text-statement')).not.toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    await upload(user, poetry)
    await frame()
    expect(vi.mocked(decodePreview).mock.calls[1]).toEqual([poetry.file, expect.any(AbortSignal)])
    expect(usePhotoPalette).toHaveBeenCalled()
    expect(extractPhotoPalette).toHaveBeenCalledExactlyOnceWith(poetry, 5, expect.any(AbortSignal))
    const paletteSignal = vi.mocked(extractPhotoPalette).mock.calls[0]![2]
    for (const [key, label] of Object.entries(exifLabels)) {
      const input = screen.getByRole('textbox', { name: label })
      expect(input).not.toHaveAttribute('readonly')
      expect(input).toBeEnabled()
      expect(input).toHaveValue(exif[key as keyof typeof exif])
    }
    expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('POETRY OF NATURE')
    expect(latestPreview().content).toEqual({ ...poetryOfNatureStyle.defaultContent, ...exif })
    expect(previewCanvas()).toHaveAttribute('data-palette-colors', JSON.stringify(colors))
    const poetryCanvas = previewCanvas()
    const hookCalls = vi.mocked(usePhotoPalette).mock.calls.length
    await act(async () => { await router.navigate('/editor/i-am-slogan') })
    expect(poetry.release).toHaveBeenCalledOnce()
    expect(paletteSignal.aborted).toBe(true)
    expect([poetryCanvas.width, poetryCanvas.height]).toEqual([0, 0])
    expect(vi.mocked(usePhotoPalette).mock.calls).toHaveLength(hookCalls)
    await upload(user, last)
    await frame()
    expect(vi.mocked(decodePreview).mock.calls[2]).toEqual([last.file, expect.any(AbortSignal), 'orientation-only'])
    expect(vi.mocked(usePhotoPalette).mock.calls).toHaveLength(hookCalls)
    expect(extractPhotoPalette).toHaveBeenCalledOnce()
    expect(latestPreview().content).toEqual(defaults)
    expect(latestPreview().palette).toEqual([])
    expect(statement()).toHaveValue('SLOGAN')
    expect(screen.getByRole('switch', { name: '深色底衬' })).not.toBeChecked()
    expect(screen.getByRole('slider', { name: '底衬不透明度' })).toBeDisabled()
    expect(screen.getByRole('slider', { name: '底衬不透明度' })).toHaveValue('50')
    expect(document.querySelector('#palette-status, [data-palette-colors]')).toBeNull()
    expect(screen.queryByLabelText('标题')).not.toBeInTheDocument()
    noHints()
    await act(async () => { await router.navigate('/') })
    expect(last.release).toHaveBeenCalledOnce()
    expect(screen.getAllByRole('article')).toHaveLength(2)
  })
})

// Exercise the actual shared rendering services as well as the editor request wiring.
describe('P08 shared preview/export renderer', () => {
  it.each(['  still   blooming  ', '  hello 世界 🌱  ', 'a'.repeat(160), '   '])('normalizes render-time content %j with the same renderer and releases only its own buffers', async (statement) => {
    const previewService = await vi.importActual<typeof import('../../src/lib/image/preview')>('../../src/lib/image/preview')
    const exportService = await vi.importActual<typeof import('../../src/lib/image/export')>('../../src/lib/image/export')
    const image = { ...photo(), original: { width: 4001, height: 6001 }, preview: { width: 1365, height: 2048 }, orientation: 6 }
    const original = { bitmap: {} as ImageBitmap, dimensions: image.original, release: vi.fn() }
    vi.mocked(decodeOriginal).mockResolvedValueOnce(original)
    const encodeSizes: number[][] = []
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(function (this: HTMLCanvasElement, callback, type) {
      encodeSizes.push([this.width, this.height])
      expect(original.release).toHaveBeenCalledOnce()
      callback(new NodeBlob([new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70])], { type }) as unknown as Blob)
    })
    const draw = vi.fn(style.render)
    const layout = vi.fn(style.computeLayout)
    const fonts = vi.fn(style.fonts)
    const definition = { ...style, render: draw, computeLayout: layout, fonts }
    const content = Object.freeze({ ...defaults, statement, position: 'upper', watermarkScale: 150, backing: true })
    const palette = Object.freeze([])
    const signal = new AbortController().signal
    const canvas = document.createElement('canvas')
    try {
      await previewService.renderPreview(image, definition, content, signal, palette, canvas)
      expect([canvas.width, canvas.height]).toEqual([1365, 2048])
      const result = await exportService.renderExport({ file: image.file, original: image.original, style: definition, content, palette, options: { format: 'image/jpeg', scale: 100, quality: 92 } }, signal)
      expect(result.layout.canvas).toEqual(image.original)
      expect(result.layout.photo).toEqual({ x: 0, y: 0, ...image.original })
      expect(encodeSizes).toEqual([[4001, 6001]])
      expect(draw).toHaveBeenCalledTimes(2)
      expect(fonts).toHaveBeenCalledTimes(2)
      expect(draw.mock.calls[0]![0].fonts).toBe(fonts.mock.results[0]!.value)
      expect(draw.mock.calls[1]![0].fonts).toBe(fonts.mock.results[1]!.value)
      expect(layout.mock.calls).toEqual([[1365, 2048], [4001, 6001]])
      const expected = statement.replace(/[a-z]/g, (letter) => letter.toUpperCase()).replace(/\s+/gu, ' ').trim().slice(0, 120)
      for (const [request] of draw.mock.calls) {
        expect(request.content).toBe(content)
        expect(request.palette).toBe(palette)
        expect(request.signal).toBe(signal)
        const context = contexts.get(request.context.canvas as HTMLCanvasElement)!
        expect(context).toBeDefined()
        const texts = context.fillText.mock.calls.map(([text]) => text)
        expect(texts).toEqual(expected ? ['I AM', expected] : ['I AM'])
        expect([request.context.canvas.width, request.context.canvas.height]).toEqual([0, 0])
      }
      expect(draw.mock.calls[0]![0].bitmap).toBe(image.bitmap)
      expect(draw.mock.calls[1]![0].bitmap).toBe(original.bitmap)
      expect(original.release).toHaveBeenCalledOnce()
      expect(image.release).not.toHaveBeenCalled()
      expect(decodeOriginal).toHaveBeenCalledExactlyOnceWith(image.file, signal)
      expect(content.statement).toBe(statement)
      noPalette()
    } finally {
      canvas.width = 0; canvas.height = 0
    }
  })
})
