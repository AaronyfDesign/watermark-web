import { iAmSloganStyle } from './i-am-slogan/definition'
import { poetryOfNatureStyle } from './poetry-of-nature/definition'
import type { WatermarkStyleDefinition } from './types'

export interface StyleRegistry {
  readonly styles: readonly WatermarkStyleDefinition[]
  readonly getById: (id: string) => WatermarkStyleDefinition | undefined
}

/** Creating an independent registry also lets tests register styles without global mutation. */
export function createStyleRegistry(
  definitions: readonly WatermarkStyleDefinition[],
): StyleRegistry {
  const byId = new Map<string, WatermarkStyleDefinition>()

  for (const definition of definitions) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(definition.id)) {
      throw new Error(`Invalid style id: ${definition.id}`)
    }
    if (byId.has(definition.id)) {
      throw new Error(`Duplicate style id: ${definition.id}`)
    }

    const fieldKeys = new Set<string>()
    for (const field of definition.fields) {
      if (fieldKeys.has(field.key)) {
        throw new Error(`Duplicate field: ${definition.id}.${field.key}`)
      }
      if (!Object.hasOwn(definition.defaultContent, field.key)) {
        throw new Error(`Missing default content: ${definition.id}.${field.key}`)
      }
      fieldKeys.add(field.key)
    }

    byId.set(definition.id, Object.freeze({
      ...definition,
      defaultContent: Object.freeze({ ...definition.defaultContent }),
      fields: Object.freeze(definition.fields.map((field) => Object.freeze(
        field.type === 'select'
          ? { ...field, options: Object.freeze(field.options.map((option) => Object.freeze({ ...option }))) }
          : { ...field },
      ))),
    }))
  }

  return Object.freeze({
    styles: Object.freeze([...byId.values()]),
    getById: (id: string) => byId.get(id),
  })
}

export function getStyleEditorPath(style: Pick<WatermarkStyleDefinition, 'id'>): string {
  return `/editor/${encodeURIComponent(style.id)}`
}

// Add a style definition here; the gallery and editor routes need no edits.
export const styleRegistry = createStyleRegistry([poetryOfNatureStyle, iAmSloganStyle])
