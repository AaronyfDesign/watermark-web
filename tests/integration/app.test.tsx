import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { App } from '../../src/App'
import { createStyleRegistry, styleRegistry } from '../../src/styles/registry'
import type { StyleRegistry } from '../../src/styles/registry'
import { testStyle } from '../fixtures/test-style'

function renderApp(path = '/', registry: StyleRegistry = styleRegistry) {
  const router = createMemoryRouter([
    { path: '*', element: <App registry={registry} /> },
  ], { initialEntries: [path] })
  render(<RouterProvider router={router} />)
  return router
}

const styleLinkName = '使用此风格：POETRY OF NATURE'

describe('style selection and routes', () => {
  it('opens the gallery, not an already loaded editor', () => {
    const router = renderApp()
    expect(router.state.location.pathname).toBe('/')
    expect(screen.getByRole('heading', { level: 1, name: /让每一次看见/ })).toBeVisible()
    expect(screen.getByRole('link', { name: styleLinkName })).toHaveAttribute('href', '/editor/poetry-of-nature')
    expect(screen.getByRole('img', { name: /自然成诗风格示意/ })).toHaveAttribute('src')
    expect(screen.queryByRole('region', { name: '照片上传区域' })).not.toBeInTheDocument()
    expect(document.title).toBe('风格选择 · Watermark')
  })

  it('clicks the CTA, navigates, and returns to the usable gallery', async () => {
    const user = userEvent.setup()
    const router = renderApp()
    await user.click(screen.getByText('使用此风格', { exact: false, selector: '.card-action' }))
    expect(router.state.location.pathname).toBe('/editor/poetry-of-nature')
    const heading = screen.getByRole('heading', { level: 1, name: 'POETRY OF NATURE' })
    expect(heading).toBeVisible()
    expect(heading).toHaveFocus()
    expect(document.title).toBe('POETRY OF NATURE · Watermark')
    await user.click(screen.getByRole('link', { name: '返回风格选择' }))
    expect(router.state.location.pathname).toBe('/')
    expect(screen.getByRole('link', { name: styleLinkName })).toBeVisible()
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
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
    expect(region).toHaveAccessibleDescription(/选择或拖放/)
    expect(within(region).getByRole('button', { name: '选择照片' })).toBeEnabled()
    expect(screen.getByRole('heading', { name: '本地照片 · 真实主色 · 小图编辑预览' })).toBeVisible()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /导出|下载/ })).not.toBeInTheDocument()
    expect(screen.getByLabelText('选择本地照片')).toHaveAttribute('type', 'file')
  })

  it('shows an additional registered test style with no gallery edits', async () => {
    const user = userEvent.setup()
    const registry = createStyleRegistry([...styleRegistry.styles, testStyle])
    const router = renderApp('/', registry)
    const list = screen.getByRole('list', { name: '可选水印风格' })
    expect(within(list).getAllByRole('article')).toHaveLength(2)
    expect(screen.getByRole('link', { name: '使用此风格：QUIET MOMENTS' })).toHaveAttribute('href', '/editor/quiet-moments')
    await user.click(screen.getByRole('link', { name: '使用此风格：QUIET MOMENTS' }))
    expect(router.state.location.pathname).toBe('/editor/quiet-moments')
    expect(screen.getByRole('heading', { level: 1, name: 'QUIET MOMENTS' })).toBeVisible()
    expect(screen.getByText('A quiet afternoon')).toBeVisible()
    expect(screen.getByText('测试说明')).toBeVisible()
    expect(screen.queryByText('POETRY OF NATURE')).not.toBeInTheDocument()
  })

  it('supports a direct URL for an added style', () => {
    renderApp('/editor/quiet-moments', createStyleRegistry([testStyle]))
    expect(screen.getByRole('heading', { level: 1, name: 'QUIET MOMENTS' })).toBeVisible()
    expect(screen.getByText('A quiet afternoon')).toBeVisible()
    expect(screen.queryByRole('combobox', { name: '主色块数量' })).not.toBeInTheDocument()
    expect(document.querySelector('.palette-status')).toBeNull()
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
    expect(screen.getByText('风格集正在准备中，请稍后再来。')).toBeVisible()
    expect(screen.queryByRole('link', { name: /使用此风格/ })).not.toBeInTheDocument()
  })
})
