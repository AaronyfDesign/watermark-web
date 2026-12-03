import { useLayoutEffect, useRef, useState } from 'react'
import type { LoadedPhoto } from '../lib/image/decode'
import { DEFAULT_EXPORT_OPTIONS, downloadExport, exportDimensions, exportFilename, EXPORT_SCALES, renderExport } from '../lib/image/export'
import type { ExportOptions, ExportPhase, ExportResult } from '../lib/image/export'
import type { StyleContent, WatermarkStyleDefinition } from '../styles/types'

interface Props {
  readonly photo: LoadedPhoto | null
  readonly style: WatermarkStyleDefinition
  readonly content: StyleContent
  readonly palette: readonly string[]
  readonly ready: boolean
  readonly loading: boolean
}
const PHASES: Record<ExportPhase | 'cancelled', string> = {
  decoding: '正在重新解码原始照片…', drawing: '正在按目标像素绘制…',
  encoding: '正在编码导出文件…', downloading: '正在交给浏览器下载…', cancelled: '正在释放已取消的导出…',
}
type Receipt = Omit<ExportResult, 'blob'> & { readonly bytes: number; readonly filename: string }

export function ExportPanel({ photo, style, content, palette, ready, loading }: Props) {
  const [options, setOptions] = useState<ExportOptions>(DEFAULT_EXPORT_OPTIONS)
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState<ExportPhase | 'cancelled'>('decoding')
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [inputs, setInputs] = useState({ photo, content, palette, style, ready, loading, options })
  // Reset presentation before rendering changed inputs, not in an effect. The
  // actual external task is cancelled by effect cleanup and keeps its busy lock.
  if (inputs.photo !== photo || inputs.content !== content || inputs.palette !== palette || inputs.style !== style
    || inputs.ready !== ready || inputs.loading !== loading || inputs.options !== options) {
    setInputs({ photo, content, palette, style, ready, loading, options })
    setReceipt(null); setError(null)
    if (busy) setPhase('cancelled')
  }
  const active = useRef<AbortController | null>(null)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; active.current?.abort() }
  }, [])
  useLayoutEffect(() => {
    active.current?.abort()
    return () => { active.current?.abort() }
  }, [photo, content, palette, style, ready, loading, options])

  async function startExport() {
    if (!photo || !ready || loading || active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true); setPhase('decoding'); setError(null); setReceipt(null)
    try {
      const result = await renderExport({ file: photo.file, original: photo.original, style, content, palette, options }, controller.signal,
        (next) => { if (mounted.current && !controller.signal.aborted) setPhase(next) })
      controller.signal.throwIfAborted()
      const filename = exportFilename(photo.file, style.id, options)
      setPhase('downloading')
      await downloadExport(result.blob, filename, controller.signal)
      controller.signal.throwIfAborted()
      // Retain metrics only; never retain the full Blob or original bitmap in state.
      if (mounted.current) setReceipt({ layout: result.layout, format: result.format, path: result.path, elapsedMs: result.elapsedMs, bytes: result.blob.size, filename })
    } catch (reason: unknown) {
      if (mounted.current && !controller.signal.aborted) setError(reason instanceof Error ? reason.message : '导出失败。')
    } finally {
      if (active.current === controller) {
        active.current = null
        if (mounted.current) setBusy(false)
      }
    }
  }

  if (!photo) return null
  const dimensions = exportDimensions(photo.original, options.scale)
  const layout = style.computeLayout(dimensions.width, dimensions.height)
  const hasBorder = layout.canvas.width > layout.photo.width || layout.canvas.height > layout.photo.height
  return <section className="summary-content export-settings" aria-label="导出设置" aria-busy={busy}>
    <h2>导出设置</h2>
    <label className="editor-field"><span>尺寸比例</span>
      <select value={options.scale} disabled={busy} onChange={(event) => {
        const scale = EXPORT_SCALES.find((value) => String(value) === event.currentTarget.value)
        if (scale) setOptions({ ...options, scale })
      }}>{EXPORT_SCALES.map((scale) => <option key={scale} value={scale}>{scale}%{scale === 100 ? ' · 原始尺寸' : ''}</option>)}</select>
    </label>
    <label className="editor-field"><span>导出格式</span>
      <select value={options.format} disabled={busy} onChange={(event) => {
        const format = event.currentTarget.value
        if (format === 'image/jpeg' || format === 'image/png') setOptions({ ...options, format })
      }}><option value="image/jpeg">JPEG</option><option value="image/png">PNG</option></select>
    </label>
    <label className="editor-field"><span>JPEG 质量 <output>{options.quality}%</output></span>
      <input type="range" min="10" max="100" step="1" value={options.quality} disabled={busy || options.format === 'image/png'} aria-label="JPEG 质量"
        onChange={(event) => setOptions({ ...options, quality: Number(event.currentTarget.value) })} />
    </label>
    <dl className="photo-info export-dimensions">
      <div><dt>照片区域</dt><dd>{dimensions.width} × {dimensions.height} px</dd></div>
      <div><dt>{hasBorder ? '含白框最终尺寸' : '最终尺寸'}</dt><dd>{layout.canvas.width} × {layout.canvas.height} px</dd></div>
    </dl>
    <button type="button" className="button button-primary export-button" disabled={busy || loading || !ready} onClick={() => { void startExport() }}>
      {busy ? '导出中…' : error ? '重试导出' : '导出并下载'}
    </button>
    {busy && <p className="editor-status" role="status">{PHASES[phase]}</p>}
    {error && <p className="editor-error" role="alert">{error}</p>}
    {receipt && <p className="export-receipt" role="status" data-export-bytes={receipt.bytes} data-export-ms={receipt.elapsedMs.toFixed(1)}
      data-export-filename={receipt.filename} data-export-format={receipt.format} data-export-path={receipt.path} data-export-photo={`${receipt.layout.photo.width}x${receipt.layout.photo.height}`}
      data-export-canvas={`${receipt.layout.canvas.width}x${receipt.layout.canvas.height}`}>
      已生成并发起下载 · {(receipt.bytes / 1024 / 1024).toFixed(2)} MiB（{receipt.bytes.toLocaleString('en-US')} 字节） · {(receipt.elapsedMs / 1000).toFixed(2)} 秒<br />{receipt.filename}
    </p>}
  </section>
}
