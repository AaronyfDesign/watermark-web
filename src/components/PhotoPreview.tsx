import { useEffect, useRef, useState } from 'react'
import type { LoadedPhoto } from '../lib/image/decode'
import { renderPreview } from '../lib/image/preview'
import type { PreviewTimings } from '../lib/image/preview'
import type { StyleContent, WatermarkStyleDefinition } from '../styles/types'

// Remounts (including photo replacements) must not reuse a successful commit ID.
let renderSequence = 0
const RAF_BUDGET_MS = 32

export function PhotoPreview({ photo, style, content, revision, palette }: {
  photo: LoadedPhoto; style: WatermarkStyleDefinition; content: StyleContent; revision: number; palette: readonly string[]
}) {
  const hasPalette = style.fields.some((field) => field.type === 'select' && field.key === 'paletteCount')
  const canvas = useRef<HTMLCanvasElement>(null)
  const [preview, setPreview] = useState<(PreviewTimings & {
    revision: number; ms: number; rafMs: number | null; scheduleMs: number
    scheduledBy: 'raf' | 'deadline'; colors: string; sequence: number
  }) | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const target = canvas.current
    return () => { if (target) { target.width = 0; target.height = 0 } }
  }, [])
  useEffect(() => {
    const started = performance.now()
    const target = canvas.current
    if (!target) return
    const controller = new AbortController()
    let hasStarted = false
    const start = (scheduledBy: 'raf' | 'deadline') => {
      // Cancellation may race with a queued callback; neither path may start twice.
      if (controller.signal.aborted || hasStarted) return
      hasStarted = true
      const scheduleMs = performance.now() - started
      cancelAnimationFrame(frame)
      clearTimeout(deadline)
      const rafMs = scheduledBy === 'raf' ? scheduleMs : null
      void renderPreview(photo, style, content, controller.signal, palette, target).then((timings) => {
        if (controller.signal.aborted) return
        setError('')
        setPreview({ ...timings, revision, ms: performance.now() - started, rafMs, scheduleMs, scheduledBy,
          colors: JSON.stringify(palette), sequence: ++renderSequence })
      }).catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '预览绘制失败。')
      })
    }
    const frame = requestAnimationFrame(() => start('raf'))
    const deadline = setTimeout(() => start('deadline'), RAF_BUDGET_MS)
    return () => { controller.abort(); cancelAnimationFrame(frame); clearTimeout(deadline) }
  }, [photo, style, content, revision, palette])

  return (
    <figure className="photo-preview" aria-label="照片编辑预览" aria-busy={!preview && !error}>
      {error && <p role="alert" className="editor-error">{error}</p>}
      <canvas ref={canvas} width={0} height={0} role="img" aria-label="当前照片的水印编辑预览"
        data-revision={preview?.revision} data-render-ms={preview?.ms.toFixed(1)}
        data-raf-ms={preview?.rafMs?.toFixed(1) ?? ''} data-schedule-ms={preview?.scheduleMs.toFixed(1)}
        data-scheduled-by={preview?.scheduledBy} data-raf-budget-ms={RAF_BUDGET_MS}
        data-draw-ms={preview?.drawMs.toFixed(1)}
        data-commit-ms={preview?.commitMs.toFixed(1)} data-font-ms={preview?.fontMs.toFixed(1)}
        data-palette-colors={hasPalette ? preview?.colors : undefined} data-render-sequence={preview?.sequence} />
      {!preview && !error && <p role="status">正在绘制小图预览…</p>}
    </figure>
  )
}
