import { isValidSupportAmount, SupportKind } from '../../common/support/support'

/**
 * Parses what a user typed as a dollar amount into whole cents. Accepts an optional leading `$`,
 * thousands separators (`1,000`) and up to two decimal places, with either `.` or `,` as the
 * decimal separator. Returns `undefined` for anything else, including an empty string.
 */
export function parseDollarsToCents(text: string): number | undefined {
  let normalized = text.trim().replace(/^\$\s*/, '')
  // A comma followed by exactly three digits (and then the end or another separator) groups
  // thousands; any comma left over after removing those is a decimal separator.
  normalized = normalized.replace(/,(?=\d{3}(?:[.,]|$))/g, '').replace(',', '.')

  const match = /^(\d+)(?:\.(\d{0,2}))?$/.exec(normalized)
  if (!match) {
    return undefined
  }

  const dollars = Number(match[1])
  const cents = Number((match[2] ?? '').padEnd(2, '0'))
  const total = dollars * 100 + cents
  return Number.isSafeInteger(total) ? total : undefined
}

/**
 * Returns the amount a user picked in cents, or `undefined` if it can't be paid: `otherText` (the
 * "Other amount" field) wins over the preset whenever it has anything in it.
 */
export function pickedAmountCents(
  kind: SupportKind,
  presetCents: number,
  otherText: string,
): number | undefined {
  const cents = otherText.trim() ? parseDollarsToCents(otherText) : presetCents
  return cents !== undefined && isValidSupportAmount(kind, cents) ? cents : undefined
}

const formatters = new Map<string, Intl.NumberFormat>()

function usdFormatter(locale: string, wholeDollars: boolean): Intl.NumberFormat {
  const key = `${locale}|${wholeDollars}`
  let formatter = formatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: wholeDollars ? 0 : 2,
      maximumFractionDigits: wholeDollars ? 0 : 2,
    })
    formatters.set(key, formatter)
  }
  return formatter
}

/**
 * Formats an amount in cents as US dollars, e.g. `$10.00`. With `trimWholeDollars`, a whole-dollar
 * amount drops its cents (`$10`) while any other amount keeps them (`$10.50`).
 */
export function formatUsd(
  cents: number,
  locale: string,
  { trimWholeDollars = false }: { trimWholeDollars?: boolean } = {},
): string {
  const wholeDollars = trimWholeDollars && cents % 100 === 0
  return usdFormatter(locale, wholeDollars).format(cents / 100)
}
