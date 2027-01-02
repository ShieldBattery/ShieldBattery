import { beforeEach, describe, expect, test } from 'vitest'
import { makeSbUserId } from '../../common/users/sb-user-id'
import {
  getKnownSave,
  isNextSaveSeparate,
  keepNextSaveSeparate,
  MAX_REMEMBERED_FILES,
  rememberKnownSave,
} from './known-map-saves'

const USER = makeSbUserId(1)
const PATH = 'C:\\Maps\\Eclipse.scx'

describe('maps/known-map-saves', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  test('remembers the last save of each file', () => {
    rememberKnownSave(USER, PATH, 'one')
    rememberKnownSave(USER, 'C:\\Maps\\Other.scx', 'other')
    rememberKnownSave(USER, PATH, 'two')

    expect(getKnownSave(USER, PATH)).toBe('two')
    expect(getKnownSave(USER, 'C:\\Maps\\Other.scx')).toBe('other')
    expect(getKnownSave(USER, 'C:\\Maps\\Eclipse 2.scx')).toBeUndefined()
  })

  test('knows a file by any spelling of its path', () => {
    rememberKnownSave(USER, PATH, 'one')
    expect(getKnownSave(USER, 'c:/maps/ECLIPSE.scx')).toBe('one')

    rememberKnownSave(USER, 'c:/maps/ECLIPSE.scx', 'two')
    expect(getKnownSave(USER, PATH)).toBe('two')
  })

  test('keeps the files of each user apart', () => {
    rememberKnownSave(USER, PATH, 'one')
    expect(getKnownSave(makeSbUserId(2), PATH)).toBeUndefined()
  })

  test('a file kept separate has no save until the next one is noted', () => {
    rememberKnownSave(USER, PATH, 'one')
    rememberKnownSave(USER, 'C:\\Maps\\Other.scx', 'other')
    expect(isNextSaveSeparate(USER, PATH)).toBe(false)
    keepNextSaveSeparate(USER, PATH)

    expect(getKnownSave(USER, PATH)).toBeUndefined()
    expect(isNextSaveSeparate(USER, PATH)).toBe(true)
    expect(getKnownSave(USER, 'C:\\Maps\\Other.scx')).toBe('other')

    rememberKnownSave(USER, PATH, 'two')
    expect(getKnownSave(USER, PATH)).toBe('two')
    expect(isNextSaveSeparate(USER, PATH)).toBe(false)
  })

  test('drops the files whose save was noted longest ago', () => {
    const saves = Array.from({ length: MAX_REMEMBERED_FILES }, (_, i) => [`c:\\${i}.scx`, `${i}`])
    localStorage.setItem(`${USER}|maps.knownSaves`, JSON.stringify(Object.fromEntries(saves)))

    // Its save is noted again, so it's no longer the oldest
    rememberKnownSave(USER, 'C:\\0.scx', 'new')
    rememberKnownSave(USER, PATH, 'one')

    expect(getKnownSave(USER, 'C:\\0.scx')).toBe('new')
    expect(getKnownSave(USER, 'C:\\1.scx')).toBeUndefined()
    expect(getKnownSave(USER, 'C:\\2.scx')).toBe('2')
    expect(getKnownSave(USER, PATH)).toBe('one')
  })

  test('reads an unusable stored value as no saves', () => {
    localStorage.setItem(`${USER}|maps.knownSaves`, '["nope"]')
    expect(getKnownSave(USER, PATH)).toBeUndefined()
    rememberKnownSave(USER, PATH, 'one')
    expect(getKnownSave(USER, PATH)).toBe('one')
  })
})
