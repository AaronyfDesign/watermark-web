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
  description: '将风景留给照片，将时间留在边缘。以轻盈的文字、温润的白边和照片主色，收藏每一次看见。',
  thumbnail,
  thumbnailAlt: '自然成诗风格示意：暖白画框中的绿色山野插画，上方为标题，下方为五个等宽色块。',
  sampleCaption: '静态版式示意 · 山野插画，非照片处理结果',
  tags: ['留白画框', '轻盈字体', '照片主色'],
  defaultContent: poetryOfNatureDefaultContent,
  fields: poetryOfNatureFields,
  renderingStatus: 'available',
  computeLayout: computePoetryOfNatureLayout,
  render: renderPoetryOfNature,
} as const satisfies WatermarkStyleDefinition
