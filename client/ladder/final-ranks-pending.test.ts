import { describe, expect, test } from 'vitest'
import { getTimeUntilDue } from './final-ranks-pending'

const MINUTE_MS = 60 * 1000
const DUE_AT = 1_700_000_000_000

describe('client/ladder/final-ranks-pending/getTimeUntilDue', () => {
  test('splits the time left into hours and minutes, leaving out zero units', () => {
    expect(getTimeUntilDue(DUE_AT, DUE_AT - 370 * MINUTE_MS)).toEqual({ hours: 6, minutes: 10 })
    expect(getTimeUntilDue(DUE_AT, DUE_AT - 60 * MINUTE_MS)).toEqual({ hours: 1 })
    expect(getTimeUntilDue(DUE_AT, DUE_AT - 59 * MINUTE_MS)).toEqual({ minutes: 59 })
  })

  test('rounds up to a whole minute until the due time is reached', () => {
    expect(getTimeUntilDue(DUE_AT, DUE_AT - 1)).toEqual({ minutes: 1 })
    expect(getTimeUntilDue(DUE_AT, DUE_AT)).toBeUndefined()
    expect(getTimeUntilDue(DUE_AT, DUE_AT + 5 * MINUTE_MS)).toBeUndefined()
  })
})
