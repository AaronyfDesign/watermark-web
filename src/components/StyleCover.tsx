import type { WatermarkStyleDefinition } from '../styles/types'

interface StyleCoverProps {
  readonly style: Pick<WatermarkStyleDefinition, 'thumbnail' | 'thumbnailAlt' | 'thumbnailDimensions'>
  readonly className?: string
}

export function StyleCover({ style, className }: StyleCoverProps) {
  return (
    <figure className={['style-cover', className].filter(Boolean).join(' ')}>
      <div className="style-cover-frame">
        <img
          className="style-sample"
          src={style.thumbnail}
          alt={style.thumbnailAlt}
          width={style.thumbnailDimensions?.width}
          height={style.thumbnailDimensions?.height}
        />
      </div>
    </figure>
  )
}
