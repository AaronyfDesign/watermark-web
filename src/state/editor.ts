import type { LoadedPhoto } from '../lib/image/decode'
import { isExifManagedField } from '../lib/image/exif'
import type { ContentValue, FieldDefinition, StyleContent } from '../styles/types'

export interface EditorState {
  readonly requestId: number
  readonly photo: LoadedPhoto | null
  readonly content: StyleContent
  readonly loading: boolean
  readonly error: string | null
  readonly revision: number
}
export type EditorAction =
  | { type: 'loading'; requestId: number }
  | { type: 'loaded'; requestId: number; photo: LoadedPhoto; defaults: StyleContent; fields?: readonly FieldDefinition[] }
  | { type: 'failed'; requestId: number; message: string }
  | { type: 'edit'; key: string; value: string }
  | { type: 'select'; key: string; value: ContentValue }

export function initialEditorState(defaults: StyleContent): EditorState {
  // Preserve normal empty defaults by identity; a style cannot invent EXIF values.
  let content = defaults
  for (const key of Object.keys(defaults)) {
    if (isExifManagedField(key) && defaults[key] !== '') {
      content = { ...content, [key]: '' }
    }
  }
  return { requestId: 0, photo: null, content, loading: false, error: null, revision: 0 }
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'loading':
      return { ...state, requestId: action.requestId, loading: true, error: null }
    case 'loaded': {
      if (action.requestId !== state.requestId) return state
      const content: Record<string, ContentValue> = { ...action.defaults }
      for (const key of Object.keys(content)) {
        if (isExifManagedField(key)) {
          const metadata = Object.hasOwn(action.photo.metadata, key) ? action.photo.metadata[key] : undefined
          content[key] = typeof metadata === 'string' ? metadata : ''
          continue
        }
        const field = action.fields?.find((candidate) => candidate.key === key)
        const previous = state.content[key]
        if (field?.type === 'select') {
          // Keep valid user selections, without allowing EXIF to change their types.
          if (previous !== undefined && field.options.some((option) => option.value === previous)) content[key] = previous
        }
      }
      return { ...state, photo: action.photo, content, loading: false, error: null, revision: state.revision + 1 }
    }
    case 'failed':
      if (action.requestId !== state.requestId) return state
      return { ...state, loading: false, error: action.message }
    case 'edit':
      if (isExifManagedField(action.key) || !state.photo || !Object.hasOwn(state.content, action.key) || typeof state.content[action.key] !== 'string') return state
      return { ...state, content: { ...state.content, [action.key]: action.value }, revision: state.revision + 1 }
    case 'select':
      if (isExifManagedField(action.key) || !state.photo || !Object.hasOwn(state.content, action.key) || state.content[action.key] === action.value) return state
      return { ...state, content: { ...state.content, [action.key]: action.value }, revision: state.revision + 1 }
  }
}
