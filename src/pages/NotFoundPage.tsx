import { Link } from 'react-router-dom'

export function NotFoundPage() {
  return (
    <section className="not-found">
      <h1 tabIndex={-1}>未找到页面或风格</h1>
      <Link className="button button-primary" to="/">返回风格选择</Link>
    </section>
  )
}
