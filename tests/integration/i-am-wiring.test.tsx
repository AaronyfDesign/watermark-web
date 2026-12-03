import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorPage } from '../../src/pages/EditorPage'
import { decodePreview } from '../../src/lib/image/decode'
import type { LoadedPhoto } from '../../src/lib/image/decode'
import { renderPreview } from '../../src/lib/image/preview'
import { downloadExport, renderExport } from '../../src/lib/image/export'
import { usePhotoPalette } from '../../src/lib/palette/use-palette'
import type { WatermarkStyleDefinition } from '../../src/styles/types'
import { testStyle } from '../fixtures/test-style'

vi.mock('../../src/lib/image/decode', () => ({ decodePreview: vi.fn() }))
vi.mock('../../src/lib/image/preview', () => ({ renderPreview: vi.fn() }))
vi.mock('../../src/lib/image/export', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/lib/image/export')>(), renderExport: vi.fn(), downloadExport: vi.fn(),
}))
vi.mock('../../src/lib/palette/use-palette', () => ({ usePhotoPalette: vi.fn(() => { throw new Error('No palette hook may mount') }) }))

// An independent five-field definition proves the shared editor does not branch on a style ID.
const normalize = (value: string) => value.replace(/[a-z]/gu, (letter) => letter.toUpperCase()).replace(/\s+/gu, ' ').trim().slice(0, 120)
const style: WatermarkStyleDefinition = {
  ...testStyle, id: 'independent-slogan', renderingStatus: 'available', metadataMode: 'orientation-only',
  defaultContent: { statement: 'SLOGAN', position: 'center', watermarkScale: 100, backing: false, backingOpacity: 50 },
  fields: [
    { key: 'statement', type: 'text', label: '宣言', maxLength: 120, normalize, preserveOnPhotoChange: true },
    { key: 'position', type: 'select', label: '位置', options: ['upper', 'center', 'lower'].map((value) => ({ label: value, value })) },
    { key: 'watermarkScale', type: 'range', label: '水印大小', min: 50, max: 150, step: 1, unit: '%' },
    { key: 'backing', type: 'toggle', label: '深色底衬' },
    { key: 'backingOpacity', type: 'range', label: '底衬不透明度', min: 0, max: 100, step: 1, unit: '%', enabledBy: 'backing' },
  ],
}
let image: LoadedPhoto
function statement() { return screen.getByRole<HTMLInputElement>('textbox', { name: '宣言' }) }
async function upload() {
  await act(async () => { fireEvent.change(screen.getByLabelText('选择本地照片'), { target: { files: [image.file] } }) })
  await waitFor(() => expect(renderPreview).toHaveBeenCalled())
}
function latest() { return vi.mocked(renderPreview).mock.calls.at(-1)! }
function noPalette() {
  expect(usePhotoPalette).not.toHaveBeenCalled()
  expect(document.querySelector('#palette-status, [data-palette-colors], [data-palette-status]')).toBeNull()
}
beforeEach(() => {
  image = { file: new File(['test'], 'slogan.jpg', { type: 'image/jpeg' }), bitmap: {} as ImageBitmap, original: { width: 6001, height: 4001 }, preview: { width: 2048, height: 1365 }, orientation: 1, metadata: {}, decodeMs: 1, decodePath: 'bitmap-resize', release: vi.fn() }
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 0))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id))
  vi.mocked(decodePreview).mockResolvedValue(image)
  vi.mocked(renderPreview).mockImplementation(async (photo, definition, _content, signal, _palette, canvas) => {
    signal.throwIfAborted()
    const layout = definition.computeLayout(photo.preview.width, photo.preview.height)
    canvas.width = layout.canvas.width; canvas.height = layout.canvas.height
    return { drawMs: 1, commitMs: 1, fontMs: 0 }
  })
  vi.mocked(renderExport).mockImplementation(async (request) => ({ blob: new Blob(['export']), layout: request.style.computeLayout(request.original.width, request.original.height), format: request.options.format, path: 'html-canvas', elapsedMs: 10 }))
  vi.mocked(downloadExport).mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('P08 shared editor input and capability wiring', () => {
  it('keeps actual word separators, Unicode, blank input and maxLength through typing and blur', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await upload()
    const input = statement()
    expect(decodePreview).toHaveBeenCalledExactlyOnceWith(image.file, expect.any(AbortSignal), 'orientation-only')
    await user.clear(input)
    await user.type(input, 'still ')
    expect(input).toHaveValue('STILL ')
    await user.type(input, 'blooming')
    expect(input).toHaveValue('STILL BLOOMING')
    await user.type(input, '   ')
    expect(input).toHaveValue('STILL BLOOMING ')
    await user.tab()
    expect(input).toHaveValue('STILL BLOOMING')
    await user.clear(input)
    await user.type(input, 'café straße 中文 👩🏽‍🚀 ')
    await user.tab()
    expect(input).toHaveValue('CAFé STRAßE 中文 👩🏽‍🚀')
    await user.clear(input)
    await user.type(input, '   ')
    await user.tab()
    expect(input).toHaveValue('')
    await user.type(input, 'a'.repeat(130))
    expect(input).toHaveValue('A'.repeat(120))
    await waitFor(() => expect(latest()[2].statement).toBe('A'.repeat(120)))
    expect(decodePreview).toHaveBeenCalledOnce()
    noPalette()
  })

  it('maps both selection endpoints and consecutive edits without relying on the style ID', async () => {
    const user = userEvent.setup()
    const view = render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await upload()
    const input = statement()
    fireEvent.input(input, { target: { value: 'still blooming' } })
    await user.click(input)
    input.setSelectionRange(6, 6)
    await user.keyboard('new ')
    expect(input).toHaveValue('STILL NEW BLOOMING')
    expect([input.selectionStart, input.selectionEnd]).toEqual([10, 10])
    input.setSelectionRange(6, 9, 'backward')
    await user.keyboard('young')
    expect(input).toHaveValue('STILL YOUNG BLOOMING')
    expect([input.selectionStart, input.selectionEnd]).toEqual([11, 11])

    fireEvent.input(input, { target: { value: '  still   blooming', selectionStart: 10, selectionEnd: 18, selectionDirection: 'backward' } })
    expect(input).toHaveValue('STILL BLOOMING')
    expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([6, 14, 'backward'])
    await user.keyboard('bright')
    expect(input).toHaveValue('STILL BRIGHT')
    expect([input.selectionStart, input.selectionEnd]).toEqual([12, 12])
    await user.keyboard('er')
    expect(input).toHaveValue('STILL BRIGHTER')
    expect([input.selectionStart, input.selectionEnd]).toEqual([14, 14])

    // Inserting an extra separator normalizes to the same state value. The
    // local selection restoration must run even when the reducer bails out.
    input.setSelectionRange(6, 6)
    await user.keyboard(' ')
    expect(input).toHaveValue('STILL BRIGHTER')
    expect([input.selectionStart, input.selectionEnd]).toEqual([6, 6])
    await user.keyboard('ever ')
    expect(input).toHaveValue('STILL EVER BRIGHTER')
    expect([input.selectionStart, input.selectionEnd]).toEqual([11, 11])
    input.setSelectionRange(0, 0)
    await user.keyboard(' ')
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 0])
    await user.keyboard('i ')
    expect(input).toHaveValue('I STILL EVER BRIGHTER')
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 2])

    await user.tab()
    const focused = document.activeElement
    view.rerender(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await waitFor(() => expect(latest()[2].statement).toBe('I STILL EVER BRIGHTER'))
    expect(document.activeElement).toBe(focused)
    expect(input).not.toHaveFocus()
    noPalette()
  })

  it('does not normalize an active IME composition and normalizes after composition ends', async () => {
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await upload()
    const input = statement()
    fireEvent.compositionStart(input)
    fireEvent.input(input, { target: { value: 'ni ' }, isComposing: true, inputType: 'insertCompositionText' })
    expect(input).toHaveValue('ni ')
    fireEvent.input(input, { target: { value: '你 café ' }, isComposing: true, inputType: 'insertCompositionText' })
    expect(input).toHaveValue('你 café ')
    fireEvent.compositionEnd(input)
    expect(input).toHaveValue('你 CAFé ')
    fireEvent.blur(input)
    expect(input).toHaveValue('你 CAFé')
    await waitFor(() => expect(latest()[2].statement).toBe('你 CAFé'))
    expect(decodePreview).toHaveBeenCalledOnce()
    noPalette()
  })

  it('tracks compositionstart when isComposing is omitted, then preserves the insertion point for typing', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await upload()
    const input = statement()
    await user.click(input)
    fireEvent.compositionStart(input)
    fireEvent.input(input, { target: { value: 'still ni blooming', selectionStart: 8, selectionEnd: 8 }, inputType: 'insertCompositionText' })
    expect(input).toHaveValue('still ni blooming')
    expect([input.selectionStart, input.selectionEnd]).toEqual([8, 8])
    fireEvent.input(input, { target: { value: 'still 你 blooming', selectionStart: 7, selectionEnd: 7 }, isComposing: false })
    expect(input).toHaveValue('still 你 blooming')
    fireEvent.compositionEnd(input)
    expect(input).toHaveValue('STILL 你 BLOOMING')
    expect([input.selectionStart, input.selectionEnd]).toEqual([7, 7])
    await user.keyboard('好')
    expect(input).toHaveValue('STILL 你好 BLOOMING')
    expect([input.selectionStart, input.selectionEnd]).toEqual([8, 8])
    await user.tab()
    await waitFor(() => expect(latest()[2].statement).toBe('STILL 你好 BLOOMING'))
    noPalette()
  })

  it('defers a blur commit until compositionend without stealing focus back', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await upload()
    const input = statement()
    await user.click(input)
    fireEvent.compositionStart(input)
    fireEvent.input(input, { target: { value: 'ni café  ' }, isComposing: true })
    await user.tab()
    const focused = document.activeElement
    expect(input).not.toHaveFocus()
    expect(input).toHaveValue('ni café  ')
    fireEvent.compositionEnd(input)
    expect(input).toHaveValue('NI CAFé')
    expect(document.activeElement).toBe(focused)
    await waitFor(() => expect(latest()[2].statement).toBe('NI CAFé'))
    noPalette()
  })

  it.each([
    { previous: 'SLOGAN', blurBeforeLoad: false },
    { previous: 'OLD COMMITTED', blurBeforeLoad: false },
    { previous: 'STILL BLOOMING', blurBeforeLoad: true },
    { previous: '', blurBeforeLoad: true },
  ])('discards the old photo composition but preserves session text after loading (previous=$previous, blurred=$blurBeforeLoad)', async ({ previous, blurBeforeLoad }) => {
    const user = userEvent.setup()
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>, { reactStrictMode: true })
    await upload()
    const input = statement()
    await user.click(input)
    fireEvent.input(input, { target: { value: previous } })
    await waitFor(() => expect(latest()[2].statement).toBe(previous))
    fireEvent.compositionStart(input)
    fireEvent.input(input, { target: { value: 'old ni  ' }, isComposing: true })
    if (blurBeforeLoad) await user.tab()
    const focused = document.activeElement
    expect(input).toHaveValue('old ni  ')

    // A fresh decode may have the same File, name and timings. Only the accepted
    // photo identity changes; preserved session text may already equal the default.
    const replacement = { ...image, bitmap: {} as ImageBitmap, release: vi.fn() }
    let finish!: (photo: LoadedPhoto) => void
    vi.mocked(decodePreview).mockReturnValueOnce(new Promise<LoadedPhoto>((resolve) => { finish = resolve }))
    fireEvent.change(screen.getByLabelText('选择本地照片'), { target: { files: [replacement.file] } })
    expect(screen.getByText('正在读取照片…')).toBeVisible()
    expect(statement()).toBe(input)
    expect(input).toHaveValue('old ni  ')
    expect(document.activeElement).toBe(focused)

    await act(async () => finish(replacement))
    const nextInput = statement()
    expect(nextInput).not.toBe(input)
    expect(nextInput).toHaveValue(previous)
    expect(nextInput).toHaveAttribute('maxlength', '120')
    expect(nextInput).not.toHaveFocus()
    if (blurBeforeLoad) expect(document.activeElement).toBe(focused)
    // A late event targeting the previous photo must not commit its candidate.
    fireEvent.compositionEnd(input)
    fireEvent.blur(input)
    await waitFor(() => {
      expect(latest()[0]).toBe(replacement)
      expect(latest()[2].statement).toBe(previous)
    })
    await user.click(screen.getByRole('button', { name: '导出并下载' }))
    expect(vi.mocked(renderExport).mock.calls.at(-1)![0].content.statement).toBe(previous)

    fireEvent.input(nextInput, { target: { value: 'still blooming' } })
    await user.click(nextInput)
    nextInput.setSelectionRange(6, 6)
    await user.keyboard('new ')
    expect(nextInput).toHaveValue('STILL NEW BLOOMING')
    expect([nextInput.selectionStart, nextInput.selectionEnd]).toEqual([10, 10])
    await user.tab()
    await waitFor(() => expect(latest()[2].statement).toBe('STILL NEW BLOOMING'))
    await user.click(screen.getByRole('button', { name: '导出并下载' }))
    expect(vi.mocked(renderExport).mock.calls.at(-1)![0].content.statement).toBe('STILL NEW BLOOMING')

    // Native isComposing can be the first composition signal; an old deferred
    // blur commit must not trim the new photo's candidate on compositionend.
    await user.click(nextInput)
    fireEvent.input(nextInput, { target: { value: 'new café  ' }, isComposing: true })
    fireEvent.compositionEnd(nextInput)
    expect(nextInput).toHaveValue('NEW CAFé ')
    await user.tab()
    expect(nextInput).toHaveValue('NEW CAFé')
    noPalette()
  })

  it.each([false, true])('preserves composition, selection and focus through rerenders and a failed replacement (blurred=%s)', async (blurBeforeLoad) => {
    const user = userEvent.setup()
    const view = render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>, { reactStrictMode: true })
    await upload()
    const input = statement()
    await user.click(input)
    fireEvent.compositionStart(input)
    fireEvent.input(input, { target: { value: 'still ni  blooming ', selectionStart: 6, selectionEnd: 8, selectionDirection: 'backward' }, isComposing: true })
    if (blurBeforeLoad) await user.tab()
    const focused = document.activeElement
    function expectPreserved() {
      expect(statement()).toBe(input)
      expect(input).toHaveValue('still ni  blooming ')
      expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([6, 8, 'backward'])
      expect(document.activeElement).toBe(focused)
    }

    fireEvent.dragOver(screen.getByRole('region', { name: '照片上传区域' }))
    view.rerender(<MemoryRouter><EditorPage style={{ ...style, fields: [...style.fields], defaultContent: { ...style.defaultContent } }} /></MemoryRouter>)
    expectPreserved()
    fireEvent.dragLeave(screen.getByRole('region', { name: '照片上传区域' }))
    expectPreserved()

    let fail!: (reason: Error) => void
    vi.mocked(decodePreview).mockReturnValueOnce(new Promise<LoadedPhoto>((_resolve, reject) => { fail = reject }))
    fireEvent.change(screen.getByLabelText('选择本地照片'), { target: { files: [image.file] } })
    expect(screen.getByText('正在读取照片…')).toBeVisible()
    expectPreserved()
    await act(async () => fail(new Error('Replacement failed')))
    expect(screen.getByRole('alert')).toHaveTextContent('Replacement failed')
    expectPreserved()
    expect(image.release).not.toHaveBeenCalled()

    // The original composition (and any deferred blur) remains usable.
    fireEvent.compositionEnd(input)
    expect(input).toHaveValue(blurBeforeLoad ? 'STILL NI BLOOMING' : 'STILL NI BLOOMING ')
    expect(document.activeElement).toBe(focused)
    if (!blurBeforeLoad) {
      expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([6, 8, 'backward'])
      await user.keyboard('你')
      expect(input).toHaveValue('STILL 你 BLOOMING ')
      await user.tab()
    }
    const expected = blurBeforeLoad ? 'STILL NI BLOOMING' : 'STILL 你 BLOOMING'
    await waitFor(() => expect(latest()[2].statement).toBe(expected))
    await user.click(screen.getByRole('button', { name: '导出并下载' }))
    expect(vi.mocked(renderExport).mock.calls.at(-1)![0].content.statement).toBe(expected)
    noPalette()
  })

  it('discards a queued caret restoration when a photo replacement commits in the same batch', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>, { reactStrictMode: true })
    await upload()
    const input = statement()
    await user.click(input)
    fireEvent.input(input, { target: { value: 'still blooming' } })
    const restore = vi.spyOn(HTMLInputElement.prototype, 'setSelectionRange')
    const replacement = { ...image, bitmap: {} as ImageBitmap, release: vi.fn() }
    vi.mocked(decodePreview).mockResolvedValueOnce(replacement)

    await act(async () => {
      fireEvent.change(screen.getByLabelText('选择本地照片'), { target: { files: [replacement.file] } })
      await Promise.resolve()
      // Normalizes to the unchanged session text and queues a local selection update
      // on the old field before React commits the newly loaded photo.
      fireEvent.input(input, { target: { value: 'still  blooming', selectionStart: 7, selectionEnd: 15, selectionDirection: 'backward' } })
    })
    expect(statement()).toHaveValue('STILL BLOOMING')
    expect(restore).not.toHaveBeenCalled()
    expect(statement()).not.toHaveFocus()
    await user.click(statement())
    statement().setSelectionRange(0, 0)
    await user.keyboard('i ')
    expect(statement()).toHaveValue('I STILL BLOOMING')
    expect([statement().selectionStart, statement().selectionEnd]).toEqual([2, 2])
    await waitFor(() => {
      expect(latest()[0]).toBe(replacement)
      expect(latest()[2].statement).toBe('I STILL BLOOMING')
    })
    noPalette()
  })

  it('uses a declared initializer only for new style sessions and keeps ordinary text photo-specific', async () => {
    const user = userEvent.setup()
    const random = vi.fn(() => 0)
    const defaults = { ...style.defaultContent, title: 'PHOTO TITLE' }
    const createInitialContent = vi.fn(() => ({ ...defaults, statement: random() < 0.5 ? 'SESSION FIRST' : 'SESSION SECOND', title: 'INITIAL TITLE' }))
    const definition: WatermarkStyleDefinition = { ...style, defaultContent: defaults, createInitialContent,
      fields: [...style.fields, { key: 'title', label: '标题', type: 'text', maxLength: 120 }] }
    const view = render(<MemoryRouter><EditorPage style={definition} /></MemoryRouter>)
    expect(createInitialContent).toHaveBeenCalledOnce()
    expect(random).toHaveBeenCalledOnce()
    await upload()
    expect(statement()).toHaveValue('SESSION FIRST')
    expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('PHOTO TITLE')
    await user.clear(statement())
    await user.type(statement(), 'my own words')
    await user.clear(screen.getByRole('textbox', { name: '标题' }))
    await user.type(screen.getByRole('textbox', { name: '标题' }), 'User title')
    const replacement = { ...image, file: new File(['new'], 'second.jpg', { type: 'image/jpeg' }), release: vi.fn() }
    vi.mocked(decodePreview).mockResolvedValueOnce(replacement)
    await act(async () => { fireEvent.change(screen.getByLabelText('选择本地照片'), { target: { files: [replacement.file] } }) })
    await waitFor(() => expect(latest()[0]).toBe(replacement))
    expect(statement()).toHaveValue('MY OWN WORDS')
    expect(screen.getByRole('textbox', { name: '标题' })).toHaveValue('PHOTO TITLE')
    expect(image.release).toHaveBeenCalledOnce()
    view.rerender(<MemoryRouter><EditorPage style={{ ...definition, fields: [...definition.fields] }} /></MemoryRouter>)
    fireEvent.dragOver(screen.getByRole('region', { name: '照片上传区域' }))
    fireEvent.dragLeave(screen.getByRole('region', { name: '照片上传区域' }))
    await user.click(screen.getByRole('button', { name: '导出并下载' }))
    expect(vi.mocked(renderExport).mock.calls.at(-1)![0].content.statement).toBe('MY OWN WORDS')
    expect(createInitialContent).toHaveBeenCalledOnce()
    expect(random).toHaveBeenCalledOnce()
    random.mockReturnValue(0.99)
    view.rerender(<MemoryRouter><EditorPage style={{ ...definition, id: 'another-session' }} /></MemoryRouter>)
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(replacement.release).toHaveBeenCalledOnce()
    expect(createInitialContent).toHaveBeenCalledTimes(2)
    expect(random).toHaveBeenCalledTimes(2)
    const next = { ...image, file: new File(['next'], 'next.jpg', { type: 'image/jpeg' }), release: vi.fn() }
    vi.mocked(decodePreview).mockResolvedValueOnce(next)
    await act(async () => { fireEvent.change(screen.getByLabelText('选择本地照片'), { target: { files: [next.file] } }) })
    await waitFor(() => expect(latest()[0]).toBe(next))
    expect(statement()).toHaveValue('SESSION SECOND')
    expect(random).toHaveBeenCalledTimes(2)
    noPalette()
  })

  it('uses preservation by declaration, not by statement key, and supports static-only definitions', async () => {
    const user = userEvent.setup()
    const definition: WatermarkStyleDefinition = { ...style,
      defaultContent: { ...style.defaultContent, caption: 'CAPTION' },
      fields: [...style.fields.map((field) => field.type === 'text' ? { ...field, preserveOnPhotoChange: false } : field),
        { key: 'caption', label: 'Caption', type: 'text', maxLength: 120, preserveOnPhotoChange: true }],
    }
    render(<MemoryRouter><EditorPage style={definition} /></MemoryRouter>)
    await upload()
    expect(statement()).toHaveValue('SLOGAN')
    await user.clear(statement())
    await user.type(statement(), 'photo words')
    const caption = screen.getByRole('textbox', { name: 'Caption' })
    await user.clear(caption)
    await user.type(caption, '  Keep café 中文  ')
    const replacement = { ...image, bitmap: {} as ImageBitmap, release: vi.fn() }
    vi.mocked(decodePreview).mockResolvedValueOnce(replacement)
    await act(async () => { fireEvent.change(screen.getByLabelText('选择本地照片'), { target: { files: [replacement.file] } }) })
    await waitFor(() => expect(latest()[0]).toBe(replacement))
    expect(statement()).toHaveValue('SLOGAN')
    expect(screen.getByRole('textbox', { name: 'Caption' })).toHaveValue('  Keep café 中文  ')
    expect(latest()[2]).toEqual({ ...definition.defaultContent, caption: '  Keep café 中文  ' })
    expect(image.release).toHaveBeenCalledOnce()
    noPalette()
  })

  it.each([0, 50, 100])('wires declared range dependency and opacity %s through the independent style preview and export', async (backingOpacity) => {
    const user = userEvent.setup()
    render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await upload()
    const opacity = screen.getByRole('slider', { name: '底衬不透明度' })
    const toggle = screen.getByRole('switch', { name: '深色底衬' })
    expect(opacity).toBeDisabled()
    expect(opacity).toHaveValue('50')
    expect(opacity).toHaveAttribute('min', '0')
    expect(opacity).toHaveAttribute('max', '100')
    expect(opacity).toHaveAttribute('step', '1')
    expect(screen.getByRole('slider', { name: '水印大小' })).toBeEnabled()
    await user.click(toggle)
    expect(opacity).toBeEnabled()
    fireEvent.change(opacity, { target: { value: String(backingOpacity) } })
    await waitFor(() => expect(latest()[2]).toEqual({ ...style.defaultContent, backing: true, backingOpacity }))
    expect(typeof latest()[2].backingOpacity).toBe('number')
    await user.click(screen.getByRole('button', { name: '导出并下载' }))
    expect(vi.mocked(renderExport).mock.calls.at(-1)![0].content).toBe(latest()[2])
    await user.click(toggle)
    expect(opacity).toBeDisabled()
    expect(opacity).toHaveValue(String(backingOpacity))
    await waitFor(() => expect(latest()[2]).toEqual({ ...style.defaultContent, backing: false, backingOpacity }))
    await user.click(toggle)
    expect(opacity).toBeEnabled()
    expect(opacity).toHaveValue(String(backingOpacity))
    expect(decodePreview).toHaveBeenCalledOnce()
    noPalette()
  })

  it('uses a stable empty palette through edits and unrelated renders without cancelling an active export', async () => {
    const user = userEvent.setup()
    const view = render(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    await upload()
    const empty = latest()[4]
    expect(Object.isFrozen(empty)).toBe(true)
    await user.selectOptions(screen.getByRole('combobox', { name: '位置' }), JSON.stringify('lower'))
    fireEvent.change(screen.getByRole('slider', { name: '水印大小' }), { target: { value: '150' } })
    const toggle = screen.getByRole('switch', { name: '深色底衬' })
    toggle.focus()
    await user.keyboard(' ')
    expect(toggle).toBeChecked()
    await waitFor(() => expect(latest()[2]).toEqual({ ...style.defaultContent, position: 'lower', watermarkScale: 150, backing: true }))
    expect(latest()[4]).toBe(empty)
    expect(screen.getByText('最终尺寸').nextElementSibling).toHaveTextContent('6001 × 4001 px')
    expect(screen.queryByText('含白框最终尺寸')).not.toBeInTheDocument()
    let finish!: () => void
    vi.mocked(downloadExport).mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    await user.click(screen.getByRole('button', { name: '导出并下载' }))
    const [request, signal] = vi.mocked(renderExport).mock.calls[0]!
    expect(request.palette).toBe(empty)
    expect(request.content).toBe(latest()[2])
    fireEvent.dragOver(screen.getByRole('region', { name: '照片上传区域' }))
    view.rerender(<MemoryRouter><EditorPage style={style} /></MemoryRouter>)
    expect(signal.aborted).toBe(false)
    await act(async () => finish())
    expect(screen.getByText(/已生成并发起下载/)).toBeVisible()
    fireEvent.dragLeave(screen.getByRole('region', { name: '照片上传区域' }))
    expect(screen.getByText(/已生成并发起下载/)).toBeVisible()
    expect(decodePreview).toHaveBeenCalledOnce()
    noPalette()
    view.unmount()
    expect(image.release).toHaveBeenCalledOnce()
  })
})
