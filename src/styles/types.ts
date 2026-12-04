export type ContentValue = string | number | boolean
export type StyleContent = Readonly<Record<string, ContentValue>>

interface BaseFieldDefinition {
  readonly key: string
  readonly label: string
}

export type FieldDefinition = BaseFieldDefinition &
  (
    | {
        readonly type: 'text'
        readonly placeholder?: string
        readonly maxLength: number
        readonly normalize?: (value: string) => string
        readonly preserveOnPhotoChange?: boolean
      }
    | {
        readonly type: 'select'
        readonly options: readonly {
          readonly label: string
          readonly value: ContentValue
        }[]
      }
    | {
        readonly type: 'range'
        readonly min: number
        readonly max: number
        readonly step: number
        readonly unit?: string
        readonly enabledBy?: string
      }
    | { readonly type: 'toggle' }
  )

export interface Rectangle {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface TextRegion extends Rectangle {
  readonly fontSize: number
  readonly fontWeight: 300 | 400
  readonly align: 'left' | 'right' | 'center'
  readonly color: string
  readonly letterSpacing: number
  readonly overflow: 'shrink-to-fit'
}

/** All coordinates use target photo pixels, never CSS pixels or devicePixelRatio. */
export interface WatermarkLayout {
  readonly canvas: { readonly width: number; readonly height: number }
  readonly background: string
  readonly photo: Rectangle
  readonly text: Readonly<Record<string, TextRegion>>
  readonly palette: Rectangle
}

/** Font readiness is supplied by the caller in either the document or a worker. */
export interface FontResources {
  readonly family: string
  readonly lightWeight: 300
  readonly regularWeight: 400
  readonly ready: Promise<void>
}

/**
 * Preview and export pass different-sized bitmaps to this same contract.
 * Decode, encoding, cancellation and resource ownership belong to the caller;
 * the renderer must not close the bitmap or create a second export-only path.
 */
export interface RenderContext {
  readonly context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
  readonly bitmap: ImageBitmap | HTMLCanvasElement | HTMLImageElement
  readonly content: StyleContent
  readonly palette: readonly string[]
  readonly layout: WatermarkLayout
  readonly fonts: FontResources
  readonly signal?: AbortSignal
}

export type WatermarkRenderer = (context: RenderContext) => Promise<void>

export interface WatermarkStyleDefinition {
  readonly id: string
  readonly name: string
  readonly subtitle: string
  readonly thumbnail: string
  readonly thumbnailDimensions?: { readonly width: number; readonly height: number }
  readonly thumbnailAlt: string
  readonly defaultContent: StyleContent
  readonly createInitialContent?: (random?: () => number) => StyleContent
  readonly fields: readonly FieldDefinition[]
  readonly renderingStatus: 'planned' | 'available'
  readonly metadataMode?: 'exif' | 'orientation-only'
  readonly fonts?: () => FontResources
  /** Export-only readback raster opt-in; absent preserves the browser default. */
  readonly exportRaster?: 'readback'
  readonly computeLayout: (photoWidth: number, photoHeight: number) => WatermarkLayout
  readonly render: WatermarkRenderer
}
