import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { FieldDefinition, WatermarkStyleDefinition } from '../../src/styles/types'
import { collectUiMicrocopyViolations, errorTeachingTails, uiMicrocopyRules } from '../assertions/ui-microcopy'

const src = resolve('src')
function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? sourceFiles(path) : /\.(?:tsx?|css)$/u.test(path) ? [path] : []
  })
}
const files = sourceFiles(src)
const hasHintName = (value: string) => uiMicrocopyRules.hintNames.some((hint) => value.toLowerCase().includes(hint))

describe('P07 source and contract guardrails', () => {
  it('removes explanatory properties from the field and style types instead of making them optional', () => {
    expectTypeOf<Extract<keyof FieldDefinition, 'description'>>().toEqualTypeOf<never>()
    expectTypeOf<Extract<keyof WatermarkStyleDefinition, 'description' | 'sampleCaption' | 'tags'>>().toEqualTypeOf<never>()
    expectTypeOf<WatermarkStyleDefinition['subtitle']>().toEqualTypeOf<string>()
    // Also runs under plain Vitest (which does not perform a TypeScript build).
    const contract = readFileSync(join(src, 'styles/types.ts'), 'utf8')
    expect(contract).not.toMatch(/\b(?:description|sampleCaption|tags)\s*\??\s*:/u)
  })

  it.each(files.map((path) => [relative(src, path), path]))('removes hints from %s rather than hiding or renaming them', (_name, path) => {
    const source = readFileSync(path!, 'utf8')
    const violations: string[] = []
    // Static scanning covers branches not rendered in a particular test; the DOM
    // guard also catches text split across elements. Accessibility names stay.
    for (const phrase of uiMicrocopyRules.phrases) {
      if (source.includes(phrase)) violations.push(`hint text: ${phrase}`)
    }
    if (source.includes('aria-describedby')) violations.push('removed aria-describedby')
    if (path!.endsWith('.css')) {
      const css = source.replace(/\/\*[\s\S]*?\*\//gu, '')
      for (const selector of css.matchAll(/([^{}]+)\{/gu)) {
        const value = selector[1]!
        if (/(?:^|[\s,>+~])(?:small|figcaption|caption)(?=[\s,.#:[>+~]|$)/iu.test(value)
          || [...value.matchAll(/[.#]([\w-]+)/gu)].some((match) => hasHintName(match[1]!))) {
          violations.push(`hint CSS selector: ${value.trim()}`)
        }
      }
    } else {
      const tree = ts.createSourceFile(path!, source, ts.ScriptTarget.Latest, true)
      const visit = (node: ts.Node) => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
          if ((uiMicrocopyRules.tags as readonly string[]).includes(node.tagName.getText(tree))) {
            violations.push(`hint JSX tag: ${node.tagName.getText(tree)}`)
          }
        }
        if (ts.isJsxAttribute(node) && node.name.getText(tree) === 'className') {
          const visitClass = (child: ts.Node) => {
            if ((ts.isStringLiteralLike(child) || ts.isTemplateHead(child) || ts.isTemplateMiddle(child) || ts.isTemplateTail(child))
              && child.text.split(/\s+/u).some(hasHintName)) violations.push(`hint JSX class: ${child.text}`)
            ts.forEachChild(child, visitClass)
          }
          if (node.initializer) visitClass(node.initializer)
        }
        if (path!.startsWith(join(src, 'styles') + '/') && (ts.isPropertyAssignment(node) || ts.isPropertySignature(node))
          && ['description', 'sampleCaption', 'tags'].includes(node.name.getText(tree).replace(/['"]/gu, ''))) {
          violations.push(`removed explanatory property: ${node.name.getText(tree)}`)
        }
        ts.forEachChild(node, visit)
      }
      visit(tree)
    }
    expect(violations).toEqual([])
  })
})

describe('P07 shared DOM guardrails', () => {
  it.each(['small', 'figcaption', 'caption'])('rejects a hidden %s node, not only visible hints', (tag) => {
    const root = document.createElement('div')
    const hint = document.createElement(tag)
    hint.hidden = true
    root.append(hint)
    expect(collectUiMicrocopyViolations(root, uiMicrocopyRules)).toContain(`hint tag: ${tag}`)
  })

  it.each(uiMicrocopyRules.hintNames)('rejects %s class names even without text', (name) => {
    const root = document.createElement('div')
    root.className = `editor-${name}`
    expect(collectUiMicrocopyViolations(root, uiMicrocopyRules)).toContain(`hint class: div.editor-${name}`)
  })

  it('rejects renamed/hidden known copy and teaching placeholders', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p class="new-name" style="display:none">来自 EXIF，暂不可修改</p><input placeholder="未记录，可手动填写">'
    expect(collectUiMicrocopyViolations(root, uiMicrocopyRules)).toEqual([
      'hint text: 来自 EXIF，暂不可修改', 'hint text: 未记录，可手动填写',
    ])
  })

  it.each(errorTeachingTails)('rejects the deleted error teaching tail even if renamed or hidden: %s', (tail) => {
    const root = document.createElement('div')
    root.innerHTML = '<p role="alert"><span>处理失败。</span></p>'
    const renamed = document.createElement('span')
    renamed.hidden = true
    renamed.textContent = tail
    root.firstElementChild!.append(renamed)
    expect(collectUiMicrocopyViolations(root, uiMicrocopyRules)).toContain(`hint text: ${tail}`)
  })

  it.each(uiMicrocopyRules.phrases)('does not treat actual business values as instructional copy: %s', (phrase) => {
    const root = document.implementation.createHTMLDocument()
    root.body.innerHTML = '<input aria-label="标题"><input aria-label="器材名称" readonly><textarea aria-label="文字"></textarea>'
      + '<dl class="photo-info"><dt>当前照片</dt><dd></dd></dl>'
      + '<p class="export-receipt" role="status">已生成并发起下载 · 1.00 MiB（1,048,579 字节） · 1.23 秒<br></p>'
    for (const input of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) input.value = phrase
    // Initial textarea content is also user data, unlike its placeholder.
    root.querySelector('textarea')!.textContent = phrase
    root.querySelector('dd')!.textContent = `${phrase}.jpg`
    const receipt = root.querySelector<HTMLElement>('.export-receipt')!
    receipt.dataset.exportFilename = `${phrase}-poetry-of-nature-100pct.jpg`
    receipt.append(root.createTextNode(receipt.dataset.exportFilename))
    root.body.dataset.businessValue = phrase
    expect(collectUiMicrocopyViolations(root, uiMicrocopyRules)).toEqual([])
    expect(collectUiMicrocopyViolations(root.body, uiMicrocopyRules)).toEqual([])
    expect(root.querySelector('dd')!.textContent).toBe(`${phrase}.jpg`)
    expect(receipt.lastChild!.textContent).toBe(receipt.dataset.exportFilename)
    // Exempting the data must not exempt a real hint on the same page/receipt.
    const hint = root.createElement('span')
    hint.textContent = phrase
    receipt.append(hint)
    expect(collectUiMicrocopyViolations(root, uiMicrocopyRules)).toContain(`hint text: ${phrase}`)
  })

  it('rejects both existing and dangling aria-describedby references', () => {
    const root = document.implementation.createHTMLDocument()
    root.body.innerHTML = '<input aria-describedby="existing missing"><span id="existing">Text</span>'
    expect(collectUiMicrocopyViolations(root, uiMicrocopyRules)).toEqual([
      'removed aria-describedby: input', 'dangling aria-describedby: input -> missing',
    ])
  })

  it('allows accessible labels, subtitles, errors, progress and actual business data', () => {
    const root = document.createElement('div')
    root.innerHTML = '<h1>选择风格</h1><p class="style-subtitle">自然成诗</p><button aria-label="选择照片">选择照片</button>'
      + '<input aria-label="标题" placeholder="POETRY OF NATURE"><input aria-label="拍摄时间" readonly placeholder="未记录"><p role="alert">图片解码失败：文件损坏</p>'
      + '<p role="status">主色提取失败：无法提取照片主色</p><p role="status">正在编码导出文件…</p>'
      + '<p role="status">已提取 5 个主色</p><div id="palette-status" data-palette-colors="[]"></div>'
      + '<dl class="photo-info"><dt>当前照片</dt><dd>trip.jpg</dd><dt>照片区域</dt><dd>6001 × 4001 px</dd></dl>'
      + '<p class="export-receipt" role="status" data-export-bytes="1048579">已生成并发起下载 · 1.00 MiB（1,048,579 字节） · 1.23 秒</p>'
    for (const message of [
      '图片加载失败。', '预览绘制失败。', '导出失败。', '拍摄信息无法读取。', '文件为空。',
      '不支持的文件格式（仅支持 JPEG、PNG、WebP）。',
      '无法创建或编码 4275 × 4566 的导出画布：可能超出 Canvas 尺寸或内存限制。未降低尺寸。',
      '原图方向或尺寸与导入时不一致，已停止导出。',
      'Inter Light / Regular 字体加载失败，已停止绘制预览或导出。', '主色提取失败：没有获得有效主色。',
    ]) {
      const error = document.createElement('p')
      error.setAttribute('role', 'alert')
      error.textContent = message
      root.append(error)
    }
    expect(collectUiMicrocopyViolations(root, uiMicrocopyRules)).toEqual([])
  })
})
