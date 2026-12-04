import type { WatermarkStyleDefinition } from '../types'
import { createIAmInitialContent, iAmSloganDefaultContent, normalizeStatement, STATEMENT_MAX_LENGTH } from './content'
import { sloganFonts } from './fonts'
import { computeIAmSloganLayout } from './layout'
import { renderIAmSlogan } from './render'
import thumbnail from './cover.webp'

export const iAmSloganStyle = {
  id: 'i-am-slogan', name: 'I AM SLOGAN', subtitle: '我的宣言', thumbnail,
  thumbnailDimensions: { width: 2300, height: 1534 },
  thumbnailAlt: '雪山风光，叠有 I AM THE ONLY WITNESS 宣言与双块标志，右下角署名 ©Aaronyf。',
  defaultContent: iAmSloganDefaultContent,
  createInitialContent: createIAmInitialContent,
  fields: [
    { key: 'statement', label: '宣言', type: 'text', maxLength: STATEMENT_MAX_LENGTH, placeholder: '', normalize: normalizeStatement, preserveOnPhotoChange: true },
    { key: 'position', label: '位置', type: 'select', options: [
      { label: '上部', value: 'upper' }, { label: '居中', value: 'center' }, { label: '下部', value: 'lower' },
    ] },
    { key: 'watermarkScale', label: '水印大小', type: 'range', min: 50, max: 150, step: 1, unit: '%' },
    { key: 'backing', label: '深色底衬', type: 'toggle' },
    { key: 'backingOpacity', label: '底衬不透明度', type: 'range', min: 0, max: 100, step: 1, unit: '%', enabledBy: 'backing' },
  ],
  renderingStatus: 'available', metadataMode: 'orientation-only', fonts: sloganFonts,
  exportRaster: 'readback',
  computeLayout: computeIAmSloganLayout, render: renderIAmSlogan,
} as const satisfies WatermarkStyleDefinition
