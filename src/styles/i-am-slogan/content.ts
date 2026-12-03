export const STATEMENT_MAX_LENGTH = 120

/** Only Latin ASCII case changes; other scripts, combining marks and emoji stay intact. */
export function normalizeStatement(value: string): string {
  // In Unicode mode the surrogate range matches only unpaired code units, not
  // valid astral characters. Also sanitize values already clipped by an input.
  const text = value.replace(/[\uD800-\uDFFF]/gu, '').replace(/[a-z]/g, (letter) => letter.toUpperCase()).replace(/\s+/gu, ' ').trim()
  if (text.length <= STATEMENT_MAX_LENGTH) return text
  // The cap is UTF-16 units, but the cut must be between complete graphemes.
  // Older runtimes fall back to code points (surrogate-safe, not a grapheme polyfill).
  const segments = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text) : text
  let end = 0
  for (const part of segments) {
    const length = typeof part === 'string' ? part.length : part.segment.length
    if (end + length > STATEMENT_MAX_LENGTH) break
    end += length
  }
  return text.slice(0, end).trimEnd()
}

export const INITIAL_STATEMENTS = ['SLOGAN', 'DEFAULT', 'whatever it takes'] as const

export const iAmSloganDefaultContent = Object.freeze({
  statement: INITIAL_STATEMENTS[0], position: 'center', watermarkScale: 100, backing: false, backingOpacity: 50,
})

/** Called only when a new editor session is initialized, never by imports or drawing. */
export function createIAmInitialContent(random: () => number = Math.random) {
  const value = random()
  const index = Number.isFinite(value) ? Math.min(INITIAL_STATEMENTS.length - 1, Math.max(0, Math.floor(value * INITIAL_STATEMENTS.length))) : 0
  return { ...iAmSloganDefaultContent, statement: INITIAL_STATEMENTS[index]! }
}
