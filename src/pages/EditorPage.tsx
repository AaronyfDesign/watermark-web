import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { PhotoPreview } from '../components/PhotoPreview'
import { ExportPanel } from '../components/ExportPanel'
import { PhotoImporter } from '../lib/image/importer'
import { decodePreview } from '../lib/image/decode'
import type { LoadedPhoto } from '../lib/image/decode'
import { isExifManagedField } from '../lib/image/exif'
import { usePhotoPalette } from '../lib/palette/use-palette'
import type { PhotoPaletteState } from '../lib/palette/use-palette'
import { editorReducer, initialEditorState } from '../state/editor'
import type { FieldDefinition, WatermarkStyleDefinition } from '../styles/types'

const EMPTY_PALETTE: readonly string[] = Object.freeze([])

type TextFieldDefinition = Extract<FieldDefinition, { type: 'text' }>
type TextSelection = { start: number; end: number; direction: 'forward' | 'backward' | 'none' }

function textDraft(field: TextFieldDefinition, value: string): string {
  if (!field.normalize) return value
  // A keyboard may deliver an emoji as two UTF-16 input events. Only a draft
  // may retain the pending high surrogate; the commit/render normalizer removes it.
  const pendingSurrogate = /[\uD800-\uDBFF]$/u.test(value) ? value.slice(-1) : ''
  const text = pendingSurrogate ? value.slice(0, -1) : value
  let normalized = field.normalize(text)
  // A trailing separator must survive until the next word or a blur commit.
  if (/\s$/u.test(text) && !/\s$/u.test(normalized)) normalized += ' '
  normalized += pendingSurrogate
  return normalized.length > field.maxLength
    ? normalized.slice(0, field.maxLength).replace(/[\uD800-\uDBFF]$/u, '') : normalized
}

function readSelection(input: HTMLInputElement): TextSelection {
  return { start: input.selectionStart ?? 0, end: input.selectionEnd ?? 0, direction: input.selectionDirection ?? 'none' }
}

function TextField({ field, value, onEdit }: {
  field: TextFieldDefinition; value: string; onEdit: (value: string, commit?: boolean) => void
}) {
  const id = `editor-text-${field.key}`
  const managed = isExifManagedField(field.key)
  const input = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const commitAfterComposition = useRef(false)
  const [compositionDraft, setCompositionDraft] = useState<string | null>(null)
  const pendingSelection = useRef<(TextSelection & { value: string }) | null>(null)
  // Whitespace collapse can leave the reducer unchanged but still move the DOM caret.
  const [, restoreSelection] = useReducer((revision: number) => revision + 1, 0)

  useLayoutEffect(() => {
    const selection = pendingSelection.current
    pendingSelection.current = null
    const element = input.current
    if (!selection || !element || composing.current || element.ownerDocument.activeElement !== element
      || element.value !== selection.value) return
    element.setSelectionRange(selection.start, selection.end, selection.direction)
  })

  function updateDraft(raw: string, selection: TextSelection) {
    const next = textDraft(field, raw)
    if (field.normalize) {
      const mapOffset = (offset: number) => {
        const prefix = raw.slice(0, offset)
        // Leading whitespace is removed, unlike the separator after a word.
        if (/^\s*$/u.test(prefix) && /\S/u.test(raw)) return 0
        return Math.min(textDraft(field, prefix).length, next.length)
      }
      pendingSelection.current = { start: mapOffset(selection.start), end: mapOffset(selection.end), direction: selection.direction, value: next }
      restoreSelection()
    }
    onEdit(next)
  }

  return <label className="editor-field" htmlFor={id}>
    <span id={`${id}-label`}>{field.label}</span>
    <input ref={input} id={id} type="text" value={compositionDraft ?? value} maxLength={compositionDraft === null ? field.maxLength : undefined}
      readOnly={managed} placeholder={managed ? '未记录' : field.placeholder ?? '未记录'}
      aria-labelledby={`${id}-label`}
      onChange={(event) => {
        if (managed) return
        const element = event.currentTarget
        const isComposing = composing.current || ('isComposing' in event.nativeEvent && event.nativeEvent.isComposing)
        if (field.normalize && isComposing) {
          composing.current = true
          pendingSelection.current = null
          // Keep the entire candidate locally, even beyond maxLength, until IME
          // confirms it. Clipping it in the reducer would lose grapheme context.
          setCompositionDraft(element.value)
        } else updateDraft(element.value, readSelection(element))
      }}
      onPaste={(event) => {
        if (!field.normalize || managed || composing.current) return
        const inserted = event.clipboardData.getData('text/plain')
        if (!inserted) return
        // Inspect the full insertion before native maxLength can split a grapheme.
        event.preventDefault()
        const element = event.currentTarget
        const selection = readSelection(element)
        const raw = element.value.slice(0, selection.start) + inserted + element.value.slice(selection.end)
        const caret = selection.start + inserted.length
        updateDraft(raw, { start: caret, end: caret, direction: 'none' })
      }}
      onCompositionStart={(event) => {
        if (!field.normalize || managed) return
        composing.current = true
        commitAfterComposition.current = false
        pendingSelection.current = null
        setCompositionDraft(event.currentTarget.value)
      }}
      onCompositionEnd={(event) => {
        if (!field.normalize || managed) return
        composing.current = false
        setCompositionDraft(null)
        if (commitAfterComposition.current) onEdit(event.currentTarget.value, true)
        else updateDraft(event.currentTarget.value, readSelection(event.currentTarget))
        commitAfterComposition.current = false
      }}
      onBlur={(event) => {
        pendingSelection.current = null
        if (!field.normalize || managed) return
        if (composing.current) commitAfterComposition.current = true
        else onEdit(event.currentTarget.value, true)
      }} />
  </label>
}

// Mount the hook only for styles declaring a paletteCount select.
function PhotoPaletteBridge({ photo, count, children }: {
  photo: LoadedPhoto | null; count: PhotoPaletteState['count']; children: (palette: PhotoPaletteState) => ReactNode
}) {
  const palette = usePhotoPalette(photo, count)
  return children(palette)
}

export function EditorPage({ style }: { readonly style: WatermarkStyleDefinition }) {
  return <StyleEditor key={style.id} style={style} />
}

function StyleEditor({ style }: { readonly style: WatermarkStyleDefinition }) {
  const [state, dispatch] = useReducer(editorReducer, style, (definition) => initialEditorState(definition.defaultContent, definition.fields))
  const [textSession, setTextSession] = useState({ photo: state.photo, version: 0 })
  // Reset all transient text state before committing a newly accepted photo,
  // even when its defaults are unchanged. Loading and failed requests keep the
  // same photo, so they must not remount inputs or disturb composition/focus.
  if (textSession.photo !== state.photo) {
    setTextSession({ photo: state.photo, version: textSession.version + 1 })
  }
  const [dragging, setDragging] = useState(false)
  const [importer] = useState(() => new PhotoImporter((file, signal) => style.metadataMode === 'orientation-only'
    ? decodePreview(file, signal, 'orientation-only') : decodePreview(file, signal)))
  const input = useRef<HTMLInputElement>(null)
  const resources = useRef(new Set<LoadedPhoto>())
  const available = style.renderingStatus === 'available'
  const selectFields = style.fields.filter((field) => field.type === 'select')
  const paletteField = selectFields.find((field) => field.key === 'paletteCount')
  const paletteCount = paletteField?.options.some((option) => option.value === state.content.paletteCount)
    && (state.content.paletteCount === 4 || state.content.paletteCount === 5) ? state.content.paletteCount : null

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

  function renderSelect(field: Extract<FieldDefinition, { type: 'select' }>) {
    const id = field.key === 'paletteCount' ? 'palette-count' : `editor-select-${field.key}`
    return <label className="editor-field" htmlFor={id} key={field.key}>
      <span id={`${id}-label`}>{field.label}</span>
      <select id={id} value={JSON.stringify(state.content[field.key]) ?? ''} disabled={!available || !state.photo || isExifManagedField(field.key)}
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

  function renderField(field: FieldDefinition) {
    switch (field.type) {
      case 'text': return <TextField key={`${textSession.version}:${field.key}`} field={field} value={String(state.content[field.key] ?? '')}
        onEdit={(value, commit = false) => dispatch({ type: 'edit', key: field.key, value, commit })} />
      case 'select': return renderSelect(field)
      case 'range': {
        const id = `editor-range-${field.key}`
        return <label className="editor-field" htmlFor={id} key={field.key}>
          <span><span id={`${id}-label`}>{field.label}</span><output htmlFor={id}>{state.content[field.key]}{field.unit}</output></span>
          <input id={id} type="range" min={field.min} max={field.max} step={field.step} value={Number(state.content[field.key])}
            disabled={!available || !state.photo || isExifManagedField(field.key)} aria-labelledby={`${id}-label`}
            onChange={(event) => dispatch({ type: 'select', key: field.key, value: event.currentTarget.valueAsNumber })} />
        </label>
      }
      case 'toggle': {
        const id = `editor-toggle-${field.key}`
        return <label className="editor-field editor-toggle" htmlFor={id} key={field.key}>
          <span id={`${id}-label`}>{field.label}</span>
          <input id={id} type="checkbox" role="switch" checked={state.content[field.key] === true}
            disabled={!available || !state.photo || isExifManagedField(field.key)} aria-labelledby={`${id}-label`}
            onChange={(event) => dispatch({ type: 'select', key: field.key, value: event.currentTarget.checked })} />
        </label>
      }
    }
  }

  const choosePhoto = <button key="choose-photo" type="button" className="button button-primary" disabled={!available} onClick={() => input.current?.click()}>{state.photo ? '更换照片' : '选择照片'}</button>

  function renderEditor(palette: PhotoPaletteState | null) {
    const colors = palette?.colors ?? EMPTY_PALETTE
    const paletteMessage = !palette || palette.status === 'idle' ? null
      : palette.status === 'extracting' ? '正在提取主色…'
        : palette.status === 'fallback' ? `主色提取失败：${palette.error}`
          : `已提取 ${palette.colors.length} 个主色`
    return <div className="editor-page">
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
            <PhotoPreview key={state.photo.file.name + ':' + state.photo.decodeMs} photo={state.photo} style={style} content={state.content} revision={state.revision} palette={colors} />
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
            {style.fields.filter((field) => field !== paletteField).map(renderField)}
          </div> : <div className="summary-preview"><img src={style.thumbnail} alt={style.thumbnailAlt}
            width={style.thumbnailDimensions?.width} height={style.thumbnailDimensions?.height} /></div>}
          {paletteField && palette && <div id="palette-status" className="summary-content palette-settings"
            data-palette-status={palette.status} data-palette-colors={JSON.stringify(palette.colors)}
            data-palette-count={palette.count} data-palette-job={palette.job} data-palette-mode={palette.mode ?? ''}
            data-palette-ms={palette.computeMs?.toFixed(1) ?? ''} data-palette-total-ms={palette.totalMs?.toFixed(1) ?? ''}
            data-palette-sample={palette.sample ? `${palette.sample.width}x${palette.sample.height}` : ''}
            data-palette-retained={palette.status === 'extracting' && palette.colors.length > 0}>
            {renderSelect(paletteField)}
            {paletteMessage && <p className="palette-status" role="status" aria-live="polite" aria-atomic="true">{paletteMessage}</p>}
          </div>}
          <ExportPanel photo={state.photo} style={style} content={state.content} palette={colors} loading={state.loading}
            ready={available && (!palette || paletteCount === null || palette.status === 'ready' || palette.status === 'fallback')} />
        </aside>
      </div>
    </div>
  }

  return paletteField
    ? <PhotoPaletteBridge photo={available ? state.photo : null} count={paletteCount}>{renderEditor}</PhotoPaletteBridge>
    : renderEditor(null)
}
