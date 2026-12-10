import { afterEach, expect, test } from 'vitest'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { setUserLocalStorageValue } from '../react/state-hooks'
import { readSpoilerFree } from './spoiler-free-setting'

const USER = makeSbUserId(123)

afterEach(() => localStorage.clear())

test('reads the per-user setting the hook stores', () => {
  setUserLocalStorageValue(USER, 'gamesSpoilerFree', true)
  expect(readSpoilerFree(USER)).toBe(true)
  expect(readSpoilerFree(makeSbUserId(456))).toBe(false)
  expect(readSpoilerFree(0)).toBe(false)
})

test('treats an absent or non-true value as off', () => {
  expect(readSpoilerFree(USER)).toBe(false)
  setUserLocalStorageValue(USER, 'gamesSpoilerFree', 'true')
  expect(readSpoilerFree(USER)).toBe(false)
  setUserLocalStorageValue(USER, 'gamesSpoilerFree', false)
  expect(readSpoilerFree(USER)).toBe(false)
})
