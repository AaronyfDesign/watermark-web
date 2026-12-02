import { Link } from 'react-router-dom'

export function NotFoundPage() {
  return (
    <section className="not-found">
      <p className="eyebrow">404 / A LITTLE OFF FRAME</p>
      <h1 tabIndex={-1}>未找到页面或风格</h1>
      <p>这个地址暂时不在风格集中。回到首页，重新选择一种喜欢的表达。</p>
      <Link className="button button-primary" to="/">返回风格选择</Link>
    </section>
  )
}
