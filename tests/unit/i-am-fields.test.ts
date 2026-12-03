import { describe, expect, it, vi } from 'vitest'
import type { LoadedPhoto } from '../../src/lib/image/decode'
import { EXIF_MANAGED_FIELDS } from '../../src/lib/image/exif'
import { editorReducer, initialEditorState } from '../../src/state/editor'
import type { EditorState } from '../../src/state/editor'
import type { ContentValue, FieldDefinition } from '../../src/styles/types'

const defaults = Object.freeze({ statement: 'SLOGAN', position: 'center', watermarkScale: 100, backing: false, backingOpacity: 50 })
const fields: readonly FieldDefinition[] = [
  { key: 'statement', label: '宣言', type: 'text', maxLength: 120, preserveOnPhotoChange: true, normalize: (value) => value.replace(/[a-z]/gu, (letter) => letter.toUpperCase()).replace(/\s+/gu, ' ').trim().slice(0, 120) },
  { key: 'position', label: '位置', type: 'select', options: ['upper', 'center', 'lower'].map((value) => ({ label: value, value })) },
  { key: 'watermarkScale', label: '水印大小', type: 'range', min: 50, max: 150, step: 1, unit: '%' },
  { key: 'backing', label: '深色底衬', type: 'toggle' },
  { key: 'backingOpacity', label: '底衬不透明度', type: 'range', min: 0, max: 100, step: 1, unit: '%', enabledBy: 'backing' },
]
function photo(): LoadedPhoto {
  return { file: new File([], 'slogan.jpg'), bitmap: {} as ImageBitmap, original: { width: 96, height: 64 }, preview: { width: 96, height: 64 }, orientation: 1, metadata: {}, decodeMs: 1, decodePath: 'bitmap-resize', release: vi.fn() }
}
function load(state: EditorState = initialEditorState(defaults, fields)) {
  return editorReducer(state, { type: 'loaded', requestId: state.requestId, photo: photo(), defaults, fields })
}

describe('P08 declared editor field validation', () => {
  it.each([50, 51, 99, 100, 149, 150])('preserves valid range %s and toggle false/true across photo replacement', (watermarkScale) => {
    for (const backing of [true, false]) {
      const loaded = load()
      let edited = editorReducer(loaded, { type: 'select', key: 'watermarkScale', value: watermarkScale })
      edited = editorReducer(edited, { type: 'select', key: 'backing', value: backing })
      edited = editorReducer(edited, { type: 'select', key: 'position', value: 'upper' })
      edited = editorReducer(edited, { type: 'edit', key: 'statement', value: 'draft' })
      const replaced = load(edited)
      expect(replaced.content).toEqual({ ...defaults, statement: 'draft', position: 'upper', watermarkScale, backing })
      expect(replaced.photo).not.toBe(loaded.photo)
      expect(loaded.content).toEqual(defaults)
      expect(editorReducer(replaced, { type: 'select', key: 'watermarkScale', value: watermarkScale })).toBe(replaced)
      expect(editorReducer(replaced, { type: 'select', key: 'backing', value: backing })).toBe(replaced)
    }
  })

  it.each([49, 151, 50.5, NaN, Infinity, -Infinity, '100', '', true, false] satisfies ContentValue[])('rejects invalid range %s without changing identity or revision', (value) => {
    const loaded = load()
    const result = editorReducer(loaded, { type: 'select', key: 'watermarkScale', value })
    expect(result).toBe(loaded)
    expect(result.content).toBe(loaded.content)
    expect(result.revision).toBe(1)
    expect(load({ ...loaded, content: { ...loaded.content, watermarkScale: value } }).content.watermarkScale).toBe(100)
  })

  it.each([0, 1, 49, 50, 99, 100])('retains valid opacity %s including when the backing is subsequently disabled', (backingOpacity) => {
    const loaded = load()
    let edited = editorReducer(loaded, { type: 'select', key: 'backing', value: true })
    edited = editorReducer(edited, { type: 'select', key: 'backingOpacity', value: backingOpacity })
    expect(edited.content.backingOpacity).toBe(backingOpacity)
    expect(editorReducer(edited, { type: 'select', key: 'backingOpacity', value: backingOpacity })).toBe(edited)
    expect(load(edited).content).toEqual({ ...defaults, backing: true, backingOpacity })
    edited = editorReducer(edited, { type: 'select', key: 'backing', value: false })
    expect(load(edited).content).toEqual({ ...defaults, backing: false, backingOpacity })
    expect(editorReducer(edited, { type: 'select', key: 'backing', value: true }).content.backingOpacity).toBe(backingOpacity)
  })

  it.each([-1, 101, 0.5, 50.5, NaN, Infinity, -Infinity, '50', '', true, false] satisfies ContentValue[])('rejects invalid opacity %s without changing identity or revision and resets forged values on import', (value) => {
    const loaded = load()
    expect(editorReducer(loaded, { type: 'select', key: 'backingOpacity', value })).toBe(loaded)
    expect(loaded.revision).toBe(1)
    expect(load({ ...loaded, content: { ...loaded.content, backingOpacity: value } }).content.backingOpacity).toBe(50)
  })

  it.each(['false', 'true', '', 0, 1, NaN] satisfies ContentValue[])('rejects non-boolean toggle %s and does not retain it on replacement', (value) => {
    const loaded = load()
    expect(editorReducer(loaded, { type: 'select', key: 'backing', value })).toBe(loaded)
    expect(load({ ...loaded, content: { ...loaded.content, backing: value } }).content.backing).toBe(false)
  })

  it('rejects undeclared options and cross-type edits even when a default key exists', () => {
    const initial = initialEditorState({ ...defaults, undeclared: 'no field' }, fields)
    const loaded = editorReducer(initial, { type: 'loaded', requestId: 0, photo: photo(), defaults: initial.content })
    for (const key of ['position', 'watermarkScale', 'backing', 'backingOpacity', 'undeclared']) {
      expect(editorReducer(loaded, { type: 'edit', key, value: 'forged' })).toBe(loaded)
    }
    for (const [key, value] of [['statement', 'forged'], ['position', 'invalid'], ['position', 100], ['undeclared', 'changed']] as const) {
      expect(editorReducer(loaded, { type: 'select', key, value })).toBe(loaded)
    }
    expect(loaded.fields).toBe(fields)
  })

  it('validates fractional steps relative to min without rejecting floating point roundoff', () => {
    const decimalFields: readonly FieldDefinition[] = [{ key: 'size', label: 'Size', type: 'range', min: 0.1, max: 0.9, step: 0.1 }]
    const initial = initialEditorState({ size: 0.1 }, decimalFields)
    const loaded = editorReducer(initial, { type: 'loaded', requestId: 0, photo: photo(), defaults: initial.content })
    expect(editorReducer(loaded, { type: 'select', key: 'size', value: 0.3 }).content.size).toBe(0.3)
    expect(editorReducer(loaded, { type: 'select', key: 'size', value: 0.35 })).toBe(loaded)
  })

  it('keeps text drafts and commits ASCII-only normalization, whitespace and max length', () => {
    const loaded = load()
    const draft = editorReducer(loaded, { type: 'edit', key: 'statement', value: '  café straße   世界  ' })
    expect(draft.content.statement).toBe('  café straße   世界  ')
    const committed = editorReducer(draft, { type: 'edit', key: 'statement', value: String(draft.content.statement), commit: true })
    expect(committed.content.statement).toBe('CAFé STRAßE 世界')
    expect(committed.photo).toBe(loaded.photo)
    expect(editorReducer(committed, { type: 'edit', key: 'statement', value: 'a'.repeat(200) }).content.statement).toBe('a'.repeat(120))
    expect(editorReducer(committed, { type: 'edit', key: 'statement', value: String(committed.content.statement), commit: true })).toBe(committed)
  })

  it('retains in-range surrogate drafts but never creates a half pair by enforcing maxLength', () => {
    const loaded = load()
    const prefix = 'a'.repeat(118)
    const pending = editorReducer(loaded, { type: 'edit', key: 'statement', value: prefix + '\uD83C' })
    expect(pending.content.statement).toBe(prefix + '\uD83C')
    const completed = editorReducer(pending, { type: 'edit', key: 'statement', value: String(pending.content.statement) + '\uDF31' })
    expect(completed.content.statement).toBe(prefix + '🌱')
    expect(editorReducer(completed, { type: 'edit', key: 'statement', value: String(completed.content.statement) + 'z' }).content.statement).toBe(prefix + '🌱')
    const overflow = 'a'.repeat(119) + '🌱'
    expect(editorReducer(loaded, { type: 'edit', key: 'statement', value: overflow }).content.statement).toBe('a'.repeat(119))
    // Even an independent normalizer that slices through the pair cannot commit it.
    expect(editorReducer(loaded, { type: 'edit', key: 'statement', value: overflow, commit: true }).content.statement).toBe('A'.repeat(119))
    expect(editorReducer(pending, { type: 'edit', key: 'statement', value: String(pending.content.statement), commit: true }).content.statement).toBe(prefix.toUpperCase())
  })

  it('does not normalize fields without a normalizer, including case, spacing and IME drafts', () => {
    const textFields: readonly FieldDefinition[] = [{ key: 'title', label: '标题', type: 'text', maxLength: 120 }]
    const initial = initialEditorState({ title: 'Poetry' }, textFields)
    const loaded = editorReducer(initial, { type: 'loaded', requestId: 0, photo: photo(), defaults: initial.content })
    const value = '  Poetry  e\u0301 中文 🌱  '
    const draft = editorReducer(loaded, { type: 'edit', key: 'title', value })
    expect(draft.content.title).toBe(value)
    expect(editorReducer(draft, { type: 'edit', key: 'title', value, commit: true })).toBe(draft)
    const pending = editorReducer(draft, { type: 'edit', key: 'title', value: 'ni \uD83C' })
    expect(pending.content.title).toBe('ni \uD83C')
    expect(editorReducer(pending, { type: 'edit', key: 'title', value: 'ni \uD83C', commit: true })).toBe(pending)
    expect(editorReducer(pending, { type: 'edit', key: 'title', value: 'ni 🌱' }).content.title).toBe('ni 🌱')
  })

  it.each(EXIF_MANAGED_FIELDS)('refreshes EXIF %s even if a text field opts into session preservation', (key) => {
    const textFields: readonly FieldDefinition[] = [{ key, label: key, type: 'text', maxLength: 120, preserveOnPhotoChange: true }]
    const initial = initialEditorState({ [key]: 'forged' }, textFields)
    expect(initial.content[key]).toBe('')
    const loaded = editorReducer(initial, { type: 'loaded', requestId: 0, photo: { ...photo(), metadata: { [key]: 'first photo' } }, defaults: initial.content })
    expect(loaded.content[key]).toBe('first photo')
    const replaced = editorReducer(loaded, { type: 'loaded', requestId: 0, photo: { ...photo(), metadata: { [key]: 'next photo' } }, defaults: initial.content })
    expect(replaced.content[key]).toBe('next photo')
    expect(editorReducer(replaced, { type: 'loaded', requestId: 0, photo: photo(), defaults: initial.content }).content[key]).toBe('')
  })

  it.each(EXIF_MANAGED_FIELDS)('keeps EXIF %s read-only even under a conflicting range or toggle declaration', (key) => {
    for (const field of [
      { key, label: key, type: 'range', min: 0, max: 100, step: 1 },
      { key, label: key, type: 'toggle' },
    ] satisfies FieldDefinition[]) {
      const initial = initialEditorState({ [key]: 'forged' }, [field])
      const loaded = editorReducer(initial, { type: 'loaded', requestId: 0, photo: { ...photo(), metadata: { [key]: 'actual EXIF' } }, defaults: initial.content })
      expect(initial.content[key]).toBe('')
      expect(loaded.content[key]).toBe('actual EXIF')
      expect(editorReducer(loaded, { type: 'edit', key, value: 'changed', commit: true })).toBe(loaded)
      for (const value of [0, 100, false, true]) expect(editorReducer(loaded, { type: 'select', key, value })).toBe(loaded)
    }
  })
})
