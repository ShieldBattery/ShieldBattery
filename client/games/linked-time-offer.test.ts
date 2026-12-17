import { describe, expect, test } from 'vitest'
import { getHistoryEntryKey } from '../navigation/history-entry-key'
import {
  linkedTimeOfferKey,
  wasLinkedTimeOffered,
  withLinkedTimeOffered,
} from './linked-time-offer'

const OFFER = linkedTimeOfferKey('game-1', 90)

describe('client/games/linked-time-offer', () => {
  test('an entry without a record has not made the offer', () => {
    expect(wasLinkedTimeOffered(null, OFFER)).toBe(false)
    expect(wasLinkedTimeOffered({ __sbEntryKey: 'visit' }, OFFER)).toBe(false)
  })

  test('the record keeps the visit key the entry was stamped with', () => {
    const state = withLinkedTimeOffered({ __sbEntryKey: 'visit' }, OFFER)
    expect(getHistoryEntryKey(state)).toBe('visit')
    expect(wasLinkedTimeOffered(state, OFFER)).toBe(true)
  })

  test('an entry with no state can carry the record', () => {
    expect(wasLinkedTimeOffered(withLinkedTimeOffered(null, OFFER), OFFER)).toBe(true)
  })

  test('a sentinel state is left alone', () => {
    expect(withLinkedTimeOffered('SETTINGS:open', OFFER)).toBeUndefined()
  })

  test('a record covers only the game and time it was made for', () => {
    const state = withLinkedTimeOffered({}, OFFER)
    expect(wasLinkedTimeOffered(state, linkedTimeOfferKey('game-1', 91))).toBe(false)
    expect(wasLinkedTimeOffered(state, linkedTimeOfferKey('game-2', 90))).toBe(false)
  })
})
