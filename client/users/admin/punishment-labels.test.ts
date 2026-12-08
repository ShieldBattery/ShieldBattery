import { describe, expect, test } from 'vitest'
import { formatPunishmentLength, isPermanentEndTime } from './punishment-labels'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

describe('client/users/admin/punishment-labels', () => {
  const start = Date.UTC(2026, 11, 8, 12, 40)

  test('formatPunishmentLength picks the largest sensible unit', () => {
    expect(formatPunishmentLength(start, start + 30 * MINUTE)).toBe('30m')
    expect(formatPunishmentLength(start, start + 12 * HOUR)).toBe('12h')
    expect(formatPunishmentLength(start, start + 47 * HOUR)).toBe('47h')
    expect(formatPunishmentLength(start, start + 3 * DAY)).toBe('3d')
  })

  test('far-future end times are permanent', () => {
    const permanent = Date.UTC(9001, 0, 1)
    expect(isPermanentEndTime(permanent)).toBe(true)
    expect(isPermanentEndTime(start + 365 * DAY)).toBe(false)
    expect(formatPunishmentLength(start, permanent)).toBe('Permanent')
  })
})
