// Shared by jsdom and the existing CatDesk tab. Keep the collector self-contained
// so acceptance can serialize it without loading application modules in the page.
export const errorTeachingTails = [
  '请重试', 'EXIF 字段已保留为空且暂不可修改', '照片方向由浏览器解码校正',
  '请选择完整的 JPEG、PNG 或 WebP 照片', '请选择 JPEG、PNG 或 WebP 照片', '不能仅修改扩展名',
  '请手动选择较小比例或换用浏览器后重试', '请重新选择照片或更换浏览器',
  '请刷新后重试', '请更换照片',
] as const

export const uiMicrocopyRules = {
  hintNames: ['helper', 'help', 'description', 'note', 'eyebrow', 'caption', 'microcopy', 'hint', 'tooltip'],
  tags: ['small', 'figcaption', 'caption'],
  phrases: [
    '给照片，一点留白', '为值得珍藏的瞬间而作', 'WATERMARK STUDIO',
    'A FRAME FOR EVERY FEELING', '让每一次看见', '都有自己的留白',
    '照片之外，也有故事', '选一种风格，为你的影像', '开始创作',
    '风格会慢慢生长', '风格集正在准备中，请稍后再来',
    '将风景留给照片，将时间留在边缘', '静态版式示意',
    '留白画框', '轻盈字体', '从一种喜欢的表达开始',
    'THE COLLECTION /', 'YOUR NEXT FRAME', '从一张照片开始',
    'YOUR PHOTOGRAPH', '选择或拖放一张', '图片仅在本地处理',
    '可以随时选择另一张', '让照片落在这里', '拖入照片，或点击上方',
    '完整保留画面，不裁切你的构图', '此风格的照片渲染尚未开放',
    'WORDS AROUND THE FRAME', '为这一刻，写下注脚', '拍摄信息来自 EXIF',
    '来自 EXIF，暂不可修改', '固定前缀 PHOTOGRAPHED IN', '未记录，可手动填写',
    'STYLE NOTES', '从留白开始', '待照片导入后读取 EXIF', '待照片导入后填写',
    '选择照片后，将在本地提取', '暂时保留上一版色板', '非本次提取结果',
    '首次提取，色板暂为空', '文字仍可编辑', '不代表照片主色',
    '可切换色数或重新选择照片重试', '仅换图或切换色数会重新提取',
    '修改文字或导出设置不会重新计算主色', '本地照片 · 真实主色',
    '本地照片 · 小图编辑预览', '已开放图片导入', '编辑选项由当前风格提供',
    '支持原图重新绘制导出', '完整照片 · 本地小图预览',
    'TAKE YOUR FRAME WITH YOU', '把这一刻，带走', '从原始照片重新绘制，不放大预览',
    'PNG 为无损格式，不使用 JPEG 质量参数', '仅改变编码质量与文件大小',
    '等待当前照片的主色处理完成后即可导出', '请勿重复提交',
    '编辑内容或换图将取消本次导出', '编辑内容已保留，可以重试',
    '导出不复制原始 EXIF 或 GPS 元数据', '浏览器可能询问保存位置',
    '404 / A LITTLE OFF FRAME', '这个地址暂时不在风格集中',
    ...errorTeachingTails,
  ],
} as const

export function collectUiMicrocopyViolations(root: Document | Element, rules: {
  readonly hintNames: readonly string[]
  readonly tags: readonly string[]
  readonly phrases: readonly string[]
}): string[] {
  const violations: string[] = []
  const elements = [...root.querySelectorAll('*')]
  if (root.nodeType === 1) elements.unshift(root as Element)
  const owner = root.nodeType === 9 ? root as Document : root.ownerDocument!
  const normalize = (text: string) => text.replace(/\s+/gu, ' ').trim()
  for (const element of elements) {
    const name = element.localName.toLowerCase()
    const marker = `${name}${element.id ? `#${element.id}` : ''}`
    if (rules.tags.includes(name)) violations.push(`hint tag: ${marker}`)
    for (const token of element.classList) {
      if (rules.hintNames.some((hint) => token.toLowerCase().includes(hint))) {
        violations.push(`hint class: ${marker}.${token}`)
      }
    }
    if (['note', 'tooltip', 'doc-tip'].includes(element.getAttribute('role') ?? '')) {
      violations.push(`hint role: ${marker}`)
    }
    const describedBy = element.getAttribute('aria-describedby')
    if (describedBy !== null) {
      violations.push(`removed aria-describedby: ${marker}`)
      for (const id of describedBy.split(/\s+/u).filter(Boolean)) {
        if (!owner.getElementById(id)) violations.push(`dangling aria-describedby: ${marker} -> ${id}`)
      }
    }
  }
  // Include hidden UI copy, but not user-entered values, actual photo metadata,
  // or the filename text after the receipt's <br>. Keep the rest of the receipt
  // and all error/status copy in scope; matching data must not mask nearby hints.
  const uiText = (node: Node): string => {
    if (node.nodeType === 1 && (node as Element).matches('input, textarea, .photo-info dd')) return ''
    if (node.nodeType === 3) {
      const parent = node.parentElement
      if (parent?.matches('.export-receipt[data-export-filename]') && node.previousSibling?.nodeName === 'BR'
        && node.textContent === parent.getAttribute('data-export-filename')) return ''
      return node.textContent ?? ''
    }
    return [...node.childNodes].map(uiText).join('')
  }
  const text = normalize(uiText(root.nodeType === 9 ? owner.body : root))
  const placeholders = elements.map((element) => element.getAttribute('placeholder') ?? '').join(' ')
  for (const phrase of rules.phrases) {
    if (text.includes(phrase) || placeholders.includes(phrase)) violations.push(`hint text: ${phrase}`)
  }
  return violations
}
