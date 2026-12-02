import type { WatermarkStyleDefinition } from '../../src/styles/types'
import sample from '../../src/styles/poetry-of-nature/sample.svg'

/** An independently defined style, not a mutation of the production registry. */
export const testStyle = {
  id: 'quiet-moments',
  name: 'QUIET MOMENTS',
  subtitle: '安静时刻',
  description: '用于验证新增风格无需修改首页或路由组件。',
  thumbnail: sample,
  thumbnailAlt: '测试风格示意',
  sampleCaption: '仅用于注册表扩展测试',
  tags: ['测试风格'],
  defaultContent: { caption: 'A quiet afternoon', frameCount: 4 },
  fields: [
    { key: 'caption', label: '测试说明', type: 'text', maxLength: 60 },
    { key: 'frameCount', label: '测试数量', type: 'select', options: [{ label: '4', value: 4 }] },
  ],
  renderingStatus: 'planned',
  computeLayout: (width, height) => ({
    canvas: { width, height },
    background: '#ffffff',
    photo: { x: 0, y: 0, width, height },
    text: {},
    palette: { x: 0, y: 0, width: 0, height: 0 },
  }),
  render: () => Promise.reject(new Error('Test-only renderer')),
} as const satisfies WatermarkStyleDefinition
