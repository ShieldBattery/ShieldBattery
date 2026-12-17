import { numberFormat } from '../i18n/locale-formats'

/**
 * Formats a ladder figure (points, rating or rank) as a whole number with no thousands separators.
 * Game totals, records and member counts are not ladder figures and keep locale grouping.
 */
export const ladderFigureFormat = numberFormat({ useGrouping: false, maximumFractionDigits: 0 })
