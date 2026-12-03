import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, within } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { StyleCover } from '../../src/components/StyleCover'

const thumbnail = {
  thumbnail: '/cover.webp',
  thumbnailAlt: '完整风格封面',
}

const dimensions = [
  { width: 2400, height: 1600 },
  { width: 1447, height: 2570 },
  { width: 1600, height: 1600 },
  { width: 4000, height: 400 },
  { width: 400, height: 4000 },
]

describe('StyleCover', () => {
  it.each(dimensions)('uses the same square structure for $width × $height without changing image dimensions', (size) => {
    render(<StyleCover style={{ ...thumbnail, thumbnailDimensions: size }} />)
    const cover = screen.getByRole('figure')
    const image = within(cover).getByRole('img', { name: thumbnail.thumbnailAlt })

    expect(cover).toHaveClass('style-cover', { exact: true })
    expect(cover.children).toHaveLength(1)
    expect(image.parentElement).toHaveClass('style-cover-frame', { exact: true })
    expect(image).toHaveClass('style-sample')
    expect(image).toHaveAttribute('src', thumbnail.thumbnail)
    expect(image).toHaveAttribute('width', String(size.width))
    expect(image).toHaveAttribute('height', String(size.height))
    expect(cover).toHaveTextContent(/^$/)
    expect(cover.querySelector('figcaption')).toBeNull()
  })

  it.each(['style-visual', 'summary-preview'])('keeps the shared frame when used with %s', (className) => {
    render(<StyleCover style={thumbnail} className={className} />)
    const cover = screen.getByRole('figure')
    expect(cover).toHaveClass('style-cover', className)
    expect(within(cover).getByRole('img').parentElement).toHaveClass('style-cover-frame')
    expect(cover.querySelectorAll('img')).toHaveLength(1)
    expect(cover.querySelector('a, button, [tabindex]')).toBeNull()
  })

  it('uses intrinsic sizing without inventing dimensions for an additional registered style', () => {
    render(<StyleCover style={thumbnail} />)
    const image = screen.getByRole('img')
    expect(image).not.toHaveAttribute('width')
    expect(image).not.toHaveAttribute('height')
    expect(image).toHaveAttribute('alt', thumbnail.thumbnailAlt)
  })

  it('updates the source, description and dimensions when the selected style changes', () => {
    const { rerender } = render(<StyleCover style={{ ...thumbnail, thumbnailDimensions: dimensions[0]! }} />)
    const cover = screen.getByRole('figure')
    const nextThumbnail = {
      thumbnail: '/portrait.webp',
      thumbnailAlt: '完整竖幅风格封面',
      thumbnailDimensions: dimensions[1]!,
    }
    rerender(<StyleCover style={nextThumbnail} />)

    expect(screen.getByRole('figure')).toBe(cover)
    const image = screen.getByRole('img', { name: nextThumbnail.thumbnailAlt })
    expect(image).toHaveAttribute('src', nextThumbnail.thumbnail)
    expect(image).toHaveAttribute('width', '1447')
    expect(image).toHaveAttribute('height', '2570')

    rerender(<StyleCover style={thumbnail} />)
    expect(image).toHaveAttribute('src', thumbnail.thumbnail)
    expect(image).not.toHaveAttribute('width')
    expect(image).not.toHaveAttribute('height')
  })
})

// jsdom has no layout engine: these assert the authored CSS contract, not pixel geometry.
describe('square cover CSS contract', () => {
  const stylesheet = document.createElement('style')

  beforeAll(() => {
    stylesheet.textContent = readFileSync(resolve('src/app.css'), 'utf8')
    document.head.append(stylesheet)
  })
  afterAll(() => stylesheet.remove())

  function declarations(selector: string, rules = stylesheet.sheet!.cssRules): CSSStyleDeclaration[] {
    return Array.from(rules).flatMap((rule) => {
      if ('selectorText' in rule && rule.selectorText === selector) {
        return [(rule as CSSStyleRule).style]
      }
      return 'cssRules' in rule ? declarations(selector, (rule as CSSGroupingRule).cssRules) : []
    })
  }

  function property(style: CSSStyleDeclaration, name: string) {
    return style.getPropertyValue(name).trim()
  }

  it('gives every cover a full-width square independent of the natural image dimensions', () => {
    const covers = declarations('.style-cover')
    expect(covers).toHaveLength(1)
    const cover = covers[0]!
    expect(property(cover, 'position')).toBe('relative')
    expect(property(cover, 'inline-size')).toBe('100%')
    expect(property(cover, 'min-inline-size')).toBe('0px')
    expect(property(cover, 'aspect-ratio')).toBe('1 / 1')
    expect(property(cover, 'overflow')).not.toBe('hidden')

    const frame = declarations('.style-cover-frame')[0]!
    expect(property(frame, 'position')).toBe('absolute')
    expect(property(frame, 'inset')).toBe('8%')
  })

  it('contains both image axes with auto dimensions rather than cropping or stretching', () => {
    const images = declarations('.style-sample')
    expect(images).toHaveLength(1)
    const image = images[0]!
    expect(property(image, 'position')).toBe('absolute')
    expect(property(image, 'inset')).toBe('0px')
    expect(property(image, 'margin')).toBe('auto')
    expect(property(image, 'width')).toBe('auto')
    expect(property(image, 'height')).toBe('auto')
    expect(property(image, 'max-inline-size')).toBe('100%')
    expect(property(image, 'max-block-size')).toBe('100%')
    expect(property(image, 'object-fit')).toBe('contain')
    expect(property(image, 'overflow')).not.toBe('hidden')
  })

  it('uses equal desktop columns and switches to one column at the 390px mobile width', () => {
    const grids = declarations('.style-grid')
    expect(grids).toHaveLength(2)
    expect(property(grids[0]!, 'grid-template-columns')).toBe('repeat(2, minmax(0px, 1fr))')
    expect(property(grids[0]!, 'gap')).toBe('32px')
    const responsive = Array.from(stylesheet.sheet!.cssRules).find((rule) => rule.cssText.startsWith('@layer responsive')) as CSSGroupingRule
    const mobile = Array.from(responsive.cssRules).find((rule) => 'conditionText' in rule && rule.conditionText === '(max-width: 720px)') as CSSMediaRule
    const mobileGrid = declarations('.style-grid', mobile.cssRules)[0]!
    expect(property(mobileGrid, 'grid-template-columns')).toBe('minmax(0px, 1fr)')
    expect(property(mobileGrid, 'gap')).toBe('24px')
    expect(property(declarations('.style-card')[0]!, 'height')).toBe('100%')
  })

  it('does not apply the legacy summary image width limit to the shared component', () => {
    expect(declarations('.summary-preview')).toHaveLength(0)
    expect(declarations('.summary-preview img')).toHaveLength(0)
    const summaryImage = declarations('.summary-preview:not(.style-cover) img')[0]!
    expect(property(summaryImage, 'max-width')).toBe('270px')
  })
})
