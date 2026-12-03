import { useEffect, useReducer, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { PhotoPreview } from '../components/PhotoPreview'
import { ExportPanel } from '../components/ExportPanel'
import { PhotoImporter } from '../lib/image/importer'
import type { LoadedPhoto } from '../lib/image/decode'
import { isExifManagedField } from '../lib/image/exif'
import { usePhotoPalette } from '../lib/palette/use-palette'
import { editorReducer, initialEditorState } from '../state/editor'
import type { FieldDefinition, WatermarkStyleDefinition } from '../styles/types'

export function EditorPage({ style }: { readonly style: WatermarkStyleDefinition }) {
  const [state, dispatch] = useReducer(editorReducer, style.defaultContent, initialEditorState)
  const [dragging, setDragging] = useState(false)
  const [importer] = useState(() => new PhotoImporter())
  const input = useRef<HTMLInputElement>(null)
  const resources = useRef(new Set<LoadedPhoto>())
  const available = style.renderingStatus === 'available'
  const selectFields = style.fields.filter((field) => field.type === 'select')
  const paletteField = selectFields.find((field) => field.key === 'paletteCount')
  const paletteCount = paletteField?.options.some((option) => option.value === state.content.paletteCount)
    && (state.content.paletteCount === 4 || state.content.paletteCount === 5) ? state.content.paletteCount : null
  const palette = usePhotoPalette(available ? state.photo : null, paletteCount)
  const paletteMessage = palette.status === 'idle' ? null
    : palette.status === 'extracting' ? '正在提取主色…'
      : palette.status === 'fallback' ? `主色提取失败：${palette.error}`
        : `已提取 ${palette.colors.length} 个主色`

  useEffect(() => {
    const owned = resources.current
    return () => { importer.cancel(); for (const photo of owned) photo.release(); owned.clear() }
  }, [importer])
  useEffect(() => {
    for (const photo of resources.current) {
      if (photo !== state.photo) { photo.release(); resources.current.delete(photo) }
    }
  }, [state.photo])

  function selectFiles(files: FileList | null) {
    if (!available || !files?.length) return
    if (files.length !== 1) {
      importer.cancel()
      dispatch({ type: 'failed', requestId: state.requestId, message: '请一次选择一张照片。' })
      return
    }
    void importer.load(files[0]!, {
      start: (requestId) => dispatch({ type: 'loading', requestId }),
      success: (requestId, photo) => {
        resources.current.add(photo)
        dispatch({ type: 'loaded', requestId, photo, defaults: style.defaultContent, fields: style.fields })
      },
      failure: (requestId, message) => dispatch({ type: 'failed', requestId, message }),
    })
  }

  function renderText(field: Extract<FieldDefinition, { type: 'text' }>) {
    const id = `editor-text-${field.key}`
    const managed = isExifManagedField(field.key)
    return <label className="editor-field" htmlFor={id} key={field.key}>
      <span id={`${id}-label`}>{field.label}</span>
      <input id={id} type="text" value={String(state.content[field.key] ?? '')} maxLength={field.maxLength}
        readOnly={managed} placeholder={managed ? '未记录' : field.placeholder ?? '未记录'}
        aria-labelledby={`${id}-label`}
        onChange={(event) => dispatch({ type: 'edit', key: field.key, value: event.currentTarget.value })} />
    </label>
  }

  function renderSelect(field: Extract<FieldDefinition, { type: 'select' }>) {
    const id = field.key === 'paletteCount' ? 'palette-count' : `editor-select-${field.key}`
    return <label className="editor-field" htmlFor={id} key={field.key}>
      <span id={`${id}-label`}>{field.label}</span>
      <select id={id} value={JSON.stringify(state.content[field.key]) ?? ''} disabled={!available || !state.photo}
        aria-labelledby={`${id}-label`}
        onChange={(event) => {
          // DOM option values are strings; resolve the declared option to preserve its actual type.
          const option = field.options.find((candidate) => JSON.stringify(candidate.value) === event.currentTarget.value)
          if (option) dispatch({ type: 'select', key: field.key, value: option.value })
        }}>
        {field.options.map((option) => <option key={JSON.stringify(option.value)} value={JSON.stringify(option.value)}>{option.label}</option>)}
      </select>
    </label>
  }

  const choosePhoto = <button key="choose-photo" type="button" className="button button-primary" disabled={!available} onClick={() => input.current?.click()}>{state.photo ? '更换照片' : '选择照片'}</button>

  return (
    <div className="editor-page">
      <Link className="back-link" to="/"><span aria-hidden="true">←</span> 返回风格选择</Link>
      <header className="editor-heading">
        <h1 tabIndex={-1}>{style.name}</h1>
      </header>
      <div className="editor-grid">
        <section className={`photo-workspace ${dragging ? 'is-dragging' : ''}`} aria-label="照片上传区域"
          onDragOver={(event) => { event.preventDefault(); if (available) setDragging(true) }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
          onDrop={(event) => { event.preventDefault(); setDragging(false); selectFiles(event.dataTransfer.files) }}>
          <input ref={input} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" aria-label="选择本地照片" disabled={!available} onChange={(event) => { selectFiles(event.currentTarget.files); event.currentTarget.value = '' }} />
          {state.error && <p className="editor-error" role="alert">{state.error}</p>}
          {state.loading && <p className="editor-status" role="status">正在读取照片…</p>}
          <div className={state.photo ? 'photo-toolbar' : 'upload-placeholder'}>
            {!state.photo && <svg className="upload-icon" width="56" height="56" viewBox="0 0 56 56" aria-hidden="true"><rect x="6" y="6" width="44" height="44" rx="3" fill="none" stroke="currentColor" strokeWidth="1.2" /><circle cx="36" cy="20" r="4" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="m10 41 13-16 11 12 6-6 6 10" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>}
            {choosePhoto}
            {!available && <p className="editor-status" role="status">暂不可用</p>}
          </div>
          {state.photo && <>
            <PhotoPreview key={state.photo.file.name + ':' + state.photo.decodeMs} photo={state.photo} style={style} content={state.content} revision={state.revision} palette={palette.colors} />
            <dl className="photo-info" data-decode-ms={state.photo.decodeMs.toFixed(1)} data-decode-path={state.photo.decodePath}>
              <div><dt>当前照片</dt><dd>{state.photo.file.name}</dd></div>
              <div><dt>方向校正原尺寸</dt><dd>{state.photo.original.width} × {state.photo.original.height}</dd></div>
              <div><dt>编辑预览照片</dt><dd>{state.photo.preview.width} × {state.photo.preview.height}</dd></div>
            </dl>
            {state.photo.warning && <p className="editor-error" role="alert">{state.photo.warning}</p>}
          </>}
        </section>
        <aside className="editor-summary" aria-label={state.photo ? paletteField ? '照片文字与主色设置' : '照片设置' : '所选风格说明'}>
          {state.photo ? <div className="summary-content editor-fields">
            <h2>照片设置</h2>
            {style.fields.filter((field) => field !== paletteField).map((field) => field.type === 'select' ? renderSelect(field) : renderText(field))}
          </div> : <div className="summary-preview"><img src={style.thumbnail} alt={style.thumbnailAlt}
            width={style.thumbnailDimensions?.width} height={style.thumbnailDimensions?.height} /></div>}
          {paletteField && <div id="palette-status" className="summary-content palette-settings"
            data-palette-status={palette.status} data-palette-colors={JSON.stringify(palette.colors)}
            data-palette-count={palette.count} data-palette-job={palette.job} data-palette-mode={palette.mode ?? ''}
            data-palette-ms={palette.computeMs?.toFixed(1) ?? ''} data-palette-total-ms={palette.totalMs?.toFixed(1) ?? ''}
            data-palette-sample={palette.sample ? `${palette.sample.width}x${palette.sample.height}` : ''}
            data-palette-retained={palette.status === 'extracting' && palette.colors.length > 0}>
            {renderSelect(paletteField)}
            {paletteMessage && <p className="palette-status" role="status" aria-live="polite" aria-atomic="true">{paletteMessage}</p>}
          </div>}
          <ExportPanel photo={state.photo} style={style} content={state.content} palette={palette.colors} loading={state.loading}
            ready={available && (paletteCount === null || palette.status === 'ready' || palette.status === 'fallback')} />
        </aside>
      </div>
    </div>
  )
}
