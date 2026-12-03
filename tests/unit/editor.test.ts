import { describe, expect, it, vi } from 'vitest'
import { editorReducer, initialEditorState } from '../../src/state/editor'
import { PhotoImporter } from '../../src/lib/image/importer'
import type { LoadedPhoto } from '../../src/lib/image/decode'
import { poetryOfNatureDefaultContent as defaults } from '../../src/styles/poetry-of-nature/content'
import { poetryOfNatureFields } from '../../src/styles/poetry-of-nature/fields'
import { testStyle } from '../fixtures/test-style'
import type { ContentValue, StyleContent } from '../../src/styles/types'
import { EXIF_MANAGED_FIELDS } from '../../src/lib/image/exif'

const exifContent = Object.freeze({
  photographedAt: '2026.12.02 09:30:05', equipment: 'NIKON Z 8',
  focalLength: '61mm', aperture: 'f/5.0', shutterSpeed: '1/50', iso: 'ISO5000',
})
const emptyExif = { photographedAt: '', equipment: '', focalLength: '', aperture: '', shutterSpeed: '', iso: '' }
const editedExif = Object.freeze({
  photographedAt: '2026.11.30 18:20:45', equipment: 'Canon EOS R5',
  focalLength: '35mm', aperture: 'f/2.8', shutterSpeed: '1/125', iso: 'ISO400',
})

function photo(name: string): LoadedPhoto {
  return { file: new File([], name), bitmap: { close: vi.fn() } as unknown as ImageBitmap, original: { width: 6000, height: 4000 }, preview: { width: 2048, height: 1365 }, orientation: 1, metadata: { equipment: name }, decodeMs: 1, decodePath: 'bitmap-resize', release: vi.fn() }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

describe('editor state and file replacement races', () => {
  it('autofills all six EXIF fields and edits them and the title without mutating source metadata, photo identity or defaults', () => {
    const original = initialEditorState(defaults, poetryOfNatureFields)
    const image = { ...photo('A'), metadata: exifContent }
    const loaded = editorReducer(editorReducer(original, { type: 'loading', requestId: 1 }), { type: 'loaded', requestId: 1, photo: image, defaults })
    expect(loaded.content).toEqual({ ...defaults, ...exifContent })
    let state = editorReducer(loaded, { type: 'edit', key: 'title', value: 'Poetry of winter' })
    expect(state.revision).toBe(2)
    for (const key of EXIF_MANAGED_FIELDS) {
      const previous = state
      const action = { type: 'edit', key, value: editedExif[key] } as const
      state = editorReducer(state, action)
      expect(state).not.toBe(previous)
      expect(state.content).not.toBe(previous.content)
      expect(state.revision).toBe(previous.revision + 1)
      expect(state.content[key]).toBe(editedExif[key])
      expect(previous.content[key]).toBe(exifContent[key])
      expect(editorReducer(state, action)).toBe(state)
    }
    expect(state.photo).toBe(loaded.photo)
    expect(state.content).toEqual({ ...defaults, ...editedExif, title: 'Poetry of winter' })
    expect(state.revision).toBe(2 + EXIF_MANAGED_FIELDS.length)
    expect(loaded.content).toEqual({ ...defaults, ...exifContent })
    expect(defaults).toMatchObject({ ...emptyExif, title: 'POETRY OF NATURE' })
    expect(image.metadata).toBe(exifContent)
    expect(image.metadata).toEqual({ photographedAt: '2026.12.02 09:30:05', equipment: 'NIKON Z 8', focalLength: '61mm', aperture: 'f/5.0', shutterSpeed: '1/50', iso: 'ISO5000' })
    expect(original.photo).toBeNull()
    expect(editorReducer(original, { type: 'edit', key: 'title', value: 'no' })).toBe(original)
    expect(editorReducer(state, { type: 'edit', key: 'unknown', value: 'no' })).toBe(state)
  })
  it('keeps the last good photo on failure, resets content on successful replacement, ignores stale IDs', () => {
    const first = { ...photo('A'), metadata: exifContent }
    let state = editorReducer(initialEditorState(defaults, poetryOfNatureFields), { type: 'loaded', requestId: 0, photo: first, defaults })
    state = editorReducer(state, { type: 'edit', key: 'title', value: 'custom' })
    for (const key of EXIF_MANAGED_FIELDS) state = editorReducer(state, { type: 'edit', key, value: editedExif[key] })
    const content = state.content
    const revision = state.revision
    state = editorReducer(state, { type: 'loading', requestId: 2 })
    expect(state.content).toBe(content)
    expect(state.revision).toBe(revision)
    expect(editorReducer(state, { type: 'loaded', requestId: 1, photo: photo('stale'), defaults })).toBe(state)
    expect(editorReducer(state, { type: 'failed', requestId: 1, message: 'stale' })).toBe(state)
    state = editorReducer(state, { type: 'failed', requestId: 2, message: 'bad file' })
    expect(state.content.title).toBe('custom')
    expect(state.photo).toBe(first)
    expect(state.content).toBe(content)
    expect(state.content).toEqual({ ...defaults, ...editedExif, title: 'custom' })
    expect(state.revision).toBe(revision)
    state = editorReducer(state, { type: 'loaded', requestId: 2, photo: photo('B'), defaults })
    expect(state.content).toEqual({ ...defaults, ...emptyExif, equipment: 'B' })
    expect(state.revision).toBe(revision + 1)
    const replacementExif = { ...exifContent, photographedAt: '2025.01.02 03:04:05', equipment: 'Canon EOS R5', focalLength: '24mm', aperture: 'f/2.8', shutterSpeed: '1/125', iso: 'ISO100' }
    state = editorReducer(state, { type: 'edit', key: 'title', value: 'Another title' })
    for (const key of EXIF_MANAGED_FIELDS) state = editorReducer(state, { type: 'edit', key, value: editedExif[key] })
    state = editorReducer(state, { type: 'loaded', requestId: 2, photo: { ...photo('C'), metadata: replacementExif }, defaults })
    expect(state.content).toEqual({ ...defaults, ...replacementExif })
    for (const key of EXIF_MANAGED_FIELDS) state = editorReducer(state, { type: 'edit', key, value: editedExif[key] })
    state = editorReducer(state, { type: 'loaded', requestId: 2, photo: { ...photo('D'), metadata: {} }, defaults })
    expect(state.content).toEqual({ ...defaults, ...emptyExif })
    expect(first.metadata).toBe(exifContent)
  })
  it('preserves each style defaultContent, including four-color and no-palette styles', () => {
    const four = Object.freeze({ ...defaults, paletteCount: 4 })
    expect(initialEditorState(defaults).content).toBe(defaults)
    expect(initialEditorState(four).content).toBe(four)
    expect(initialEditorState(four).content.paletteCount).toBe(4)
    expect(initialEditorState(testStyle.defaultContent).content).toBe(testStyle.defaultContent)
    expect(initialEditorState(testStyle.defaultContent).content).not.toHaveProperty('title')
    expect(initialEditorState(testStyle.defaultContent).content).not.toHaveProperty('paletteCount')
  })
  it('does not inject undeclared title, palette or metadata keys on upload or replacement', () => {
    const metadata = { title: 'EXIF title', paletteCount: 5, frameCount: '5', equipment: 'camera' }
    Object.defineProperty(metadata, 'caption', { get: () => { throw new Error('Non-EXIF metadata must not be read') } })
    const image = { ...photo('A'), metadata }
    const action = { type: 'loaded', requestId: 0, photo: image, defaults: testStyle.defaultContent, fields: testStyle.fields } as const
    let state = editorReducer(initialEditorState(testStyle.defaultContent), action)
    expect(state.content).toEqual(testStyle.defaultContent)
    state = editorReducer(state, { type: 'edit', key: 'caption', value: 'Edited caption' })
    expect(state.content.caption).toBe('Edited caption')
    expect(state.revision).toBe(2)
    state = editorReducer(state, { ...action, photo: { ...image, file: new File([], 'B') } })
    expect(state.content).toEqual(testStyle.defaultContent)
    expect(state.content).not.toHaveProperty('title')
    expect(state.content).not.toHaveProperty('paletteCount')
  })
  it('preserves valid palette choices across photos while restoring the declared title default', () => {
    let state = editorReducer(initialEditorState(defaults), { type: 'loaded', requestId: 0, photo: photo('A'), defaults, fields: poetryOfNatureFields })
    state = editorReducer(state, { type: 'select', key: 'paletteCount', value: 4 })
    state = editorReducer(state, { type: 'edit', key: 'title', value: 'Custom title' })
    state = editorReducer(state, { type: 'loaded', requestId: 0, photo: { ...photo('B'), metadata: { title: 'EXIF title', paletteCount: 5 } }, defaults, fields: poetryOfNatureFields })
    expect(state.content.paletteCount).toBe(4)
    expect(state.content.title).toBe('POETRY OF NATURE')
    expect(defaults.paletteCount).toBe(5)
  })
  it.each([4, '4', true, false] satisfies ContentValue[])('preserves the raw type of a generic select value %s', (value) => {
    const defaults = { choice: 'initial' }
    const unloaded = initialEditorState(defaults)
    const action = { type: 'select', key: 'choice', value } as const
    expect(editorReducer(unloaded, action)).toBe(unloaded)
    const loaded = editorReducer(unloaded, { type: 'loaded', requestId: 0, photo: photo('A'), defaults })
    const selected = editorReducer(loaded, action)
    expect(selected.content.choice).toBe(value)
    expect(selected.photo).toBe(loaded.photo)
    expect(selected.revision).toBe(loaded.revision + 1)
    expect(editorReducer(selected, action)).toBe(selected)
    expect(editorReducer(selected, { ...action, key: 'undeclared' })).toBe(selected)
  })
  describe.each(EXIF_MANAGED_FIELDS)('EXIF state boundary: %s', (key) => {
    it.each(['forged default', 42, true, false] satisfies ContentValue[])('sanitizes initial default %s without mutating or injecting fields', (value) => {
      const custom = Object.freeze({ caption: 'Custom text', [key]: value })
      const initial = initialEditorState(custom)
      expect(initial.content).toEqual({ caption: 'Custom text', [key]: '' })
      expect(initial.content).not.toBe(custom)
      expect(initial.revision).toBe(0)
      expect(initial.photo).toBeNull()
      expect(custom[key]).toBe(value)
      expect(initialEditorState(initial.content).content).toBe(initial.content)
    })
    it.each([undefined, null, 5000, true, false, [], {}, NaN])('clears missing or wrongly typed metadata %s instead of inheriting defaults or prior content', (value) => {
      const custom = Object.freeze({ ...defaults, [key]: 'forged default' })
      const initial = initialEditorState(custom)
      const previous = editorReducer(initial, { type: 'loaded', requestId: 0, photo: { ...photo('A'), metadata: exifContent }, defaults: custom })
      const edited = editorReducer(previous, { type: 'edit', key, value: editedExif[key] })
      const metadata = (value === undefined ? {} : { [key]: value }) as StyleContent
      const loaded = editorReducer(edited, { type: 'loaded', requestId: 0, photo: { ...photo('B'), metadata }, defaults: custom })
      expect(loaded.content).toEqual({ ...defaults, ...emptyExif })
      expect(edited.content[key]).toBe(editedExif[key])
      expect(previous.content[key]).toBe(exifContent[key])
      expect(custom[key]).toBe('forged default')
    })
    it.each([false, true])('allows text editing and clearing after import but rejects unloaded edits and every select value (EXIF present: %s)', (present) => {
      const initial = initialEditorState(defaults, poetryOfNatureFields)
      const metadata = present ? exifContent : Object.freeze({})
      const loaded = editorReducer(initial, { type: 'loaded', requestId: 0, photo: { ...photo('A'), metadata }, defaults })
      const action = { type: 'edit', key, value: editedExif[key] } as const
      expect(editorReducer(initial, action)).toBe(initial)
      const edited = editorReducer(loaded, action)
      expect(edited.content).toEqual({ ...loaded.content, [key]: editedExif[key] })
      expect(edited.content).not.toBe(loaded.content)
      expect(edited.revision).toBe(loaded.revision + 1)
      expect(edited.photo).toBe(loaded.photo)
      expect(editorReducer(edited, action)).toBe(edited)
      const cleared = editorReducer(edited, { ...action, value: '' })
      expect(cleared.content).toEqual({ ...edited.content, [key]: '' })
      expect(cleared.revision).toBe(edited.revision + 1)
      expect(cleared.photo).toBe(loaded.photo)
      expect(editorReducer(cleared, { ...action, value: '' })).toBe(cleared)
      for (const state of [initial, loaded, edited, cleared]) {
        for (const value of ['forged select', 5000, true, false] satisfies ContentValue[]) {
          const next = editorReducer(state, { type: 'select', key, value })
          expect(next).toBe(state)
          expect(next.content).toBe(state.content)
          expect(next.revision).toBe(state.revision)
        }
      }
      expect(loaded.content[key]).toBe(present ? exifContent[key] : '')
      expect(loaded.photo!.metadata).toBe(metadata)
      expect(metadata).toEqual(present ? exifContent : {})
    })
    it('prioritizes EXIF over a conflicting select declaration and ignores inherited metadata', () => {
      const custom = { ...defaults, [key]: 'forged default' }
      const fields = [{ key, type: 'select', label: key, options: [{ label: 'Forged', value: 'forged default' }] }] as const
      const initial = initialEditorState(custom)
      const forged = { ...initial, content: custom }
      const loaded = editorReducer(forged, { type: 'loaded', requestId: 0, photo: { ...photo('A'), metadata: exifContent }, defaults: custom, fields })
      expect(loaded.content).toEqual({ ...defaults, ...exifContent })
      const metadata = Object.create(exifContent) as StyleContent
      const replaced = editorReducer(loaded, { type: 'loaded', requestId: 0, photo: { ...photo('B'), metadata }, defaults: custom, fields })
      expect(replaced.content).toEqual({ ...defaults, ...emptyExif })
    })
  })
  it.each([new Error('图片解码失败：文件损坏'), 'non-Error failure'])('reports the original error or a concise fallback and allows the next import: %s', async (reason) => {
    const next = photo('recovered.jpg')
    const decode = vi.fn().mockRejectedValueOnce(reason).mockResolvedValueOnce(next)
    const importer = new PhotoImporter(decode)
    const callbacks = { start: vi.fn(), success: vi.fn(), failure: vi.fn() }
    const first = new File([], 'failed.jpg')
    await importer.load(first, callbacks)
    expect(callbacks.start).toHaveBeenCalledExactlyOnceWith(1)
    expect(callbacks.failure).toHaveBeenCalledExactlyOnceWith(1, reason instanceof Error ? reason.message : '图片加载失败。')
    expect(callbacks.success).not.toHaveBeenCalled()
    expect(decode).toHaveBeenCalledExactlyOnceWith(first, expect.any(AbortSignal))
    await importer.load(next.file, callbacks)
    expect(callbacks.start).toHaveBeenLastCalledWith(2)
    expect(callbacks.failure).toHaveBeenCalledOnce()
    expect(callbacks.success).toHaveBeenCalledExactlyOnceWith(2, next)
    expect(next.release).not.toHaveBeenCalled()
    importer.cancel()
    expect(decode.mock.calls[1]![1].aborted).toBe(true)
    expect(next.release).not.toHaveBeenCalled()
  })
  it('newest photo wins even when an old decoder ignores cancellation', async () => {
    const old = deferred<LoadedPhoto>(); const next = deferred<LoadedPhoto>()
    const decode = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
    const importer = new PhotoImporter(decode)
    const callbacks = { start: vi.fn(), success: vi.fn(), failure: vi.fn() }
    const first = importer.load(new File([], 'A'), callbacks)
    const second = importer.load(new File([], 'B'), callbacks)
    expect(decode.mock.calls[0]![1].aborted).toBe(true)
    const a = photo('A'); const b = photo('B')
    next.resolve(b); await second; old.resolve(a); await first
    expect(callbacks.success).toHaveBeenCalledExactlyOnceWith(2, b)
    expect(a.release).toHaveBeenCalledOnce()
    expect(b.release).not.toHaveBeenCalled()
  })
  it('suppresses stale failures and releases late success after unmount', async () => {
    const old = deferred<LoadedPhoto>(); const next = deferred<LoadedPhoto>()
    const importer = new PhotoImporter(vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise))
    const callbacks = { start: vi.fn(), success: vi.fn(), failure: vi.fn() }
    const first = importer.load(new File([], 'A'), callbacks)
    const second = importer.load(new File([], 'B'), callbacks)
    old.reject(new Error('stale failure')); await first
    importer.cancel()
    const b = photo('B'); next.resolve(b); await second
    expect(callbacks.success).not.toHaveBeenCalled()
    expect(callbacks.failure).not.toHaveBeenCalled()
    expect(b.release).toHaveBeenCalledOnce()
  })
})
