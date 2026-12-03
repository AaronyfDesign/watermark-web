import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLayoutEffect } from 'react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExportPanel } from '../../src/components/ExportPanel'
import type { LoadedPhoto } from '../../src/lib/image/decode'
import {
  DEFAULT_EXPORT_OPTIONS, downloadExport, exportDimensions, exportFilename, EXPORT_SCALES, renderExport,
} from '../../src/lib/image/export'
import type { ExportRequest, ExportResult } from '../../src/lib/image/export'
import { poetryOfNatureStyle as style } from '../../src/styles/poetry-of-nature/definition'
import { iAmSloganStyle } from '../../src/styles/i-am-slogan/definition'
import { testStyle } from '../fixtures/test-style'
import { collectUiMicrocopyViolations, uiMicrocopyRules } from '../assertions/ui-microcopy'

vi.mock('../../src/lib/image/export', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/image/export')>()
  return { ...actual, renderExport: vi.fn<typeof actual.renderExport>(), downloadExport: vi.fn<typeof actual.downloadExport>() }
})

const renderMock = vi.mocked(renderExport)
const downloadMock = vi.mocked(downloadExport)
type Props = ComponentProps<typeof ExportPanel>
const palette = Object.freeze(['#345344', '#8b997a', '#c5c1a5', '#e6e0c9'])

function photo(name = 'original.jpg'): LoadedPhoto {
  return Object.freeze({
    file: new File(['original photo'], name, { type: 'image/jpeg' }),
    bitmap: document.createElement('canvas'),
    original: Object.freeze({ width: 6001, height: 4001 }),
    preview: Object.freeze({ width: 2048, height: 1365 }),
    orientation: 1, metadata: Object.freeze({ equipment: 'Original camera' }),
    decodeMs: 12, decodePath: 'canvas-fallback', release: vi.fn(),
  })
}

function props(overrides: Partial<Props> = {}): Props {
  return {
    photo: photo(), style, content: Object.freeze({ ...style.defaultContent, title: 'Keep this title' }),
    palette, ready: true, loading: false, ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((success, failure) => { resolve = success; reject = failure })
  return { promise, resolve, reject }
}

function exportResult(request: ExportRequest, overrides: Partial<ExportResult> = {}): ExportResult {
  const size = exportDimensions(request.original, request.options.scale)
  return {
    blob: new Blob(['encoded photo'], { type: request.options.format }),
    layout: request.style.computeLayout(size.width, size.height),
    format: request.options.format, path: 'offscreen', elapsedMs: 1234.56, ...overrides,
  }
}

function job(index = 0) {
  const call = renderMock.mock.calls[index]
  if (!call || !call[2]) throw new Error(`Export job ${index} with progress callback is missing`)
  return { request: call[0], signal: call[1], progress: call[2] }
}

function panel() { return screen.getByRole('region', { name: '导出设置' }) }
function scaleControl() { return screen.getByRole('combobox', { name: '尺寸比例' }) }
function formatControl() { return screen.getByRole('combobox', { name: '导出格式' }) }
function qualityControl() { return screen.getByRole('slider', { name: 'JPEG 质量' }) }
function exportButton() { return within(panel()).getByRole('button') }
function expectNoHints() { expect(collectUiMicrocopyViolations(document, uiMicrocopyRules)).toEqual([]) }
function progressStatus() {
  expectNoHints()
  // <output> has an implicit status role; the export phase is the explicit one.
  const statuses = panel().querySelectorAll<HTMLElement>('p.editor-status[role="status"]')
  expect(statuses).toHaveLength(1)
  expect(statuses[0]).toBeVisible()
  return statuses[0]!
}
function receipt() { return panel().querySelector<HTMLElement>('.export-receipt') }

function expectBusy() {
  expectNoHints()
  expect(panel()).toHaveAttribute('aria-busy', 'true')
  expect(exportButton()).toBeDisabled()
  expect(exportButton()).toHaveAccessibleName('导出中…')
  expect(scaleControl()).toBeDisabled()
  expect(formatControl()).toBeDisabled()
  expect(qualityControl()).toBeDisabled()
  expect(receipt()).not.toBeInTheDocument()
}

async function clickExport() {
  await act(async () => { fireEvent.click(exportButton()) })
  expectNoHints()
}

beforeEach(() => {
  renderMock.mockReset().mockImplementation(async (request) => exportResult(request))
  downloadMock.mockReset().mockResolvedValue(undefined)
})
afterEach(cleanup)

const scaleCases = [
  { scale: 100, width: 6001, height: 4001, canvasWidth: 6361, canvasHeight: 6293 },
  { scale: 75, width: 4501, height: 3001, canvasWidth: 4771, canvasHeight: 4721 },
  { scale: 50, width: 3001, height: 2001, canvasWidth: 3181, canvasHeight: 3147 },
  { scale: 25, width: 1500, height: 1000, canvasWidth: 1590, canvasHeight: 1574 },
] as const

describe('export controls and real dimension/filename utilities', () => {
  it('renders nothing without a photo and never starts work on mount', () => {
    const view = render(<ExportPanel {...props({ photo: null })} />)
    expect(view.container).toBeEmptyDOMElement()
    expect(renderMock).not.toHaveBeenCalled()
    expect(downloadMock).not.toHaveBeenCalled()
  })

  it('starts at 100%, JPEG and quality 92, and submits the original file without preview resources', async () => {
    const initial = props()
    render(<ExportPanel {...initial} />)
    expect(screen.getByRole('heading', { level: 2, name: '导出设置' })).toBeVisible()
    expectNoHints()
    expect(scaleControl()).toHaveValue('100')
    expect(formatControl()).toHaveValue('image/jpeg')
    expect(qualityControl()).toHaveValue('92')
    expect(qualityControl()).toBeEnabled()
    expect(qualityControl()).toHaveAttribute('min', '10')
    expect(qualityControl()).toHaveAttribute('max', '100')
    expect(qualityControl()).toHaveAttribute('step', '1')
    expect(qualityControl()).not.toHaveAttribute('aria-describedby')
    expect(qualityControl()).not.toHaveAccessibleDescription()
    expect(panel()).toHaveAttribute('aria-busy', 'false')
    expect(exportButton()).toBeEnabled()
    expect(renderMock).not.toHaveBeenCalled()
    expect(within(scaleControl()).getAllByRole('option').map((option) => option.textContent))
      .toEqual(['100% · 原始尺寸', '75%', '50%', '25%'])
    expect(within(formatControl()).getAllByRole('option').map((option) => option.textContent)).toEqual(['JPEG', 'PNG'])
    expect(EXPORT_SCALES).toEqual([100, 75, 50, 25])
    expect(DEFAULT_EXPORT_OPTIONS).toEqual({ scale: 100, format: 'image/jpeg', quality: 92 })
    expect(vi.isMockFunction(exportDimensions)).toBe(false)
    expect(vi.isMockFunction(exportFilename)).toBe(false)

    await clickExport()
    const { request, signal } = job()
    expect(renderMock).toHaveBeenCalledOnce()
    expect(request).toEqual({
      file: initial.photo!.file, original: initial.photo!.original,
      style, content: initial.content, palette: initial.palette,
      options: { scale: 100, format: 'image/jpeg', quality: 92 },
    })
    expect(request.file).toBe(initial.photo!.file)
    expect(request.original).toBe(initial.photo!.original)
    expect(request.content).toBe(initial.content)
    expect(request.palette).toBe(initial.palette)
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal.aborted).toBe(false)
    expect(downloadMock).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), 'original-poetry-of-nature-100pct.jpg', signal)
    expect(initial.photo!.release).not.toHaveBeenCalled()
    expect(receipt()).toHaveTextContent('已生成并发起下载')
  })

  it.each(scaleCases)('recomputes photo and framed layout from original pixels at $scale%', async ({ scale, width, height, canvasWidth, canvasHeight }) => {
    const initial = props()
    const user = userEvent.setup()
    render(<ExportPanel {...initial} />)
    await user.selectOptions(scaleControl(), String(scale))
    expect(scaleControl()).toHaveValue(String(scale))
    expect(exportDimensions(initial.photo!.original, scale)).toEqual({ width, height })
    expect(style.computeLayout(width, height).canvas).toEqual({ width: canvasWidth, height: canvasHeight })
    expect(screen.getByText('照片区域').nextElementSibling).toHaveTextContent(`${width} × ${height} px`)
    expect(screen.getByText('含白框最终尺寸').nextElementSibling).toHaveTextContent(`${canvasWidth} × ${canvasHeight} px`)
    expect(renderMock).not.toHaveBeenCalled()

    await clickExport()
    expect(job().request.options).toEqual({ scale, format: 'image/jpeg', quality: 92 })
    expect(downloadMock).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), `original-poetry-of-nature-${scale}pct.jpg`, job().signal)
    expect(receipt()).toHaveAttribute('data-export-filename', `original-poetry-of-nature-${scale}pct.jpg`)
    expect(receipt()).toHaveAttribute('data-export-photo', `${width}x${height}`)
    expect(receipt()).toHaveAttribute('data-export-canvas', `${canvasWidth}x${canvasHeight}`)
  })

  it('disables quality for PNG, preserves its JPEG value, and uses the real sanitized PNG filename', async () => {
    const initial = props({ photo: photo('trip:original.WEBP') })
    const user = userEvent.setup()
    render(<ExportPanel {...initial} />)
    fireEvent.change(qualityControl(), { target: { value: '67' } })
    const dimensions = screen.getByText('含白框最终尺寸').nextElementSibling?.textContent
    await user.selectOptions(formatControl(), 'image/png')
    expect(qualityControl()).toBeDisabled()
    expect(qualityControl()).toHaveValue('67')
    expect(qualityControl()).not.toHaveAttribute('aria-describedby')
    expect(qualityControl()).not.toHaveAccessibleDescription()
    expectNoHints()
    await user.click(qualityControl())
    await user.keyboard('{ArrowRight}')
    expect(qualityControl()).toHaveValue('67')
    expect(screen.getByText('含白框最终尺寸').nextElementSibling).toHaveTextContent(dimensions!)

    await clickExport()
    expect(job().request.options).toEqual({ scale: 100, format: 'image/png', quality: 67 })
    expect(downloadMock).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), 'trip_original-poetry-of-nature-100pct.png', job().signal)
    expect(receipt()).toHaveAttribute('data-export-format', 'image/png')
    await user.selectOptions(formatControl(), 'image/jpeg')
    expect(qualityControl()).toBeEnabled()
    expect(qualityControl()).toHaveValue('67')
    expect(receipt()).not.toBeInTheDocument()
  })

  it.each([
    { ready: false, loading: false }, { ready: true, loading: true }, { ready: false, loading: true },
  ])('blocks export while ready=$ready / loading=$loading and enables it after readiness', async (state) => {
    const initial = props(state)
    const view = render(<ExportPanel {...initial} />)
    expect(exportButton()).toBeDisabled()
    expect(screen.queryByText('等待当前照片的主色处理完成后即可导出。')).not.toBeInTheDocument()
    expectNoHints()
    await clickExport()
    expect(renderMock).not.toHaveBeenCalled()
    expect(downloadMock).not.toHaveBeenCalled()
    view.rerender(<ExportPanel {...initial} ready loading={false} />)
    expect(exportButton()).toBeEnabled()
    expect(renderMock).not.toHaveBeenCalled()
    await clickExport()
    expect(renderMock).toHaveBeenCalledOnce()
    expect(receipt()).toHaveTextContent('已生成并发起下载')
  })

  it('locks all controls through rendering and downloading, including same-batch repeated clicks', async () => {
    const rendering = deferred<ExportResult>()
    const downloading = deferred<void>()
    renderMock.mockReturnValueOnce(rendering.promise)
    downloadMock.mockReturnValueOnce(downloading.promise)
    const user = userEvent.setup()
    render(<ExportPanel {...props()} />)
    const button = exportButton()
    // All events run before React commits disabled=true: the ref guard must also work.
    act(() => { fireEvent.click(button); fireEvent.click(button); fireEvent.click(button) })
    expect(renderMock).toHaveBeenCalledOnce()
    expectBusy()
    expect(progressStatus()).toHaveAttribute('role', 'status')
    expect(progressStatus().textContent).toBe('正在重新解码原始照片…')
    await user.selectOptions(scaleControl(), '25')
    await user.selectOptions(formatControl(), 'image/png')
    await user.click(qualityControl())
    await user.keyboard('{ArrowRight}')
    await user.click(button)
    expect(scaleControl()).toHaveValue('100')
    expect(formatControl()).toHaveValue('image/jpeg')
    expect(qualityControl()).toHaveValue('92')
    expect(job().signal.aborted).toBe(false)
    expect(renderMock).toHaveBeenCalledOnce()
    for (const [phase, message] of [['drawing', '正在按目标像素绘制…'], ['encoding', '正在编码导出文件…']] as const) {
      act(() => job().progress(phase))
      expect(progressStatus().textContent).toBe(message)
      expectBusy()
    }
    expect(downloadMock).not.toHaveBeenCalled()
    const result = exportResult(job().request)
    await act(async () => rendering.resolve(result))
    expect(downloadMock).toHaveBeenCalledExactlyOnceWith(result.blob, 'original-poetry-of-nature-100pct.jpg', job().signal)
    expect(progressStatus().textContent).toBe('正在交给浏览器下载…')
    expectBusy()
    await user.click(button)
    expect(renderMock).toHaveBeenCalledOnce()
    expect(downloadMock).toHaveBeenCalledOnce()
    await act(async () => downloading.resolve())
    expect(panel()).toHaveAttribute('aria-busy', 'false')
    expect(exportButton()).toBeEnabled()
    expect(scaleControl()).toBeEnabled()
    expect(formatControl()).toBeEnabled()
    expect(qualityControl()).toBeEnabled()
    expect(screen.queryByText(/请勿重复提交/)).not.toBeInTheDocument()
    expect(receipt()).toHaveTextContent('已生成并发起下载')
  })
})

describe('P08 I AM shared export panel', () => {
  describe.each(['image/jpeg', 'image/png'] as const)('%s', (format) => {
    it.each(scaleCases)('exports unframed original photo pixels at $scale% with no palette', async ({ scale, width, height }) => {
      const content = Object.freeze({ statement: '我的世界 🌱 STILL BLOOMING', position: 'lower', watermarkScale: 150, backing: true })
      const initial = props({ style: iAmSloganStyle, content, palette: Object.freeze([]) })
      const user = userEvent.setup()
      render(<ExportPanel {...initial} />)
      expect(exportButton()).toBeEnabled()
      expect(renderMock).not.toHaveBeenCalled()
      expect(within(scaleControl()).getAllByRole('option').map((option) => option.getAttribute('value'))).toEqual(['100', '75', '50', '25'])
      expect(qualityControl()).toHaveValue('92')
      fireEvent.change(qualityControl(), { target: { value: '73' } })
      await user.selectOptions(scaleControl(), String(scale))
      await user.selectOptions(formatControl(), format)
      if (format === 'image/png') expect(qualityControl()).toBeDisabled()
      else expect(qualityControl()).toBeEnabled()
      expect(qualityControl()).toHaveValue('73')
      expect(exportDimensions(initial.photo!.original, scale)).toEqual({ width, height })
      expect(iAmSloganStyle.computeLayout(width, height).canvas).toEqual({ width, height })
      expect(iAmSloganStyle.computeLayout(width, height).photo).toEqual({ x: 0, y: 0, width, height })
      expect(screen.getByText('照片区域').nextElementSibling).toHaveTextContent(`${width} × ${height} px`)
      expect(screen.queryByText('含白框最终尺寸')).not.toBeInTheDocument()
      expectNoHints()
      await clickExport()
      const { request, signal } = job()
      expect(renderMock).toHaveBeenCalledOnce()
      expect(request).toEqual({
        file: initial.photo!.file, original: initial.photo!.original, style: iAmSloganStyle,
        content, palette: [], options: { scale, format, quality: 73 },
      })
      expect(request.content).toBe(content)
      expect(request.palette).toBe(initial.palette)
      expect(request.style.render).toBe(iAmSloganStyle.render)
      expect(request.style.computeLayout).toBe(iAmSloganStyle.computeLayout)
      expect(request).not.toHaveProperty('metadata')
      expect(request).not.toHaveProperty('bitmap')
      const extension = format === 'image/jpeg' ? 'jpg' : 'png'
      expect(downloadMock).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), `original-i-am-slogan-${scale}pct.${extension}`, signal)
      expect(receipt()).toHaveAttribute('data-export-photo', `${width}x${height}`)
      expect(receipt()).toHaveAttribute('data-export-canvas', `${width}x${height}`)
      expect(receipt()).toHaveAttribute('data-export-format', format)
      expect(initial.photo!.release).not.toHaveBeenCalled()
    })
  })

  it.each([
    { statement: 'A NEW STATEMENT' }, { position: 'upper' }, { watermarkScale: 50 }, { backing: true },
  ])('invalidates an in-flight export when I AM content changes: %j', async (change) => {
    const pending = deferred<ExportResult>()
    renderMock.mockReturnValueOnce(pending.promise)
    const initial = props({ style: iAmSloganStyle, content: iAmSloganStyle.defaultContent, palette: Object.freeze([]) })
    const view = render(<ExportPanel {...initial} />)
    await clickExport()
    const old = job()
    const nextContent = Object.freeze({ ...initial.content, ...change })
    view.rerender(<ExportPanel {...initial} content={nextContent} />)
    expect(old.signal.aborted).toBe(true)
    expect(exportButton()).toBeDisabled()
    await act(async () => pending.resolve(exportResult(old.request)))
    expect(downloadMock).not.toHaveBeenCalled()
    expect(receipt()).not.toBeInTheDocument()
    expect(exportButton()).toBeEnabled()
    await clickExport()
    expect(job(1).request.content).toBe(nextContent)
    expect(job(1).request.palette).toBe(initial.palette)
    expect(job(1).request.style).toBe(iAmSloganStyle)
    expect(downloadMock).toHaveBeenCalledOnce()
    expect(initial.content).toEqual(iAmSloganStyle.defaultContent)
  })
})

const changes: { name: string; update: (initial: Props) => Props }[] = [
  { name: 'photo (same filename, new source)', update: (initial) => ({ ...initial, photo: { ...photo(initial.photo!.file.name), original: { width: 4033, height: 3025 } } }) },
  { name: 'text', update: (initial) => ({ ...initial, content: Object.freeze({ ...initial.content, title: 'Latest title' }) }) },
  { name: 'palette', update: (initial) => ({ ...initial, palette: Object.freeze([...initial.palette].reverse()) }) },
  { name: 'loading', update: (initial) => ({ ...initial, loading: true }) },
  { name: 'readiness', update: (initial) => ({ ...initial, ready: false }) },
  { name: 'style', update: (initial) => ({ ...initial, style: testStyle }) },
]

describe.each(['render', 'download'] as const)('%s failures and retry', (stage) => {
  it.each([new Error('Export service failed'), 'non-Error failure'])('preserves photo, content, palette and options after %s, then retries successfully', async (reason) => {
    const initial = props()
    const user = userEvent.setup()
    render(<ExportPanel {...initial} />)
    await user.selectOptions(scaleControl(), '50')
    fireEvent.change(qualityControl(), { target: { value: '68' } })
    await user.selectOptions(formatControl(), 'image/png')
    if (stage === 'render') renderMock.mockRejectedValueOnce(reason)
    else downloadMock.mockRejectedValueOnce(reason)
    await clickExport()
    const failed = job()
    expect(screen.getByRole('alert').textContent).toBe(reason instanceof Error ? reason.message : '导出失败。')
    expect(screen.getByRole('alert')).toBeVisible()
    expectNoHints()
    expect(exportButton()).toHaveAccessibleName('重试导出')
    expect(exportButton()).toBeEnabled()
    expect(panel()).toHaveAttribute('aria-busy', 'false')
    expect(receipt()).not.toBeInTheDocument()
    expect(scaleControl()).toHaveValue('50')
    expect(scaleControl()).toBeEnabled()
    expect(formatControl()).toHaveValue('image/png')
    expect(formatControl()).toBeEnabled()
    expect(qualityControl()).toHaveValue('68')
    expect(qualityControl()).toBeDisabled()
    expect(initial.photo!.release).not.toHaveBeenCalled()
    expect(initial.content.title).toBe('Keep this title')
    expect(downloadMock).toHaveBeenCalledTimes(stage === 'render' ? 0 : 1)

    const retrying = deferred<ExportResult>()
    renderMock.mockReturnValueOnce(retrying.promise)
    await clickExport()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expectBusy()
    const retry = job(1)
    expect(renderMock).toHaveBeenCalledTimes(2)
    expect(retry.signal).not.toBe(failed.signal)
    expect(retry.signal.aborted).toBe(false)
    expect(retry.request).toEqual(failed.request)
    expect(retry.request.file).toBe(initial.photo!.file)
    expect(retry.request.original).toBe(initial.photo!.original)
    expect(retry.request.content).toBe(initial.content)
    expect(retry.request.palette).toBe(initial.palette)
    expect(retry.request.options).toBe(failed.request.options)
    expect(retry.request.options).toEqual({ scale: 50, format: 'image/png', quality: 68 })
    const result = exportResult(retry.request)
    await act(async () => retrying.resolve(result))
    expect(downloadMock).toHaveBeenCalledTimes(stage === 'render' ? 1 : 2)
    expect(downloadMock).toHaveBeenLastCalledWith(result.blob, 'original-poetry-of-nature-50pct.png', retry.signal)
    expect(receipt()).toHaveAttribute('data-export-format', 'image/png')
    expect(receipt()).toHaveTextContent('original-poetry-of-nature-50pct.png')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(exportButton()).toHaveAccessibleName('导出并下载')
    expect(exportButton()).toBeEnabled()
    expect(initial.photo!.release).not.toHaveBeenCalled()
  })
})

describe.each(['render', 'download'] as const)('cancellation during %s', (stage) => {
  describe.each(changes)('$name changes', ({ update }) => {
    it.each(['resolve', 'reject'] as const)('waits for uninterruptible work to %s without publishing stale downloads, errors or receipts', async (outcome) => {
      const initial = props()
      const rendering = deferred<ExportResult>()
      const downloading = deferred<void>()
      if (stage === 'render') renderMock.mockReturnValueOnce(rendering.promise)
      else downloadMock.mockReturnValueOnce(downloading.promise)
      const user = userEvent.setup()
      const view = render(<ExportPanel {...initial} />)
      await clickExport()
      const old = job()
      const oldResult = exportResult(old.request, { elapsedMs: 999999 })
      expect(old.signal.aborted).toBe(false)
      expectBusy()
      expect(downloadMock).toHaveBeenCalledTimes(stage === 'render' ? 0 : 1)

      const changed = update(initial)
      view.rerender(<ExportPanel {...changed} />)
      expect(old.signal.aborted).toBe(true)
      expect(progressStatus().textContent).toBe('正在释放已取消的导出…')
      expectBusy()
      act(() => { old.progress('drawing'); old.progress('encoding') })
      expect(progressStatus().textContent).toBe('正在释放已取消的导出…')

      // Even if readiness returns, native encode/download work still owns the slot.
      const current = { ...changed, ready: true, loading: false }
      view.rerender(<ExportPanel {...current} />)
      expectBusy()
      await user.click(exportButton())
      act(() => { fireEvent.click(exportButton()); fireEvent.click(exportButton()) })
      expect(renderMock).toHaveBeenCalledOnce()
      expect(downloadMock).toHaveBeenCalledTimes(stage === 'render' ? 0 : 1)
      await act(async () => {
        if (stage === 'render') {
          if (outcome === 'resolve') rendering.resolve(oldResult)
          else rendering.reject(new Error('Obsolete rendering failure'))
        } else if (outcome === 'resolve') downloading.resolve()
        else downloading.reject(new Error('Obsolete download failure'))
      })
      expect(panel()).toHaveAttribute('aria-busy', 'false')
      expect(exportButton()).toBeEnabled()
      expect(exportButton()).toHaveAccessibleName('导出并下载')
      expect(scaleControl()).toBeEnabled()
      expect(formatControl()).toBeEnabled()
      expect(qualityControl()).toBeEnabled()
      expect(receipt()).not.toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.queryByText(/请勿重复提交/)).not.toBeInTheDocument()
      expect(renderMock).toHaveBeenCalledOnce()
      expect(downloadMock).toHaveBeenCalledTimes(stage === 'render' ? 0 : 1)

      const latest = deferred<ExportResult>()
      renderMock.mockReturnValueOnce(latest.promise)
      await clickExport()
      const next = job(1)
      expect(next.signal).not.toBe(old.signal)
      expect(next.signal.aborted).toBe(false)
      expect(next.request.file).toBe(current.photo!.file)
      expect(next.request.original).toBe(current.photo!.original)
      expect(next.request.content).toBe(current.content)
      expect(next.request.palette).toBe(current.palette)
      expect(next.request.style).toBe(current.style)
      act(() => old.progress('encoding'))
      expect(progressStatus().textContent).toBe('正在重新解码原始照片…')
      const result = exportResult(next.request, { elapsedMs: 42.25, path: 'html-canvas' })
      await act(async () => latest.resolve(result))
      expect(downloadMock).toHaveBeenCalledTimes(stage === 'render' ? 1 : 2)
      expect(downloadMock).toHaveBeenLastCalledWith(result.blob, exportFilename(current.photo!.file, current.style.id, next.request.options), next.signal)
      expect(receipt()).toHaveAttribute('data-export-ms', '42.3')
      expect(receipt()).toHaveAttribute('data-export-path', 'html-canvas')
      const committed = receipt()!.outerHTML
      act(() => old.progress('downloading'))
      expect(receipt()!.outerHTML).toBe(committed)
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(initial.photo!.release).not.toHaveBeenCalled()
      expect(current.photo!.release).not.toHaveBeenCalled()
    })
  })

  it('aborts on photo removal and keeps the slot locked if a photo returns before old work finishes', async () => {
    const initial = props()
    const rendering = deferred<ExportResult>()
    const downloading = deferred<void>()
    if (stage === 'render') renderMock.mockReturnValueOnce(rendering.promise)
    else downloadMock.mockReturnValueOnce(downloading.promise)
    const view = render(<ExportPanel {...initial} />)
    await clickExport()
    const old = job()
    view.rerender(<ExportPanel {...initial} photo={null} />)
    expect(old.signal.aborted).toBe(true)
    expect(view.container).toBeEmptyDOMElement()
    const replacement = props({ photo: photo('replacement.jpg') })
    view.rerender(<ExportPanel {...replacement} />)
    expectBusy()
    await clickExport()
    expect(renderMock).toHaveBeenCalledOnce()
    await act(async () => {
      if (stage === 'render') rendering.resolve(exportResult(old.request))
      else downloading.resolve()
    })
    expect(receipt()).not.toBeInTheDocument()
    expect(downloadMock).toHaveBeenCalledTimes(stage === 'render' ? 0 : 1)
    expect(exportButton()).toBeEnabled()
    await clickExport()
    expect(job(1).request.file).toBe(replacement.photo!.file)
    expect(receipt()).toHaveTextContent('replacement-poetry-of-nature-100pct.jpg')
    expect(initial.photo!.release).not.toHaveBeenCalled()
    expect(replacement.photo!.release).not.toHaveBeenCalled()
  })
})

function ExportCommitHost({ current, onCommit }: { current: Props | null; onCommit?: () => void }) {
  useLayoutEffect(() => { onCommit?.() }, [current, onCommit])
  return current ? <ExportPanel {...current} /> : null
}

describe.each([false, true])('commit-phase cancellation (StrictMode: %s)', (strict) => {
  it.each(['photo replacement', 'unmount'] as const)('aborts before a parent layout effect resolves the old render during %s', async (change) => {
    const initial = props()
    const pending = deferred<ExportResult>()
    renderMock.mockReturnValueOnce(pending.promise)
    const view = render(<ExportCommitHost current={initial} />, { reactStrictMode: strict })
    await clickExport()
    const old = job()
    const oldResult = exportResult(old.request)
    expect(old.signal.aborted).toBe(false)
    expectBusy()
    expect(downloadMock).not.toHaveBeenCalled()

    const current = change === 'unmount' ? null : {
      ...initial, photo: { ...photo('replacement.jpg'), original: { width: 4033, height: 3025 } },
    }
    const resolveInLayout = vi.fn(() => {
      // Snapshot during commit: checking after rerender/act could hide a late passive cleanup.
      const atCommit = {
        aborted: old.signal.aborted,
        photoPixels: screen.queryByText('照片区域')?.nextElementSibling?.textContent ?? null,
      }
      pending.resolve(oldResult)
      return atCommit
    })
    // Keep the parent mounted so its layout effect also observes the child's unmount commit.
    await act(async () => { view.rerender(<ExportCommitHost current={current} onCommit={resolveInLayout} />) })

    expect(resolveInLayout).toHaveBeenCalledOnce()
    expect(resolveInLayout).toHaveReturnedWith({
      aborted: true, photoPixels: change === 'unmount' ? null : '4033 × 3025 px',
    })
    expect(old.signal.aborted).toBe(true)
    expect(renderMock).toHaveBeenCalledOnce()
    expect(downloadMock).not.toHaveBeenCalled()
    expect(view.container.querySelector('.export-receipt')).toBeNull()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    if (change === 'unmount') expect(view.container).toBeEmptyDOMElement()
    else {
      expect(panel()).toHaveAttribute('aria-busy', 'false')
      expect(exportButton()).toBeEnabled()
      expect(screen.queryByText(/请勿重复提交/)).not.toBeInTheDocument()
    }
    expect(initial.photo!.release).not.toHaveBeenCalled()
  })
})

describe.each([false, true])('export lifecycle (StrictMode: %s)', (strict) => {
  it('does not auto-export during effect replay or unchanged rerenders, and completes exactly one user request', async () => {
    const initial = props()
    const pending = deferred<ExportResult>()
    renderMock.mockReturnValueOnce(pending.promise)
    const view = render(<ExportPanel {...initial} />, { reactStrictMode: strict })
    expect(renderMock).not.toHaveBeenCalled()
    const button = exportButton()
    act(() => { fireEvent.click(button); fireEvent.click(button) })
    const active = job()
    view.rerender(<ExportPanel {...initial} />)
    expect(renderMock).toHaveBeenCalledOnce()
    expect(active.signal.aborted).toBe(false)
    expectBusy()
    await act(async () => pending.resolve(exportResult(active.request)))
    expect(downloadMock).toHaveBeenCalledOnce()
    expect(receipt()).toHaveTextContent('已生成并发起下载')
    const committed = receipt()!.outerHTML
    view.rerender(<ExportPanel {...initial} />)
    expect(receipt()!.outerHTML).toBe(committed)
    expect(renderMock).toHaveBeenCalledOnce()
    view.unmount()
    expect(initial.photo!.release).not.toHaveBeenCalled()
  })

  describe.each(['render', 'download'] as const)('unmount during %s', (stage) => {
    it.each(['resolve', 'reject'] as const)('ignores late %s and progress without overwriting a newly mounted panel receipt', async (outcome) => {
      const initial = props()
      const rendering = deferred<ExportResult>()
      const downloading = deferred<void>()
      if (stage === 'render') renderMock.mockReturnValueOnce(rendering.promise)
      else downloadMock.mockReturnValueOnce(downloading.promise)
      const oldView = render(<ExportPanel {...initial} />, { reactStrictMode: strict })
      await clickExport()
      const old = job()
      const oldResult = exportResult(old.request, { elapsedMs: 999999 })
      oldView.unmount()
      expect(old.signal.aborted).toBe(true)
      expect(oldView.container).toBeEmptyDOMElement()
      expect(initial.photo!.release).not.toHaveBeenCalled()
      act(() => old.progress('drawing'))
      expect(downloadMock).toHaveBeenCalledTimes(stage === 'render' ? 0 : 1)

      const current = props({ photo: photo('current.jpg'), content: { ...initial.content, title: 'Current title' } })
      const nextView = render(<ExportPanel {...current} />, { reactStrictMode: strict })
      expect(renderMock).toHaveBeenCalledOnce()
      await clickExport()
      const next = job(1)
      expect(next.signal).not.toBe(old.signal)
      expect(next.signal.aborted).toBe(false)
      expect(receipt()).toHaveTextContent('current-poetry-of-nature-100pct.jpg')
      const committed = receipt()!.outerHTML
      await act(async () => {
        old.progress('encoding')
        if (stage === 'render') {
          if (outcome === 'resolve') rendering.resolve(oldResult)
          else rendering.reject(new Error('Late unmounted rendering failure'))
        } else if (outcome === 'resolve') downloading.resolve()
        else downloading.reject(new Error('Late unmounted download failure'))
      })
      expect(renderMock).toHaveBeenCalledTimes(2)
      expect(downloadMock).toHaveBeenCalledTimes(stage === 'render' ? 1 : 2)
      expect(downloadMock.mock.calls.at(-1)![2]).toBe(next.signal)
      expect(receipt()!.outerHTML).toBe(committed)
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(panel()).toHaveAttribute('aria-busy', 'false')
      expect(exportButton()).toBeEnabled()
      expect(oldView.container).toBeEmptyDOMElement()
      nextView.unmount()
      expect(initial.photo!.release).not.toHaveBeenCalled()
      expect(current.photo!.release).not.toHaveBeenCalled()
    })
  })
})

describe('completed receipt', () => {
  it.each(['offscreen', 'html-canvas'] as const)('snapshots %s metrics only, without exposing the Blob, source bitmap or a retained download URL', async (path) => {
    const initial = props()
    const downloading = deferred<void>()
    const blob = new Blob([new Uint8Array(1_048_579)], { type: 'image/jpeg' })
    const result = exportResult({
      file: initial.photo!.file, original: initial.photo!.original, style,
      content: initial.content, palette, options: DEFAULT_EXPORT_OPTIONS,
    }, { blob, path, elapsedMs: 1234.56 })
    renderMock.mockResolvedValueOnce(result)
    downloadMock.mockReturnValueOnce(downloading.promise)
    const view = render(<ExportPanel {...initial} />)
    await clickExport()
    expect(receipt()).not.toBeInTheDocument()
    expect(downloadMock).toHaveBeenCalledExactlyOnceWith(blob, 'original-poetry-of-nature-100pct.jpg', job().signal)
    await act(async () => downloading.resolve())
    const completed = receipt()!
    expectNoHints()
    expect(completed).toBeVisible()
    expect(completed).toHaveAttribute('role', 'status')
    expect({ ...completed.dataset }).toEqual({
      exportBytes: '1048579', exportMs: '1234.6', exportFormat: 'image/jpeg', exportPath: path,
      exportPhoto: '6001x4001', exportCanvas: '6361x6293', exportFilename: 'original-poetry-of-nature-100pct.jpg',
    })
    expect(completed).toHaveTextContent('已生成并发起下载 · 1.00 MiB（1,048,579 字节） · 1.23 秒')
    expect(completed).toHaveTextContent('original-poetry-of-nature-100pct.jpg')
    expect(panel().querySelector('img, canvas, a, [src], [href], [download]')).toBeNull()
    expect(completed.outerHTML).not.toMatch(/blob:|data:image|\[object Blob\]/)
    const snapshot = completed.outerHTML
    // The receipt must survive independently of the renderer's result/Blob access.
    Object.defineProperty(result, 'blob', { get: () => { throw new Error('Receipt must not read the completed Blob') } })
    Object.defineProperty(result, 'elapsedMs', { get: () => { throw new Error('Receipt must snapshot the completed metrics') } })
    view.rerender(<ExportPanel {...initial} />)
    expect(receipt()!.outerHTML).toBe(snapshot)
    expect(renderMock).toHaveBeenCalledOnce()
    expect(downloadMock).toHaveBeenCalledOnce()
    view.unmount()
    expect(initial.photo!.release).not.toHaveBeenCalled()
  })

  it.each(changes)('clears a completed receipt when $name changes without starting another export', async ({ update }) => {
    const initial = props()
    const view = render(<ExportPanel {...initial} />)
    await clickExport()
    expect(receipt()).toBeInTheDocument()
    view.rerender(<ExportPanel {...update(initial)} />)
    expect(receipt()).not.toBeInTheDocument()
    expect(renderMock).toHaveBeenCalledOnce()
    expect(downloadMock).toHaveBeenCalledOnce()
  })

  it.each([
    { label: '尺寸比例', value: '25' }, { label: '导出格式', value: 'image/png' }, { label: 'JPEG 质量', value: '70' },
  ])('clears a completed receipt when $label changes', async ({ label, value }) => {
    render(<ExportPanel {...props()} />)
    await clickExport()
    expect(receipt()).toBeInTheDocument()
    const control = screen.getByRole(label === 'JPEG 质量' ? 'slider' : 'combobox', { name: label })
    fireEvent.change(control, { target: { value } })
    expect(receipt()).not.toBeInTheDocument()
    expect(control).toHaveValue(value)
    expect(renderMock).toHaveBeenCalledOnce()
    expect(downloadMock).toHaveBeenCalledOnce()
  })
})
