import type { WatermarkStyleDefinition } from '../types'
import thumbnail from './cover.webp'
import { poetryOfNatureDefaultContent } from './content'
import { poetryOfNatureFields } from './fields'
import { computePoetryOfNatureLayout } from './layout'
import { renderPoetryOfNature } from './render'

export const poetryOfNatureStyle = {
  id: 'poetry-of-nature',
  name: 'POETRY OF NATURE',
  subtitle: '自然成诗',
  thumbnail,
  thumbnailDimensions: { width: 1447, height: 2570 },
  thumbnailAlt: '自然成诗风格示意：暖白画框中的完整竖幅照片，上方为标题与拍摄时间，下方为五个主色块、机型与参数。',
  defaultContent: poetryOfNatureDefaultContent,
  fields: poetryOfNatureFields,
  renderingStatus: 'available',
  computeLayout: computePoetryOfNatureLayout,
  render: renderPoetryOfNature,
} as const satisfies WatermarkStyleDefinition
