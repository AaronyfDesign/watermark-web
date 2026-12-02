export interface PoetryOfNatureContent {
  readonly title: string
  readonly photographedAt: string
  readonly equipment: string
  readonly focalLength: string
  readonly aperture: string
  readonly shutterSpeed: string
  readonly iso: string
  readonly paletteCount: 4 | 5
}

export const poetryOfNatureDefaultContent = Object.freeze({
  title: 'POETRY OF NATURE',
  photographedAt: '',
  equipment: '',
  focalLength: '',
  aperture: '',
  shutterSpeed: '',
  iso: '',
  paletteCount: 5,
} satisfies PoetryOfNatureContent)
