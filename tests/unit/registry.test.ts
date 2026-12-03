import { describe, expect, it, vi } from 'vitest'
import { createIAmInitialContent } from '../../src/styles/i-am-slogan/content'
import { createStyleRegistry, getStyleEditorPath, styleRegistry } from '../../src/styles/registry'
import { poetryOfNatureStyle } from '../../src/styles/poetry-of-nature/definition'
import { iAmSloganStyle } from '../../src/styles/i-am-slogan/definition'
import { testStyle } from '../fixtures/test-style'
import { EXIF_MANAGED_FIELDS, isExifManagedField } from '../../src/lib/image/exif'

describe('style registry', () => {
  it('registers the initial style with its defaults, fields and shared renderer', () => {
    const style = styleRegistry.getById('poetry-of-nature')
    expect(styleRegistry.styles).toHaveLength(2)
    expect(style?.name).toBe('POETRY OF NATURE')
    expect(style?.defaultContent).toMatchObject({ title: 'POETRY OF NATURE', paletteCount: 5 })
    expect(style?.render).toBe(poetryOfNatureStyle.render)
    expect(style?.computeLayout).toBe(poetryOfNatureStyle.computeLayout)
    expect(getStyleEditorPath(poetryOfNatureStyle)).toBe('/editor/poetry-of-nature')
  })

  it('registers I AM with exactly five declared controls and no prefix, EXIF or palette content', () => {
    const style = styleRegistry.getById('i-am-slogan')!
    expect(style).toBeDefined()
    expect(style.name).toBe('I AM SLOGAN')
    expect(style.renderingStatus).toBe('available')
    expect(style.metadataMode).toBe('orientation-only')
    expect(style.defaultContent).toEqual({ statement: 'SLOGAN', position: 'center', watermarkScale: 100, backing: false, backingOpacity: 50 })
    expect(style.fields.map(({ key, type }) => ({ key, type }))).toEqual([
      { key: 'statement', type: 'text' }, { key: 'position', type: 'select' },
      { key: 'watermarkScale', type: 'range' }, { key: 'backing', type: 'toggle' },
      { key: 'backingOpacity', type: 'range' },
    ])
    expect(Object.keys(style.defaultContent)).toEqual(style.fields.map(({ key }) => key))
    expect(style.fields.find(({ key }) => key === 'statement')).toMatchObject({ maxLength: 120, normalize: expect.any(Function), preserveOnPhotoChange: true })
    expect(style.fields.find(({ key }) => key === 'position')).toMatchObject({ options: [
      { label: '上部', value: 'upper' }, { label: '居中', value: 'center' }, { label: '下部', value: 'lower' },
    ] })
    expect(style.fields.find(({ key }) => key === 'watermarkScale')).toMatchObject({ min: 50, max: 150, step: 1 })
    expect(style.fields.find(({ key }) => key === 'backingOpacity')).toMatchObject({ min: 0, max: 100, step: 1, unit: '%', enabledBy: 'backing' })
    expect(style.createInitialContent).toBe(createIAmInitialContent)
    for (const key of ['prefix', 'title', ...EXIF_MANAGED_FIELDS, 'paletteCount', 'gps', 'latitude', 'longitude']) {
      expect(style.defaultContent).not.toHaveProperty(key)
      expect(style.fields.some((field) => field.key === key)).toBe(false)
    }
    expect(style.render).toBe(iAmSloganStyle.render)
    expect(style.computeLayout).toBe(iAmSloganStyle.computeLayout)
    expect(style.fonts).toBe(iAmSloganStyle.fonts)
    expect(style.fonts).toEqual(expect.any(Function))
    expect(getStyleEditorPath(style)).toBe('/editor/i-am-slogan')
    expect(Object.isFrozen(style.defaultContent)).toBe(true)
    expect(Object.isFrozen(style.fields)).toBe(true)
    for (const field of style.fields) {
      expect(Object.isFrozen(field)).toBe(true)
      for (const key of ['description', 'helper', 'note', 'tooltip']) expect(field).not.toHaveProperty(key)
    }
    const position = style.fields.find((field) => field.type === 'select')!
    if (position.type === 'select') {
      expect(Object.isFrozen(position.options)).toBe(true)
      for (const option of position.options) expect(Object.isFrozen(option)).toBe(true)
    }
  })

  it('retains the initializer without drawing random content while registering or looking up styles', () => {
    const createInitialContent = vi.fn(createIAmInitialContent)
    const random = vi.fn(() => 0.99)
    const registry = createStyleRegistry([{ ...iAmSloganStyle, createInitialContent }])
    const registered = registry.getById('i-am-slogan')!
    expect(registered.createInitialContent).toBe(createInitialContent)
    expect(createInitialContent).not.toHaveBeenCalled()
    expect(registered.defaultContent.statement).toBe('SLOGAN')
    expect(registered.createInitialContent!(random)).toEqual({ ...registered.defaultContent, statement: 'whatever it takes' })
    expect(random).toHaveBeenCalledOnce()
    expect(createInitialContent).toHaveBeenCalledExactlyOnceWith(random)
    expect(registered.defaultContent.statement).toBe('SLOGAN')
    expect(registry.getById('i-am-slogan')).toBe(registered)
    expect(createInitialContent).toHaveBeenCalledOnce()
    expect(styleRegistry.getById('poetry-of-nature')).not.toHaveProperty('createInitialContent')
    expect(poetryOfNatureStyle.fields.find(({ key }) => key === 'title')).not.toHaveProperty('preserveOnPhotoChange')
  })

  it('adds an independent style without mutating the production registry', () => {
    const registry = createStyleRegistry([...styleRegistry.styles, testStyle])
    expect(registry.styles.map(({ id }) => id)).toEqual(['poetry-of-nature', 'i-am-slogan', 'quiet-moments'])
    expect(registry.getById(testStyle.id)?.defaultContent).toEqual(testStyle.defaultContent)
    expect(styleRegistry.styles).toHaveLength(2)
    expect(styleRegistry.getById(testStyle.id)).toBeUndefined()
    expect(getStyleEditorPath(testStyle)).toBe('/editor/quiet-moments')
  })

  it('does not silently fall back to the first style for an unknown id', () => {
    expect(styleRegistry.getById('unknown')).toBeUndefined()
    expect(styleRegistry.getById('toString')).toBeUndefined()
  })

  it('rejects duplicate ids rather than generating ambiguous routes', () => {
    expect(() => createStyleRegistry([testStyle, testStyle])).toThrow('Duplicate style id')
  })

  it.each(['', '../other', 'has space', 'UPPERCASE', 'style/name', 'style?query', '-prefix'])('rejects unsafe id %j', (id) => {
    expect(() => createStyleRegistry([{ ...testStyle, id }])).toThrow('Invalid style id')
  })

  it('rejects a field without a corresponding default', () => {
    expect(() => createStyleRegistry([{ ...testStyle, defaultContent: {} }])).toThrow('Missing default content')
  })

  it('rejects duplicate field keys', () => {
    expect(() => createStyleRegistry([{ ...testStyle, fields: [testStyle.fields[0], testStyle.fields[0]] }])).toThrow('Duplicate field')
  })

  it('keeps registered defaults and option data immutable', () => {
    const registry = createStyleRegistry([testStyle])
    const style = registry.getById(testStyle.id)
    expect(Object.isFrozen(registry.styles)).toBe(true)
    expect(Object.isFrozen(style)).toBe(true)
    expect(Object.isFrozen(style?.defaultContent)).toBe(true)
    expect(Object.isFrozen(style?.fields)).toBe(true)
    const select = style?.fields.find((field) => field.type === 'select')
    expect(select?.type).toBe('select')
    if (select?.type === 'select') expect(Object.isFrozen(select.options[0])).toBe(true)
    expect(style?.defaultContent).not.toBe(testStyle.defaultContent)
  })

  it('keeps style names and thumbnails but has no explanatory metadata in any registered style or field', () => {
    const registry = createStyleRegistry([...styleRegistry.styles, testStyle])
    for (const definition of registry.styles) {
      expect(definition.name).not.toBe('')
      expect(definition.subtitle).not.toBe('')
      expect(definition.thumbnail).not.toBe('')
      expect(definition.thumbnailAlt).not.toBe('')
      for (const key of ['description', 'sampleCaption', 'tags']) expect(definition).not.toHaveProperty(key)
      for (const field of definition.fields) expect(field).not.toHaveProperty('description')
    }
    expect(poetryOfNatureStyle.fields.find((field) => field.key === 'title')).toMatchObject({
      type: 'text', placeholder: 'POETRY OF NATURE', maxLength: 120,
    })
  })

  it('allows an empty collection', () => {
    expect(createStyleRegistry([]).styles).toEqual([])
  })

  it('has exactly the title, six EXIF-prefilled text fields and palette count, without location metadata', () => {
    expect(poetryOfNatureStyle.fields.map(({ key }) => key)).toEqual([
      'title', 'photographedAt', 'equipment', 'focalLength', 'aperture', 'shutterSpeed', 'iso', 'paletteCount',
    ])
    const managed = poetryOfNatureStyle.fields.filter((field) => isExifManagedField(field.key))
    expect(managed.map(({ key }) => key)).toEqual(EXIF_MANAGED_FIELDS)
    for (const field of managed) {
      expect(field).toMatchObject({ type: 'text', placeholder: '未记录' })
      expect(field).not.toHaveProperty('description')
      expect(poetryOfNatureStyle.defaultContent[field.key]).toBe('')
    }
    expect(JSON.stringify(poetryOfNatureStyle.defaultContent)).not.toMatch(/gps|latitude|longitude/i)
    expect(Object.keys(poetryOfNatureStyle.defaultContent)).toEqual(poetryOfNatureStyle.fields.map(({ key }) => key))
  })
})
