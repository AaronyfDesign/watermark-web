import { Link } from 'react-router-dom'
import { getStyleEditorPath } from '../styles/registry'
import type { WatermarkStyleDefinition } from '../styles/types'

interface StyleCardProps {
  readonly style: WatermarkStyleDefinition
  readonly index: number
}

export function StyleCard({ style, index }: StyleCardProps) {
  return (
    <li>
      <article className="style-card">
        <Link
          className="style-card-link"
          to={getStyleEditorPath(style)}
          aria-label={`使用此风格：${style.name}`}
          aria-describedby={`style-description-${style.id}`}
        >
          <figure className="style-visual">
            <span className="visual-index" aria-hidden="true">Nº {String(index + 1).padStart(2, '0')}</span>
            <img className="style-sample" src={style.thumbnail} alt={style.thumbnailAlt} width="848" height="756" />
            <figcaption>{style.sampleCaption}</figcaption>
          </figure>
          <div className="style-details">
            <span className="eyebrow">THE COLLECTION / {String(index + 1).padStart(2, '0')}</span>
            <h3>{style.name}</h3>
            <p className="style-subtitle">{style.subtitle}</p>
            <p className="style-description" id={`style-description-${style.id}`}>{style.description}</p>
            <ul className="style-tags" aria-label="风格特点">
              {style.tags.map((tag) => <li key={tag}>{tag}</li>)}
            </ul>
            <span className="button button-primary card-action">
              使用此风格 <span aria-hidden="true">↗</span>
            </span>
            <span className="card-footnote">从一种喜欢的表达开始</span>
          </div>
        </Link>
      </article>
    </li>
  )
}
