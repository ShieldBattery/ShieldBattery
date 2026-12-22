import { describe, expect, test } from 'vitest'
import { sanitizePlayerColors } from './results'

describe('common/games/results/sanitizePlayerColors', () => {
  test('keeps valid entries', () => {
    expect(sanitizePlayerColors({ '1': '#f40404', '42': '#0C48CC' })).toEqual({
      '1': '#f40404',
      '42': '#0C48CC',
    })
  })

  test('drops entries with bad keys', () => {
    expect(
      sanitizePlayerColors({
        '0': '#f40404',
        '-1': '#f40404',
        '1.5': '#f40404',
        '01': '#f40404',
        abc: '#f40404',
        '': '#f40404',
        '9007199254740993': '#f40404',
        '7': '#f40404',
      }),
    ).toEqual({ '7': '#f40404' })
  })

  test('drops entries with bad values', () => {
    expect(
      sanitizePlayerColors({
        '1': 'red',
        '2': '#fff',
        '3': '#f40404; background: url(x)',
        '4': 'rgb(1,2,3)',
        '5': 12,
        '6': null,
        '7': '#gggggg',
        '8': ' #f40404',
        '9': '#f404041',
        '10': '#f40404',
      }),
    ).toEqual({ '10': '#f40404' })
  })

  test('returns an empty object for anything but a plain object', () => {
    expect(sanitizePlayerColors(undefined)).toEqual({})
    expect(sanitizePlayerColors(null)).toEqual({})
    expect(sanitizePlayerColors('#f40404')).toEqual({})
    expect(sanitizePlayerColors(5)).toEqual({})
    expect(sanitizePlayerColors(['#f40404'])).toEqual({})
  })
})
