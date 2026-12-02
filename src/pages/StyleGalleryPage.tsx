import { StyleCard } from '../components/StyleCard'
import type { StyleRegistry } from '../styles/registry'

export function StyleGalleryPage({ registry }: { readonly registry: StyleRegistry }) {
  return (
    <div className="gallery-page">
      <section className="gallery-intro" aria-labelledby="gallery-heading">
        <div>
          <p className="eyebrow">A FRAME FOR EVERY FEELING</p>
          <h1 id="gallery-heading" data-page-title="风格选择" tabIndex={-1}>
            让每一次看见，<br /><span>都有自己的留白。</span>
          </h1>
        </div>
        <div className="intro-aside">
          <p>照片之外，也有故事。<br />选一种风格，为你的影像留下一份独特的注脚。</p>
          <span className="intro-step"><span className="step-number">01</span> 选择风格 <span className="step-line" aria-hidden="true" /> 开始创作</span>
        </div>
      </section>
      <section className="collection" aria-labelledby="collection-heading">
        <div className="section-heading">
          <h2 id="collection-heading">风格集 <span>THE COLLECTION</span></h2>
          <span>{String(registry.styles.length).padStart(2, '0')} 款风格</span>
        </div>
        {registry.styles.length > 0 ? (
          <ul className="style-grid" aria-label="可选水印风格">
            {registry.styles.map((style, index) => <StyleCard key={style.id} style={style} index={index} />)}
          </ul>
        ) : (
          <p className="empty-collection">风格集正在准备中，请稍后再来。</p>
        )}
      </section>
      <p className="gallery-note"><span className="note-mark" aria-hidden="true">+</span> 风格会慢慢生长，照片始终是主角。</p>
    </div>
  )
}
