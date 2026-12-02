import type { WatermarkStyleDefinition } from '../types'
import thumbnail from './sample.svg'
import { poetryOfNatureDefaultContent } from './content'
import { poetryOfNatureFields } from './fields'
import { computePoetryOfNatureLayout } from './layout'
import { renderPoetryOfNature } from './render'

export const poetryOfNatureStyle = {
  id: 'poetry-of-nature',
  name: 'POETRY OF NATURE',
  subtitle: '自然成诗',
  thumbnail,
  thumbnailAlt: '自然成诗风格示意：暖白画框中的绿色山野插画，上方为标题，下方为五个等宽色块。',
  defaultContent: poetryOfNatureDefaultContent,
  fields: poetryOfNatureFields,
  renderingStatus: 'available',
  computeLayout: computePoetryOfNatureLayout,
  render: renderPoetryOfNature,
} as const satisfies WatermarkStyleDefinition
