import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BrowserRouter } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'
import { App } from '../../src/App'

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe.each(['/', '/watermark-web/'])('BrowserRouter basename %s', (basename) => {
  it('navigates from the gallery to the editor and back within its base', async () => {
    window.history.replaceState(null, '', basename)
    const user = userEvent.setup()
    render(<BrowserRouter basename={basename}><App /></BrowserRouter>)
    const link = screen.getByRole('link', { name: '使用此风格：POETRY OF NATURE' })
    expect(link).toHaveAttribute('href', `${basename}editor/poetry-of-nature`)
    await user.click(link)
    expect(window.location.pathname).toBe(`${basename}editor/poetry-of-nature`)
    expect(screen.getByRole('region', { name: '照片上传区域' })).toBeVisible()
    await user.click(screen.getByRole('link', { name: '返回风格选择' }))
    expect(window.location.pathname).toBe(basename)
    expect(screen.getByRole('link', { name: '使用此风格：POETRY OF NATURE' })).toBeVisible()
  })

  it('renders a direct editor URL without rewriting the path, query or hash', () => {
    const path = `${basename}editor/poetry-of-nature?source=shared#preview`
    window.history.replaceState(null, '', path)
    render(<BrowserRouter basename={basename}><App /></BrowserRouter>)
    expect(screen.getByRole('region', { name: '照片上传区域' })).toBeVisible()
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(path)
  })

  it('keeps the unknown-route return link inside the configured base', () => {
    window.history.replaceState(null, '', `${basename}missing`)
    render(<BrowserRouter basename={basename}><App /></BrowserRouter>)
    expect(screen.getByRole('heading', { name: '未找到页面或风格' })).toBeVisible()
    expect(screen.getByRole('link', { name: '返回风格选择' })).toHaveAttribute('href', basename)
  })
})
