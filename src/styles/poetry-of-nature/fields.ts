import type { FieldDefinition } from '../types'
import type { PoetryOfNatureContent } from './content'

type PoetryField = FieldDefinition & { readonly key: keyof PoetryOfNatureContent }

export const poetryOfNatureFields = [
  {
    key: 'title',
    label: '标题',
    type: 'text',
    placeholder: 'POETRY OF NATURE',
    maxLength: 120,
  },
  {
    key: 'photographedAt',
    label: '拍摄时间',
    type: 'text',
    placeholder: '未记录',
    description: '来自 EXIF，暂不可修改',
    maxLength: 64,
  },
  { key: 'equipment', label: '器材名称', type: 'text', placeholder: '未记录', description: '来自 EXIF，暂不可修改', maxLength: 120 },
  { key: 'focalLength', label: '焦距', type: 'text', placeholder: '未记录', description: '来自 EXIF，暂不可修改', maxLength: 32 },
  { key: 'aperture', label: '光圈', type: 'text', placeholder: '未记录', description: '来自 EXIF，暂不可修改', maxLength: 32 },
  { key: 'shutterSpeed', label: '快门', type: 'text', placeholder: '未记录', description: '来自 EXIF，暂不可修改', maxLength: 32 },
  { key: 'iso', label: 'ISO', type: 'text', placeholder: '未记录', description: '来自 EXIF，暂不可修改', maxLength: 32 },
  {
    key: 'paletteCount',
    label: '主色块数量',
    type: 'select',
    options: [
      { label: '4 色', value: 4 },
      { label: '5 色', value: 5 },
    ],
  },
] as const satisfies readonly PoetryField[]
