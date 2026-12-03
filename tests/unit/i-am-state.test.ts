import { describe, expect, it, vi } from 'vitest'
import { editorReducer, initialEditorState } from '../../src/state/editor'
import type { EditorState } from '../../src/state/editor'
import type { LoadedPhoto } from '../../src/lib/image/decode'
import { EXIF_MANAGED_FIELDS } from '../../src/lib/image/exif'
import { iAmSloganStyle as style } from '../../src/styles/i-am-slogan/definition'
import { createIAmInitialContent, INITIAL_STATEMENTS } from '../../src/styles/i-am-slogan/content'
import { poetryOfNatureStyle } from '../../src/styles/poetry-of-nature/definition'
import type { ContentValue, StyleContent } from '../../src/styles/types'

function photo(metadata: StyleContent = {}): LoadedPhoto {
  return {
    file: new File(['photo'], 'slogan.jpg', { type: 'image/jpeg' }), bitmap: {} as ImageBitmap,
    original: { width: 4001, height: 6001 }, preview: { width: 1365, height: 2048 },
    orientation: 6, metadata, decodeMs: 1, decodePath: 'bitmap-resize', release: vi.fn(),
  }
}
function load(state = initialEditorState(style.defaultContent), image = photo()): EditorState {
  return editorReducer(state, { type: 'loaded', requestId: state.requestId, photo: image, defaults: style.defaultContent, fields: style.fields })
}
function normalize(value: string): string {
  const field = style.fields.find((candidate) => candidate.key === 'statement')
  if (field?.type !== 'text' || !field.normalize) throw new Error('Statement must declare its normalizer')
  return field.normalize(value)
}

const forbiddenKeys = ['prefix', 'title', ...EXIF_MANAGED_FIELDS, 'paletteCount', 'GPSLatitude', 'GPSLongitude', 'XMP']

describe('P08 I AM content normalization', () => {
  it.each([
    ['  still   blooming  ', 'STILL BLOOMING'],
    ['\tnew\nneighbor\r\n', 'NEW NEIGHBOR'],
    ['  hello\u00a0\u3000世界 🌱  ', 'HELLO 世界 🌱'],
    ['café straße déjà Ελληνικά 中文 👩🏽‍🚀', 'CAFé STRAßE DéJà Ελληνικά 中文 👩🏽‍🚀'],
    ['', ''], [' \t\n\u3000', ''], ['a'.repeat(200), 'A'.repeat(120)],
  ])('normalizes %j with ASCII-only capitalization and preserves other Unicode', (input, expected) => {
    expect(normalize(input)).toBe(expected)
    expect(normalize(normalize(input))).toBe(expected)
    expect(normalize(input).length).toBeLessThanOrEqual(120)
  })

  it.each(['e\u0301', 'e\u0301\u0327', '👩🏽‍🚀', '👨‍👩‍👧‍👦', '🇨🇳', '1\uFE0F\u20E3'])('caps UTF-16 length only at complete %s grapheme boundaries', (grapheme) => {
    const normalizedGrapheme = grapheme.replace('e', 'E')
    const exactPrefix = 'a'.repeat(120 - grapheme.length)
    expect(normalize(exactPrefix + grapheme)).toBe(exactPrefix.toUpperCase() + normalizedGrapheme)
    expect(normalize(exactPrefix + grapheme + 'z')).toBe(exactPrefix.toUpperCase() + normalizedGrapheme)
    for (let remaining = 1; remaining < grapheme.length; remaining += 1) {
      const prefix = 'a'.repeat(120 - remaining)
      const result = normalize(prefix + grapheme + 'z')
      expect(result).toBe(prefix.toUpperCase())
      expect(result.length).toBeLessThanOrEqual(120)
      expect(normalize(result)).toBe(result)
    }
  })

  it('removes already orphaned surrogates without removing valid pairs or combining marks', () => {
    expect(normalize('\uD83Chello\uDF31 🌱 e\u0301\uD83D')).toBe('HELLO 🌱 E\u0301')
    expect(normalize('a'.repeat(119) + '\uD83C')).toBe('A'.repeat(119))
    expect(normalize('a'.repeat(118) + '🌱')).toBe('A'.repeat(118) + '🌱')
    expect(normalize('a'.repeat(119) + '🌱')).toBe('A'.repeat(119))
  })

  it('falls back to surrogate-safe code points when Intl.Segmenter is unavailable', () => {
    const descriptor = Object.getOwnPropertyDescriptor(Intl, 'Segmenter')
    Object.defineProperty(Intl, 'Segmenter', { configurable: true, value: undefined })
    try {
      expect(normalize('a'.repeat(119) + '🌱')).toBe('A'.repeat(119))
      expect(normalize('a'.repeat(118) + '🌱z')).toBe('A'.repeat(118) + '🌱')
      // The fallback promises code point safety, not a replacement grapheme algorithm.
      expect(normalize('a'.repeat(119) + 'e\u0301')).toBe('A'.repeat(119) + 'E')
      expect(normalize('hello \uD83C')).toBe('HELLO')
    } finally {
      if (descriptor) Object.defineProperty(Intl, 'Segmenter', descriptor)
      else Reflect.deleteProperty(Intl, 'Segmenter')
    }
  })

  it('keeps the fixed prefix out of defaults and normalization', () => {
    expect(style.defaultContent).toEqual({ statement: 'SLOGAN', position: 'center', watermarkScale: 100, backing: false, backingOpacity: 50 })
    expect(normalize('your new neighbor')).toBe('YOUR NEW NEIGHBOR')
    expect(normalize('')).toBe('')
    expect(style.defaultContent).not.toHaveProperty('prefix')
  })
})

describe('I AM session initialization', () => {
  it('declares the exact candidates and keeps a frozen deterministic fallback', () => {
    expect(INITIAL_STATEMENTS).toEqual(['SLOGAN', 'DEFAULT', 'whatever it takes'])
    expect(style.createInitialContent).toBe(createIAmInitialContent)
    expect(style.defaultContent).toEqual({ statement: 'SLOGAN', position: 'center', watermarkScale: 100, backing: false, backingOpacity: 50 })
    expect(Object.isFrozen(style.defaultContent)).toBe(true)
  })

  it.each([
    [-Number.MAX_VALUE, 'SLOGAN'], [-1, 'SLOGAN'], [-0, 'SLOGAN'], [0, 'SLOGAN'],
    [Number.MIN_VALUE, 'SLOGAN'], [1 / 3 - Number.EPSILON, 'SLOGAN'],
    [1 / 3, 'DEFAULT'], [0.5, 'DEFAULT'], [2 / 3 - Number.EPSILON, 'DEFAULT'],
    [2 / 3, 'whatever it takes'], [1 - Number.EPSILON, 'whatever it takes'],
    [1, 'whatever it takes'], [2, 'whatever it takes'], [Number.MAX_VALUE, 'whatever it takes'],
    [NaN, 'SLOGAN'], [Infinity, 'SLOGAN'], [-Infinity, 'SLOGAN'],
  ] as const)('selects and clamps injected random %s to %j with exactly one draw', (value, statement) => {
    const random = vi.fn(() => value)
    const globalRandom = vi.spyOn(Math, 'random')
    const content = createIAmInitialContent(random)
    expect(content).toEqual({ ...style.defaultContent, statement })
    expect(content).not.toBe(style.defaultContent)
    expect(random).toHaveBeenCalledExactlyOnceWith()
    expect(globalRandom).not.toHaveBeenCalled()
    expect(style.defaultContent.statement).toBe('SLOGAN')
  })

  it('uses the current Math.random only when no source is supplied and returns independent sessions', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.5).mockReturnValueOnce(0.99)
    const first = createIAmInitialContent()
    const second: Record<string, ContentValue> = createIAmInitialContent()
    const third = createIAmInitialContent()
    expect([first.statement, second.statement, third.statement]).toEqual(['SLOGAN', 'DEFAULT', 'whatever it takes'])
    expect(new Set([first, second, third, style.defaultContent]).size).toBe(4)
    second.backingOpacity = 100
    expect(first.backingOpacity).toBe(50)
    expect(third.backingOpacity).toBe(50)
    expect(style.defaultContent.backingOpacity).toBe(50)
    expect(random).toHaveBeenCalledTimes(3)
  })

  it.each([[0, 'SLOGAN'], [0.5, 'DEFAULT'], [0.99, 'whatever it takes']] as const)('retains session candidate %j through first upload, replacement and failures without rerolling', (value, statement) => {
    const random = vi.fn(() => value)
    const initial = initialEditorState(style.createInitialContent(random), style.fields)
    expect(initial.content.statement).toBe(statement)
    let state = load(initial)
    expect(state.content.statement).toBe(statement)
    state = load(state)
    expect(state.content.statement).toBe(statement)
    const pending = editorReducer(state, { type: 'loading', requestId: 2 })
    const failed = editorReducer(pending, { type: 'failed', requestId: 2, message: 'failed' })
    expect(failed.content).toBe(state.content)
    expect(load(failed).content.statement).toBe(statement)
    expect(random).toHaveBeenCalledOnce()
  })
})

describe('P08 I AM state boundary', () => {
  it('does not read or merge EXIF, GPS, XMP or forged editor values during imports', () => {
    const readMetadata = vi.fn(() => { throw new Error('I AM must not read display metadata') })
    const metadata: Record<string, ContentValue> = {}
    for (const key of [...forbiddenKeys, ...Object.keys(style.defaultContent)]) {
      Object.defineProperty(metadata, key, { enumerable: true, get: readMetadata })
    }
    Object.freeze(metadata)
    const initial = initialEditorState(style.defaultContent)
    const image = photo(metadata)
    const state = load(initial, image)
    expect(initial.content).toBe(style.defaultContent)
    expect(initial.photo).toBeNull()
    expect(state.content).toEqual(style.defaultContent)
    expect(Object.keys(state.content)).toEqual(['statement', 'position', 'watermarkScale', 'backing', 'backingOpacity'])
    expect(state.photo).toBe(image)
    expect(state.photo?.orientation).toBe(6)
    expect(state.loading).toBe(false)
    expect(state.revision).toBe(1)
    expect(readMetadata).not.toHaveBeenCalled()
    for (const key of forbiddenKeys) expect(state.content).not.toHaveProperty(key)
    expect(image.metadata).toBe(metadata)
    expect(image.release).not.toHaveBeenCalled()
  })

  it('preserves in-progress trailing spaces while changing only the intended content and revision', () => {
    const loaded = load()
    const edited = editorReducer(loaded, { type: 'edit', key: 'statement', value: 'still ' })
    expect(edited.content.statement).toBe('still ')
    expect(edited.content).toEqual({ ...style.defaultContent, statement: 'still ' })
    expect(edited.content).not.toBe(loaded.content)
    expect(edited.photo).toBe(loaded.photo)
    expect(edited.revision).toBe(loaded.revision + 1)
    expect(loaded.content).toEqual(style.defaultContent)
    expect(normalize(String(edited.content.statement))).toBe('STILL')
    const next = editorReducer(edited, { type: 'edit', key: 'statement', value: 'still blooming' })
    expect(normalize(String(next.content.statement))).toBe('STILL BLOOMING')
    expect(style.defaultContent.statement).toBe('SLOGAN')
    expect(loaded.photo?.release).not.toHaveBeenCalled()
  })

  it('preserves raw IME drafts, bounds cut surrogate pairs, and normalizes full graphemes on commit', () => {
    const loaded = load()
    const pending = editorReducer(loaded, { type: 'edit', key: 'statement', value: 'ni e\u0301 \uD83C' })
    expect(pending.content.statement).toBe('ni e\u0301 \uD83C')
    const completed = editorReducer(pending, { type: 'edit', key: 'statement', value: String(pending.content.statement) + '\uDF31' })
    expect(completed.content.statement).toBe('ni e\u0301 🌱')
    const committed = editorReducer(completed, { type: 'edit', key: 'statement', value: String(completed.content.statement), commit: true })
    expect(committed.content.statement).toBe('NI E\u0301 🌱')
    expect(editorReducer(pending, { type: 'edit', key: 'statement', value: String(pending.content.statement), commit: true }).content.statement).toBe('NI E\u0301')
    expect(editorReducer(loaded, { type: 'edit', key: 'statement', value: 'a'.repeat(119) + '🌱' }).content.statement).toBe('a'.repeat(119))
    for (const grapheme of ['e\u0301', '👩🏽‍🚀']) {
      const result = editorReducer(loaded, { type: 'edit', key: 'statement', value: 'a'.repeat(119) + grapheme, commit: true })
      expect(result.content.statement).toBe('A'.repeat(119))
      expect(result.photo).toBe(loaded.photo)
    }
    expect(loaded.content).toEqual(style.defaultContent)
  })

  it('ignores edits before import and rejects prefix, Poetry and undeclared keys afterwards', () => {
    const initial = initialEditorState(style.defaultContent)
    const loaded = load(initial)
    expect(editorReducer(initial, { type: 'edit', key: 'statement', value: 'ignored' })).toBe(initial)
    for (const key of [...forbiddenKeys, 'unknown']) {
      expect(editorReducer(loaded, { type: 'edit', key, value: 'forged' })).toBe(loaded)
      expect(editorReducer(loaded, { type: 'select', key, value: true })).toBe(loaded)
    }
    expect(loaded.revision).toBe(1)
    expect(loaded.content).toEqual(style.defaultContent)
  })

  it.each(['upper', 'center', 'lower'])('retains the declared string position %s without metadata overwrites', (position) => {
    const loaded = load()
    const selected = editorReducer(loaded, { type: 'select', key: 'position', value: position })
    expect(selected.content).toEqual({ ...style.defaultContent, position })
    expect(selected.photo).toBe(loaded.photo)
    expect(editorReducer(selected, { type: 'select', key: 'position', value: position })).toBe(selected)
    const replaced = load(selected, photo({ position: 'forged', statement: 'EXIF STATEMENT', watermarkScale: 999, backing: true }))
    expect(replaced.content).toEqual({ ...style.defaultContent, position })
    expect(style.defaultContent.position).toBe('center')
  })

  it('commits whitespace on blur and applies numeric range and boolean toggle choices independently', () => {
    const loaded = load()
    let state = editorReducer(loaded, { type: 'edit', key: 'statement', value: '  my   world  ', commit: true })
    expect(state.content.statement).toBe('MY WORLD')
    for (const value of [50, 100, 150]) {
      const previous = state
      state = editorReducer(state, { type: 'select', key: 'watermarkScale', value })
      expect(state.content).toEqual({ ...previous.content, watermarkScale: value })
      expect(state.photo).toBe(loaded.photo)
      expect(editorReducer(state, { type: 'select', key: 'watermarkScale', value })).toBe(state)
    }
    for (const value of [true, false]) {
      const previous = state
      state = editorReducer(state, { type: 'select', key: 'backing', value })
      expect(state.content).toEqual({ ...previous.content, backing: value })
      expect(state.revision).toBe(previous.revision + 1)
      expect(editorReducer(state, { type: 'select', key: 'backing', value })).toBe(state)
    }
    for (const value of [49, 151, 50.5, NaN, Infinity, '100', true]) {
      expect(editorReducer(state, { type: 'select', key: 'watermarkScale', value })).toBe(state)
    }
    for (const value of ['true', 'false', 0, 1]) {
      expect(editorReducer(state, { type: 'select', key: 'backing', value })).toBe(state)
    }
    expect(editorReducer(state, { type: 'select', key: 'position', value: 'outside' })).toBe(state)
    expect(editorReducer(state, { type: 'edit', key: 'position', value: 'upper' })).toBe(state)
    expect(editorReducer(state, { type: 'select', key: 'statement', value: 'forged' })).toBe(state)
    expect(style.defaultContent).toEqual({ statement: 'SLOGAN', position: 'center', watermarkScale: 100, backing: false, backingOpacity: 50 })
  })

  it('retains a good image and content on failed or stale imports without releasing reducer-owned values', () => {
    const loaded = load()
    const edited = editorReducer(loaded, { type: 'edit', key: 'statement', value: '我的世界 🌱' })
    const pending = editorReducer(edited, { type: 'loading', requestId: 2 })
    expect(pending.content).toBe(edited.content)
    expect(pending.revision).toBe(edited.revision)
    expect(editorReducer(pending, { type: 'loaded', requestId: 1, photo: photo(), defaults: style.defaultContent, fields: style.fields })).toBe(pending)
    expect(editorReducer(pending, { type: 'failed', requestId: 1, message: 'stale' })).toBe(pending)
    const failed = editorReducer(pending, { type: 'failed', requestId: 2, message: '图片解码失败' })
    expect(failed.content).toBe(edited.content)
    expect(failed.photo).toBe(loaded.photo)
    expect(failed.revision).toBe(edited.revision)
    expect(failed.error).toBe('图片解码失败')
    expect(failed.loading).toBe(false)
    expect(loaded.photo?.release).not.toHaveBeenCalled()
  })

  it.each(['MY OWN WORDS', '我的宣言 E\u0301 👩🏽‍🚀', '', 'draft with trailing space '])('preserves user statement %j and valid settings on replacement', (statement) => {
    const loaded = load()
    let edited = editorReducer(loaded, { type: 'edit', key: 'statement', value: statement })
    for (const [key, value] of [['position', 'lower'], ['watermarkScale', 150], ['backing', true], ['backingOpacity', 100]] as const) {
      edited = editorReducer(edited, { type: 'select', key, value })
    }
    const image = photo({ statement: 'forged', backingOpacity: 0 })
    const replaced = load(edited, image)
    expect(replaced.content).toEqual({ statement, position: 'lower', watermarkScale: 150, backing: true, backingOpacity: 100 })
    expect(replaced.revision).toBe(edited.revision + 1)
    expect(replaced.photo).toBe(image)
    expect(loaded.photo?.release).not.toHaveBeenCalled()
    expect(image.release).not.toHaveBeenCalled()
    expect(style.defaultContent.statement).toBe('SLOGAN')
  })

  it.each([undefined, false])('does not preserve even a statement field without an explicit opt-in (%s)', (preserveOnPhotoChange) => {
    const fields = [{ key: 'statement', label: 'Statement', type: 'text' as const, maxLength: 120,
      ...(preserveOnPhotoChange === undefined ? {} : { preserveOnPhotoChange }) }]
    const defaults = { statement: 'PHOTO DEFAULT' }
    const initial = initialEditorState(defaults, fields)
    const loaded = editorReducer(initial, { type: 'loaded', requestId: 0, photo: photo(), defaults })
    const edited = editorReducer(loaded, { type: 'edit', key: 'statement', value: 'OLD PHOTO' })
    expect(editorReducer(edited, { type: 'loaded', requestId: 0, photo: photo(), defaults }).content.statement).toBe('PHOTO DEFAULT')
  })

  it.each([true, 0])('falls back to the static statement for malformed preserved values %s', (statement) => {
    const state = load()
    expect(load({ ...state, content: { ...state.content, statement } }).content.statement).toBe('SLOGAN')
  })

  it('keeps Poetry title photo-specific while retaining its valid palette choice and refreshing EXIF', () => {
    const defaults = poetryOfNatureStyle.defaultContent
    const initial = initialEditorState(defaults, poetryOfNatureStyle.fields)
    const loaded = editorReducer(initial, { type: 'loaded', requestId: 0, photo: photo({ equipment: 'OLD CAMERA' }), defaults })
    let edited = editorReducer(loaded, { type: 'edit', key: 'title', value: '  用户标题 café  ' })
    edited = editorReducer(edited, { type: 'select', key: 'paletteCount', value: 4 })
    const replaced = editorReducer(edited, { type: 'loaded', requestId: 0, photo: photo({ equipment: 'NEW CAMERA' }), defaults })
    expect(replaced.content).toEqual({ ...defaults, equipment: 'NEW CAMERA', paletteCount: 4 })
    expect(replaced.content.title).toBe('POETRY OF NATURE')
    expect(edited.content.title).toBe('  用户标题 café  ')
  })

  it('keeps independent Poetry and I AM sessions and defaults isolated', () => {
    const poetryInitial = initialEditorState(poetryOfNatureStyle.defaultContent)
    const poetry = editorReducer(poetryInitial, {
      type: 'loaded', requestId: 0, photo: photo({ equipment: 'NIKON Z 8', statement: 'forged' }),
      defaults: poetryOfNatureStyle.defaultContent, fields: poetryOfNatureStyle.fields,
    })
    const slogan = editorReducer(load(), { type: 'edit', key: 'statement', value: '我的宣言' })
    expect(poetry.content.equipment).toBe('NIKON Z 8')
    expect(poetry.content.title).toBe('POETRY OF NATURE')
    expect(poetry.content.paletteCount).toBe(5)
    for (const key of Object.keys(style.defaultContent)) expect(poetry.content).not.toHaveProperty(key)
    for (const key of Object.keys(poetryOfNatureStyle.defaultContent)) expect(slogan.content).not.toHaveProperty(key)
    expect(initialEditorState(style.defaultContent).content).toEqual(style.defaultContent)
    expect(style.defaultContent.statement).toBe('SLOGAN')
    expect(poetryOfNatureStyle.defaultContent.equipment).toBe('')
  })
})
