import type { LoadedPhoto } from '../lib/image/decode'
import { isExifManagedField } from '../lib/image/exif'
import type { ContentValue, FieldDefinition, StyleContent } from '../styles/types'

export interface EditorState {
  readonly requestId: number
  readonly photo: LoadedPhoto | null
  readonly content: StyleContent
  readonly fields?: readonly FieldDefinition[] | undefined
  readonly loading: boolean
  readonly error: string | null
  readonly revision: number
}
export type EditorAction =
  | { type: 'loading'; requestId: number }
  | { type: 'loaded'; requestId: number; photo: LoadedPhoto; defaults: StyleContent; fields?: readonly FieldDefinition[] }
  | { type: 'failed'; requestId: number; message: string }
  | { type: 'edit'; key: string; value: string; commit?: boolean }
  | { type: 'select'; key: string; value: ContentValue }

export function initialEditorState(defaults: StyleContent, fields?: readonly FieldDefinition[]): EditorState {
  // Preserve normal empty defaults by identity; a style cannot invent EXIF values.
  let content = defaults
  for (const key of Object.keys(defaults)) {
    if (isExifManagedField(key) && defaults[key] !== '') {
      content = { ...content, [key]: '' }
    }
  }
  return { requestId: 0, photo: null, content, fields, loading: false, error: null, revision: 0 }
}

function validChoice(field: FieldDefinition, value: ContentValue | undefined): boolean {
  switch (field.type) {
    case 'select':
      return field.options.some((option) => option.value === value)
    case 'range': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < field.min || value > field.max
        || !Number.isFinite(field.step) || field.step <= 0) return false
      const steps = (value - field.min) / field.step
      return Number.isFinite(steps) && Math.abs(steps - Math.round(steps)) <= Number.EPSILON * Math.max(1, Math.abs(steps)) * 8
    }
    case 'toggle':
      return typeof value === 'boolean'
    case 'text':
      return false
  }
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'loading':
      return { ...state, requestId: action.requestId, loading: true, error: null }
    case 'loaded': {
      if (action.requestId !== state.requestId) return state
      const content: Record<string, ContentValue> = { ...action.defaults }
      const fields = action.fields ?? state.fields
      for (const key of Object.keys(content)) {
        if (isExifManagedField(key)) {
          const metadata = Object.hasOwn(action.photo.metadata, key) ? action.photo.metadata[key] : undefined
          content[key] = typeof metadata === 'string' ? metadata : ''
          continue
        }
        const field = fields?.find((candidate) => candidate.key === key)
        const previous = state.content[key]
        // Session text is opt-in; photo-specific text and EXIF still reset on import.
        if (field?.type === 'text' && field.preserveOnPhotoChange && typeof previous === 'string') content[key] = previous
        else if (field && previous !== undefined && validChoice(field, previous)) content[key] = previous
      }
      return { ...state, photo: action.photo, content, fields, loading: false, error: null, revision: state.revision + 1 }
    }
    case 'failed':
      if (action.requestId !== state.requestId) return state
      return { ...state, loading: false, error: action.message }
    case 'edit': {
      if (!state.photo || !Object.hasOwn(state.content, action.key) || typeof state.content[action.key] !== 'string') return state
      const field = state.fields?.find((candidate) => candidate.key === action.key)
      if (state.fields && field?.type !== 'text') return state
      let value = action.value
      if (field?.type === 'text') {
        // Keep the draft intact while typing (including IME and word separators).
        // Renderers normalize independently; blur commits the field's canonical value.
        if (action.commit && field.normalize) value = field.normalize(value).replace(/[\uD800-\uDFFF]/gu, '')
        // Do not leave half of a pair when enforcing the UTF-16 cap. An in-range
        // draft may still end with a high surrogate awaiting the next input event.
        if (value.length > field.maxLength) value = value.slice(0, field.maxLength).replace(/[\uD800-\uDBFF]$/u, '')
      }
      if (state.content[action.key] === value) return state
      return { ...state, content: { ...state.content, [action.key]: value }, revision: state.revision + 1 }
    }
    case 'select': {
      if (isExifManagedField(action.key) || !state.photo || !Object.hasOwn(state.content, action.key) || state.content[action.key] === action.value) return state
      const field = state.fields?.find((candidate) => candidate.key === action.key)
      if (state.fields && (!field || !validChoice(field, action.value))) return state
      return { ...state, content: { ...state.content, [action.key]: action.value }, revision: state.revision + 1 }
    }
  }
}
