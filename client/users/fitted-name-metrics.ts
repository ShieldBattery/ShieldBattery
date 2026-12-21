/**
 * Left side bearings of Sofia Sans 700's capitals and lowercase letters, in em, measured as the
 * distance from the glyph origin to the leftmost ink (canvas `actualBoundingBoxLeft` at 1000px).
 * Straight stems and round letters sit well right of the origin, S a little less, and diagonal
 * letters (x, V, W, A...) almost on it.
 */
const SIDE_BEARINGS = new Map<string, number>()
function setBearing(chars: string, bearing: number) {
  for (const char of chars) {
    SIDE_BEARINGS.set(char, bearing)
  }
}
setBearing('NBDIHKPRELFOCGQUhbkul', 0.0625)
setBearing('Mmnprdqeco', 0.0469)
setBearing('Sa', 0.0313)
setBearing('TZzyvwfg', 0.0156)
setBearing('xVWXY', 0)
setBearing('AJ', -0.0156)
setBearing('j', -0.0313)

/** The bearing used for characters that weren't measured (digits, punctuation, other scripts). */
const DEFAULT_SIDE_BEARING = 0.0469

/** The left side bearing of Sofia Sans 600's straight stems, in em. */
export const TITLE_STEM_SIDE_BEARING = 0.0781

/** Returns the left side bearing (in em) of the first glyph of `text` in Sofia Sans 700. */
export function getFirstGlyphSideBearing(text: string): number {
  const first = String.fromCodePoint(text.codePointAt(0) ?? 0x20)
  return SIDE_BEARINGS.get(first) ?? DEFAULT_SIDE_BEARING
}

/**
 * Returns the left margin that makes the first glyph's ink start at the same x as the ink of a
 * straight-stemmed Sofia Sans 600 letter set at `referenceFontSize` px, as a CSS length for text
 * set at the font size it's applied to.
 */
export function getOpticalMarginLeft(text: string, referenceFontSize: number): string {
  const px = TITLE_STEM_SIDE_BEARING * referenceFontSize
  return `calc(${-getFirstGlyphSideBearing(text)}em + ${px}px)`
}

/**
 * Returns the largest whole font size in `[minSize, maxSize]` at which text fits in `available`
 * pixels, or `minSize` if none does. `measureWidth` returns the width of the text at a size and is
 * expected to grow with the size.
 */
export function fitFontSize(
  measureWidth: (fontSize: number) => number,
  available: number,
  maxSize: number,
  minSize: number,
): number {
  const maxWidth = measureWidth(maxSize)
  if (maxWidth <= available) {
    return maxSize
  }

  // The width is nearly proportional to the size, so start from the proportional guess and only
  // walk down a step or two.
  let size = Math.max(minSize, Math.min(maxSize, Math.floor((maxSize * available) / maxWidth)))
  while (size > minSize && measureWidth(size) > available) {
    size--
  }
  return size
}
