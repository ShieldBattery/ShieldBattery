/** Matches the window widths that get the profile's narrow (mobile web) layout. */
export const PROFILE_MOBILE_QUERY = '(width < 704px)'

/**
 * The profile's horizontal inset on wide layouts, as a CSS expression: it keeps the content in a
 * centered column at most 1280px wide, and never closer than 40px to the edges. `100%` is the width
 * of the containing block, so this must be used on an element as wide as the profile's content area
 * (or on an element positioned against one).
 */
export const PROFILE_WIDE_INSET = 'max(40px, (100% - 1280px) / 2)'

/** The profile's horizontal inset on the narrow layout. */
export const PROFILE_MOBILE_INSET = '16px'

/** Returns the profile's horizontal inset for a layout, as a CSS expression. */
export function getProfileInset(mobile: boolean): string {
  return mobile ? PROFILE_MOBILE_INSET : PROFILE_WIDE_INSET
}
