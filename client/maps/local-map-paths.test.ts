import { describe, expect, test } from 'vitest'
import { canReadLocalMapPath, rememberChosenMapPath } from './local-map-paths'

describe('client/maps/local-map-paths', () => {
  test('reads any file on one of the drives', () => {
    expect(canReadLocalMapPath('C:\\Maps\\Lost Temple.scm')).toBe(true)
    expect(canReadLocalMapPath('d:/Maps/Lost Temple.scm')).toBe(true)
  })

  test.each([
    '\\\\example.com\\share\\map.scx',
    '//example.com/share/map.scx',
    '\\/example.com\\share\\map.scx',
    '\\\\?\\UNC\\example.com\\share\\map.scx',
    '\\\\.\\C:\\map.scx',
    ' C:\\map.scx',
    'map.scx',
    '',
  ])('does not read %j', path => {
    expect(canReadLocalMapPath(path)).toBe(false)
  })

  test('reads a file on a network share once the user chose it, and only that one', () => {
    rememberChosenMapPath('\\\\nas\\maps\\mine.scx')
    expect(canReadLocalMapPath('\\\\nas\\maps\\mine.scx')).toBe(true)
    expect(canReadLocalMapPath('\\\\nas\\maps\\other.scx')).toBe(false)
  })
})
