import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { App } from '../../src/App'
import { createStyleRegistry, styleRegistry } from '../../src/styles/registry'
import type { StyleRegistry } from '../../src/styles/registry'
import { testStyle } from '../fixtures/test-style'
import { collectUiMicrocopyViolations, uiMicrocopyRules } from '../assertions/ui-microcopy'

function renderApp(path = '/', registry: StyleRegistry = styleRegistry) {
  const router = createMemoryRouter([
    { path: '*', element: <App registry={registry} /> },
  ], { initialEntries: [path] })
  render(<RouterProvider router={router} />)
  expect(collectUiMicrocopyViolations(document, uiMicrocopyRules)).toEqual([])
  return router
}

const styleLinkName = '使用此风格：POETRY OF NATURE'

describe('style selection and routes', () => {
  it('opens the gallery, not an already loaded editor', () => {
    const router = renderApp()
    expect(router.state.location.pathname).toBe('/')
    expect(screen.getByRole('heading', { level: 1, name: '选择风格' })).toBeVisible()
    expect(screen.getByRole('link', { name: styleLinkName })).toHaveAttribute('href', '/editor/poetry-of-nature')
    const cover = screen.getByRole('img', { name: /自然成诗风格示意/ })
    expect(cover).toHaveAttribute('src', expect.stringContaining('/poetry-of-nature/cover.webp'))
    expect(cover).toHaveAttribute('width', '1447')
    expect(cover).toHaveAttribute('height', '2570')
    expect(screen.queryByText(/丁满/)).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'POETRY OF NATURE' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: /风格集/ })).not.toBeInTheDocument()
    expect(screen.getByText('自然成诗')).toBeVisible()
    expect(screen.queryByRole('region', { name: '照片上传区域' })).not.toBeInTheDocument()
    expect(document.title).toBe('风格选择 · Watermark')
  })

  it('uses the shared square cover for every gallery card without adding copy or focus targets', () => {
    renderApp()
    const list = screen.getByRole('list', { name: '可选水印风格' })
    const cards = within(list).getAllByRole('article')
    expect(cards).toHaveLength(styleRegistry.styles.length)

    for (const style of styleRegistry.styles) {
      const link = within(list).getByRole('link', { name: `使用此风格：${style.name}` })
      const cover = within(link).getByRole('figure')
      const image = within(cover).getByRole('img', { name: style.thumbnailAlt })
      expect(cover).toHaveClass('style-cover', 'style-visual')
      expect(image.parentElement).toHaveClass('style-cover-frame')
      expect(image).toHaveClass('style-sample')
      expect(image).toHaveAttribute('src', style.thumbnail)
      if (style.thumbnailDimensions) {
        expect(image).toHaveAttribute('width', String(style.thumbnailDimensions.width))
        expect(image).toHaveAttribute('height', String(style.thumbnailDimensions.height))
      }
      expect(cover).toHaveTextContent(/^$/)
      expect(cover.querySelector('figcaption, a, button, [tabindex]')).toBeNull()
    }
    expect(collectUiMicrocopyViolations(document, uiMicrocopyRules)).toEqual([])
  })

  it('lists both production styles and opens I AM through its own CTA without changing Poetry', async () => {
    const user = userEvent.setup()
    const router = renderApp()
    const list = screen.getByRole('list', { name: '可选水印风格' })
    expect(within(list).getAllByRole('article')).toHaveLength(2)
    expect(within(list).getAllByRole('link')).toHaveLength(2)
    const slogan = within(list).getByRole('link', { name: '使用此风格：I AM SLOGAN' })
    expect(slogan).toHaveAttribute('href', '/editor/i-am-slogan')
    expect(within(slogan).getByRole('heading', { level: 2, name: 'I AM SLOGAN' })).toBeVisible()
    expect(within(slogan).getByRole('img')).toHaveAttribute('src')
    expect(within(slogan).queryByRole('button')).not.toBeInTheDocument()
    expect(within(list).getByRole('link', { name: styleLinkName })).toHaveAttribute('href', '/editor/poetry-of-nature')
    await user.click(within(slogan).getByText('使用此风格', { exact: false, selector: '.card-action' }))
    expect(router.state.location.pathname).toBe('/editor/i-am-slogan')
    expect(screen.getByRole('heading', { level: 1, name: 'I AM SLOGAN' })).toHaveFocus()
    expect(document.title).toBe('I AM SLOGAN · Watermark')
    expect(screen.getByRole('button', { name: '选择照片' })).toBeEnabled()
    expect(document.getElementById('palette-status')).toBeNull()
    expect(screen.queryByRole('combobox', { name: '主色块数量' })).not.toBeInTheDocument()
    expect(collectUiMicrocopyViolations(document, uiMicrocopyRules)).toEqual([])
    await user.click(screen.getByRole('link', { name: '返回风格选择' }))
    expect(router.state.location.pathname).toBe('/')
    expect(screen.getByRole('heading', { level: 1, name: '选择风格' })).toHaveFocus()
    expect(screen.getByRole('link', { name: styleLinkName })).toBeVisible()
    expect(screen.getByRole('link', { name: '使用此风格：I AM SLOGAN' })).toBeVisible()
  })

  it('supports a direct I AM URL without Poetry controls or explanatory nodes', () => {
    renderApp('/editor/i-am-slogan')
    expect(screen.getByRole('heading', { level: 1, name: 'I AM SLOGAN' })).toBeVisible()
    expect(document.title).toBe('I AM SLOGAN · Watermark')
    const region = screen.getByRole('region', { name: '照片上传区域' })
    expect(within(region).getByRole('button', { name: '选择照片' })).toBeEnabled()
    expect(region).not.toHaveAccessibleDescription()
    expect(region).not.toHaveAttribute('aria-describedby')
    expect(screen.getByLabelText('选择本地照片')).toHaveAttribute('type', 'file')
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /导出|下载/ })).not.toBeInTheDocument()
    expect(document.querySelector('[data-palette-status], [data-palette-colors], #palette-status')).toBeNull()
    expect(screen.queryByText('POETRY OF NATURE')).not.toBeInTheDocument()
    expect(collectUiMicrocopyViolations(document, uiMicrocopyRules)).toEqual([])
  })

  it('clicks the CTA, navigates, and returns to the usable gallery', async () => {
    const user = userEvent.setup()
    const router = renderApp()
    await user.click(within(screen.getByRole('link', { name: styleLinkName })).getByText('使用此风格', { exact: false, selector: '.card-action' }))
    expect(router.state.location.pathname).toBe('/editor/poetry-of-nature')
    const heading = screen.getByRole('heading', { level: 1, name: 'POETRY OF NATURE' })
    expect(heading).toBeVisible()
    expect(heading).toHaveFocus()
    expect(collectUiMicrocopyViolations(document, uiMicrocopyRules)).toEqual([])
    expect(document.title).toBe('POETRY OF NATURE · Watermark')
    await user.click(screen.getByRole('link', { name: '返回风格选择' }))
    expect(router.state.location.pathname).toBe('/')
    expect(screen.getByRole('link', { name: styleLinkName })).toBeVisible()
    expect(screen.getByRole('heading', { level: 1, name: '选择风格' })).toHaveFocus()
    expect(collectUiMicrocopyViolations(document, uiMicrocopyRules)).toEqual([])
  })

  it('makes the whole visual card clickable, not just its CTA', async () => {
    const user = userEvent.setup()
    const router = renderApp()
    await user.click(screen.getByRole('img', { name: /自然成诗风格示意/ }))
    expect(router.state.location.pathname).toBe('/editor/poetry-of-nature')
  })

  it('uses one native link tab stop and Enter to select the card', async () => {
    const user = userEvent.setup()
    const router = renderApp()
    await user.tab()
    expect(screen.getByRole('link', { name: '跳转到主要内容' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('link', { name: 'Watermark · 返回风格选择页' })).toHaveFocus()
    await user.tab()
    const link = screen.getByRole('link', { name: styleLinkName })
    expect(link).toHaveFocus()
    expect(within(link).queryByRole('button')).not.toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(router.state.location.pathname).toBe('/editor/poetry-of-nature')
  })

  it('supports direct editor URLs with real upload but no blank editor or fake export', () => {
    renderApp('/editor/poetry-of-nature')
    expect(screen.getByRole('heading', { level: 1, name: 'POETRY OF NATURE' })).toBeVisible()
    const region = screen.getByRole('region', { name: '照片上传区域' })
    expect(region).not.toHaveAttribute('aria-describedby')
    expect(region).not.toHaveAccessibleDescription()
    expect(within(region).getByRole('button', { name: '选择照片' })).toBeEnabled()
    expect(region.querySelector('svg')).toBeInTheDocument()
    expect(region.textContent?.trim()).toBe('选择照片')
    const placeholder = region.querySelector<HTMLElement>('.upload-placeholder')!
    expect(placeholder).toHaveTextContent(/^选择照片$/)
    expect(within(placeholder).getByRole('button', { name: '选择照片' })).toBeEnabled()
    expect(region.querySelector('.photo-toolbar')).not.toBeInTheDocument()
    const summary = screen.getByRole('complementary', { name: '所选风格说明' })
    const cover = within(summary).getByRole('img', { name: /自然成诗风格示意/ })
    expect(cover).toBeVisible()
    expect(cover).toHaveAttribute('src', expect.stringContaining('/poetry-of-nature/cover.webp'))
    expect(cover).toHaveAttribute('width', '1447')
    expect(cover).toHaveAttribute('height', '2570')
    expect(within(summary).queryByRole('heading')).not.toBeInTheDocument()
    expect(summary.querySelector('dl')).not.toBeInTheDocument()
    const palette = document.getElementById('palette-status')!
    expect(palette.tagName).toBe('DIV')
    expect(palette).toHaveClass('palette-settings')
    expect(palette).toHaveAttribute('data-palette-status', 'idle')
    expect(within(palette).getByRole('combobox', { name: '主色块数量' })).toBeDisabled()
    expect(palette.querySelector('p')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /导出|下载/ })).not.toBeInTheDocument()
    expect(screen.getByLabelText('选择本地照片')).toHaveAttribute('type', 'file')
  })

  it('shows an additional registered test style with no gallery edits', async () => {
    const user = userEvent.setup()
    const registry = createStyleRegistry([...styleRegistry.styles, testStyle])
    const router = renderApp('/', registry)
    const list = screen.getByRole('list', { name: '可选水印风格' })
    expect(within(list).getAllByRole('article')).toHaveLength(3)
    expect(screen.getByRole('link', { name: '使用此风格：QUIET MOMENTS' })).toHaveAttribute('href', '/editor/quiet-moments')
    expect(screen.getByRole('heading', { level: 2, name: 'QUIET MOMENTS' })).toBeVisible()
    expect(screen.getByText('安静时刻')).toBeVisible()
    expect(screen.getByRole('img', { name: '测试风格示意' })).not.toHaveAttribute('width')
    expect(screen.getByRole('img', { name: '测试风格示意' })).not.toHaveAttribute('height')
    await user.click(screen.getByRole('link', { name: '使用此风格：QUIET MOMENTS' }))
    expect(router.state.location.pathname).toBe('/editor/quiet-moments')
    expect(screen.getByRole('heading', { level: 1, name: 'QUIET MOMENTS' })).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent(/^暂不可用$/)
    expect(screen.getByRole('img', { name: '测试风格示意' })).toBeVisible()
    expect(screen.getByRole('button', { name: '选择照片' })).toBeDisabled()
    expect(collectUiMicrocopyViolations(document, uiMicrocopyRules)).toEqual([])
    expect(screen.queryByText('POETRY OF NATURE')).not.toBeInTheDocument()
  })

  it('supports a direct URL for an added style', () => {
    renderApp('/editor/quiet-moments', createStyleRegistry([testStyle]))
    expect(screen.getByRole('heading', { level: 1, name: 'QUIET MOMENTS' })).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent(/^暂不可用$/)
    expect(screen.getByRole('img', { name: '测试风格示意' })).toBeVisible()
    expect(screen.queryByRole('combobox', { name: '主色块数量' })).not.toBeInTheDocument()
    expect(document.getElementById('palette-status')).toBeNull()
    expect(screen.queryByText('POETRY OF NATURE')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '选择照片' })).toBeDisabled()
  })

  it.each(['/editor/not-a-style', '/not-found', '/editor'])('handles unknown route %s without selecting the first style', async (path) => {
    const user = userEvent.setup()
    const router = renderApp(path)
    expect(screen.getByRole('heading', { level: 1, name: '未找到页面或风格' })).toBeVisible()
    expect(screen.queryByRole('region', { name: '照片上传区域' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: '返回风格选择' }))
    expect(router.state.location.pathname).toBe('/')
  })

  it('handles an empty registry without hard-coding a default card', () => {
    renderApp('/', createStyleRegistry([]))
    expect(screen.getByRole('heading', { level: 1, name: '选择风格' })).toBeVisible()
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent(/^风格集正在准备中$/)
    expect(screen.queryByText('风格集正在准备中，请稍后再来。')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /使用此风格/ })).not.toBeInTheDocument()
  })
})
