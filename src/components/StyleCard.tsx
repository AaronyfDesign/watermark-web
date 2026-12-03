import { Link } from 'react-router-dom'
import { getStyleEditorPath } from '../styles/registry'
import type { WatermarkStyleDefinition } from '../styles/types'

interface StyleCardProps {
  readonly style: WatermarkStyleDefinition
}

export function StyleCard({ style }: StyleCardProps) {
  return (
    <li>
      <article className="style-card">
        <Link
          className="style-card-link"
          to={getStyleEditorPath(style)}
          aria-label={`使用此风格：${style.name}`}
        >
          <figure className="style-visual">
            <img className="style-sample" src={style.thumbnail} alt={style.thumbnailAlt}
              width={style.thumbnailDimensions?.width} height={style.thumbnailDimensions?.height} />
          </figure>
          <div className="style-details">
            <h2>{style.name}</h2>
            <p className="style-subtitle">{style.subtitle}</p>
            <span className="button button-primary card-action">
              使用此风格 <span aria-hidden="true">↗</span>
            </span>
          </div>
        </Link>
      </article>
    </li>
  )
}
