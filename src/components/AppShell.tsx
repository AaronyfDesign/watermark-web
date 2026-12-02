import { useEffect, useRef } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'

export function AppShell() {
  const { pathname } = useLocation()
  const previousPath = useRef(pathname)

  useEffect(() => {
    const heading = document.querySelector<HTMLHeadingElement>('main h1')
    document.title = `${heading?.dataset.pageTitle ?? heading?.textContent ?? '照片工作室'} · Watermark`
    if (previousPath.current !== pathname) {
      heading?.focus()
      previousPath.current = pathname
    }
  }, [pathname])

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">跳转到主要内容</a>
      <header className="site-header">
        <Link className="brand" to="/" aria-label="Watermark · 返回风格选择页">
          <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
            <path d="M3 12V3h9M20 3h9v9M29 20v9h-9M12 29H3v-9" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="m9 22 7-13 7 13H9Z" fill="currentColor" />
          </svg>
          <span>watermark<span className="brand-dot">.</span></span>
        </Link>
        <span className="header-caption">给照片，一点留白</span>
      </header>
      <main id="main-content"><Outlet /></main>
      <footer className="site-footer">
        <span>为值得珍藏的瞬间而作。</span>
        <span className="footer-note">WATERMARK STUDIO <span aria-hidden="true">/</span> P01 · 风格选择</span>
      </footer>
    </div>
  )
}
