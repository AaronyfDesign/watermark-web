import type { FontResources } from '../types'

export const SLOGAN_FONT_FAMILY = '"Helvetica Neue", "PingFang SC", Arial, sans-serif'

/** Local system faces, with the same readiness barrier for preview and export. */
export function sloganFonts(): FontResources {
  return {
    family: SLOGAN_FONT_FAMILY, lightWeight: 300, regularWeight: 400,
    ready: typeof document !== 'undefined' && document.fonts
      ? document.fonts.ready.then(() => undefined) : Promise.resolve(),
  }
}
