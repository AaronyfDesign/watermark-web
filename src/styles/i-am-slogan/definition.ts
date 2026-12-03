import type { WatermarkStyleDefinition } from '../types'
import { iAmSloganDefaultContent, normalizeStatement, STATEMENT_MAX_LENGTH } from './content'
import { sloganFonts } from './fonts'
import { computeIAmSloganLayout } from './layout'
import { renderIAmSlogan } from './render'
import thumbnail from './sample.svg'

export const iAmSloganStyle = {
  id: 'i-am-slogan', name: 'I AM SLOGAN', subtitle: '我的宣言', thumbnail,
  thumbnailAlt: 'I AM SLOGAN 风格示意：合成山野图上的黄色 I AM 与透明黄框白字 STILL BLOOMING。',
  defaultContent: iAmSloganDefaultContent,
  fields: [
    { key: 'statement', label: '宣言', type: 'text', maxLength: STATEMENT_MAX_LENGTH, placeholder: '', normalize: normalizeStatement },
    { key: 'position', label: '位置', type: 'select', options: [
      { label: '上部', value: 'upper' }, { label: '居中', value: 'center' }, { label: '下部', value: 'lower' },
    ] },
    { key: 'watermarkScale', label: '水印大小', type: 'range', min: 50, max: 150, step: 1, unit: '%' },
    { key: 'backing', label: '深色底衬', type: 'toggle' },
  ],
  renderingStatus: 'available', metadataMode: 'orientation-only', fonts: sloganFonts,
  computeLayout: computeIAmSloganLayout, render: renderIAmSlogan,
} as const satisfies WatermarkStyleDefinition
