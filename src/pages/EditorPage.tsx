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
  const paletteMessage = palette.status === 'idle' ? '选择照片后，将在本地提取 4 或 5 个主色。'
    : palette.status === 'extracting' ? `正在提取 ${paletteCount} 个照片主色…${palette.colors.length ? '暂时保留上一版色板，非本次提取结果。' : '首次提取，色板暂为空。'}文字仍可编辑。`
      : palette.status === 'fallback' ? `主色提取失败：${palette.error} 已使用 ${paletteCount} 个中性灰（#8a8a84）回退色，不代表照片主色。可切换色数或重新选择照片重试。`
        : `已提取 ${palette.colors.length} 个照片主色 · ${palette.mode === 'worker' ? 'Worker' : '主线程'} · 计算 ${palette.computeMs?.toFixed(1)} ms / 总耗时 ${palette.totalMs?.toFixed(1)} ms`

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
    const description = managed ? '来自 EXIF，暂不可修改' : field.description
    return <label className="editor-field" htmlFor={id} key={field.key}>
      <span id={`${id}-label`}>{field.label}</span>
      <input id={id} type="text" value={String(state.content[field.key] ?? '')} maxLength={field.maxLength}
        readOnly={managed} placeholder={managed ? '未记录' : field.placeholder ?? '未记录，可手动填写'}
        aria-labelledby={`${id}-label`} aria-describedby={description ? `${id}-description` : undefined}
        onChange={(event) => dispatch({ type: 'edit', key: field.key, value: event.currentTarget.value })} />
      {description && <small id={`${id}-description`}>{description}</small>}
      {field.key === 'photographedAt' && <small>固定前缀 PHOTOGRAPHED IN : 将保留在预览中</small>}
    </label>
  }

  function renderSelect(field: Extract<FieldDefinition, { type: 'select' }>) {
    const id = field.key === 'paletteCount' ? 'palette-count' : `editor-select-${field.key}`
    const descriptionIds = [field.key === 'paletteCount' ? 'palette-status' : '', field.description ? `${id}-description` : ''].filter(Boolean).join(' ')
    return <label className="editor-field" htmlFor={id} key={field.key}>
      <span id={`${id}-label`}>{field.label}</span>
      <select id={id} value={JSON.stringify(state.content[field.key]) ?? ''} disabled={!available || !state.photo}
        aria-labelledby={`${id}-label`} aria-describedby={descriptionIds || undefined}
        onChange={(event) => {
          // DOM option values are strings; resolve the declared option to preserve its actual type.
          const option = field.options.find((candidate) => JSON.stringify(candidate.value) === event.currentTarget.value)
          if (option) dispatch({ type: 'select', key: field.key, value: option.value })
        }}>
        {field.options.map((option) => <option key={JSON.stringify(option.value)} value={JSON.stringify(option.value)}>{option.label}</option>)}
      </select>
      {field.description && <small id={`${id}-description`}>{field.description}</small>}
    </label>
  }

  return (
    <div className="editor-page">
      <Link className="back-link" to="/"><span aria-hidden="true">←</span> 返回风格选择</Link>
      <header className="editor-heading">
        <p className="eyebrow">YOUR NEXT FRAME</p>
        <h1 tabIndex={-1}>{style.name}</h1>
        <p>{style.subtitle} <span aria-hidden="true">/</span> 从一张照片开始，留下属于你的注脚。</p>
      </header>
      <div className="editor-grid">
        <section className={`photo-workspace ${dragging ? 'is-dragging' : ''}`} aria-label="照片上传区域" aria-describedby="upload-description"
          onDragOver={(event) => { event.preventDefault(); if (available) setDragging(true) }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
          onDrop={(event) => { event.preventDefault(); setDragging(false); selectFiles(event.dataTransfer.files) }}>
          <div className="photo-toolbar">
            <span className="eyebrow">{state.photo ? 'YOUR PHOTOGRAPH' : 'SPACE FOR YOUR PHOTOGRAPH'}</span>
            <button type="button" className="button button-primary" disabled={!available} onClick={() => input.current?.click()}>{state.photo ? '更换照片' : '选择照片'}</button>
            <input ref={input} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" aria-label="选择本地照片" disabled={!available} onChange={(event) => { selectFiles(event.currentTarget.files); event.currentTarget.value = '' }} />
          </div>
          <p id="upload-description" className="upload-help">选择或拖放一张 JPEG / PNG / WebP。图片仅在本地处理。</p>
          {state.error && <p className="editor-error" role="alert">{state.error}</p>}
          {state.loading && <p className="editor-status" role="status">正在读取照片与拍摄信息…可以随时选择另一张。</p>}
          {state.photo ? <>
            <PhotoPreview key={state.photo.file.name + ':' + state.photo.decodeMs} photo={state.photo} style={style} content={state.content} revision={state.revision} palette={palette.colors} />
            <dl className="photo-info" data-decode-ms={state.photo.decodeMs.toFixed(1)} data-decode-path={state.photo.decodePath}>
              <div><dt>当前照片</dt><dd>{state.photo.file.name}</dd></div>
              <div><dt>方向校正原尺寸</dt><dd>{state.photo.original.width} × {state.photo.original.height}</dd></div>
              <div><dt>编辑预览照片</dt><dd>{state.photo.preview.width} × {state.photo.preview.height}</dd></div>
            </dl>
            {state.photo.warning && <p className="upload-help">{state.photo.warning}</p>}
          </> : <div className="upload-placeholder">
            <svg className="upload-icon" width="56" height="56" viewBox="0 0 56 56" aria-hidden="true"><rect x="6" y="6" width="44" height="44" rx="3" fill="none" stroke="currentColor" strokeWidth="1.2" /><circle cx="36" cy="20" r="4" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="m10 41 13-16 11 12 6-6 6 10" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>
            <h2>让照片落在这里</h2>
            <p>{available ? '拖入照片，或点击上方「选择照片」。' : '此风格的照片渲染尚未开放。'}<br />完整保留画面，不裁切你的构图。</p>
          </div>}
        </section>
        <aside className="editor-summary" aria-label={state.photo ? paletteField ? '照片文字与主色设置' : '照片设置' : '所选风格说明'}>
          {state.photo ? <div className="summary-content editor-fields">
            <p className="eyebrow">WORDS AROUND THE FRAME</p>
            <h2>为这一刻，写下注脚</h2>
            <p>拍摄信息来自 EXIF，暂不可修改，可选中复制；缺失项保持空值，不虚构器材或参数。标题及风格自定义文字仍可编辑，只重绘小图，不重新读取原片。</p>
            {style.fields.filter((field) => field !== paletteField).map((field) => field.type === 'select' ? renderSelect(field) : renderText(field))}
          </div> : <>
            <div className="summary-preview"><img src={style.thumbnail} alt={style.thumbnailAlt} width="848" height="756" /><p>{style.sampleCaption}</p></div>
            <div className="summary-content"><p className="eyebrow">STYLE NOTES</p><h2>从留白开始</h2><p>{style.description}</p>
              <dl className="style-defaults">{style.fields.map((field) => <div key={field.key}><dt>{field.label}</dt><dd>{String(state.content[field.key] ?? '') || (isExifManagedField(field.key) ? '待照片导入后读取 EXIF' : '待照片导入后填写')}</dd></div>)}</dl>
            </div>
          </>}
          {paletteField && <div className="summary-content palette-settings">
            {renderSelect(paletteField)}
            <p id="palette-status" className="palette-status" role="status" aria-live="polite" aria-atomic="true"
              data-palette-status={palette.status} data-palette-colors={JSON.stringify(palette.colors)}
              data-palette-count={palette.count} data-palette-job={palette.job} data-palette-mode={palette.mode ?? ''}
              data-palette-ms={palette.computeMs?.toFixed(1) ?? ''} data-palette-total-ms={palette.totalMs?.toFixed(1) ?? ''}
              data-palette-sample={palette.sample ? `${palette.sample.width}x${palette.sample.height}` : ''}
              data-palette-retained={palette.status === 'extracting' && palette.colors.length > 0}>
              {paletteMessage}
            </p>
            <p className="palette-help">仅换图或切换色数会重新提取；修改文字或导出设置不会重新计算主色。</p>
          </div>}
          <ExportPanel photo={state.photo} style={style} content={state.content} palette={palette.colors} loading={state.loading}
            ready={available && (paletteCount === null || palette.status === 'ready' || palette.status === 'fallback')} />
        </aside>
      </div>
      <section className="phase-note" aria-labelledby="phase-heading"><span className="phase-badge">P04</span><div>
        <h2 id="phase-heading">{paletteField ? '本地照片 · 真实主色 · 小图编辑预览' : '本地照片 · 小图编辑预览'}</h2>
        <p>{paletteField ? '已开放图片导入、标题编辑与 4 / 5 色主色提取；拍摄信息由 EXIF 只读提供。计算期间可继续编辑标题，失败会明确标注中性灰回退。' : '编辑选项由当前风格提供；未声明主色字段的风格不会进行色板提取。'}支持原图重新绘制导出、四档尺寸比例及 JPEG / PNG；失败保留编辑状态，不自动降低尺寸。</p>
      </div></section>
    </div>
  )
}
