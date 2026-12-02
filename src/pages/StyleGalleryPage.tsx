import { StyleCard } from '../components/StyleCard'
import type { StyleRegistry } from '../styles/registry'

export function StyleGalleryPage({ registry }: { readonly registry: StyleRegistry }) {
  return (
    <div className="gallery-page">
      <header className="gallery-intro">
        <h1 id="gallery-heading" data-page-title="风格选择" tabIndex={-1}>选择风格</h1>
      </header>
      <section className="collection" aria-labelledby="gallery-heading">
        {registry.styles.length > 0 ? (
          <ul className="style-grid" aria-label="可选水印风格">
            {registry.styles.map((style) => <StyleCard key={style.id} style={style} />)}
          </ul>
        ) : (
          <p className="empty-collection" role="status">风格集正在准备中</p>
        )}
      </section>
    </div>
  )
}
