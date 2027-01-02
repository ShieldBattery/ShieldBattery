import { describe, expect, test } from 'vitest'
import { mapBrowserHistoryDelta } from './map-browser-link'

const MAP = 'shieldbattery://app/maps/AaLHaE8RfDy5lmnPs_I69A/test-map'

/** The delta from the last of `paths`. */
function deltaFrom(...paths: string[]): number | undefined {
  const urls = paths.map(p => (p.includes('://') ? p : `shieldbattery://app${p}`))
  return mapBrowserHistoryDelta(urls, urls.length - 1)
}

describe('maps/map-browser-link/mapBrowserHistoryDelta', () => {
  test.each([
    '/maps',
    '/maps/all?sort=newest',
    '/maps/yours',
    '/maps/local?folder=C%3A%5Cmaps',
    '/maps/collections',
    '/maps/collections/AaLHaE8RfDy5lmnPs_I69A/favorites',
    'https://shieldbattery.net/maps/all',
  ])('goes back to %s', url => {
    expect(deltaFrom('/', url, MAP)).toBe(-1)
  })

  test('skips the pages of maps in between', () => {
    expect(
      deltaFrom(
        '/maps/all',
        '/maps/local',
        '/maps/local/file?path=C%3A%5Ca.scx',
        MAP,
        `${MAP}?file=AaLHaE8Rdk-BlN8JwAw-dg`,
        '/maps/compare/a/b',
        MAP,
      ),
    ).toBe(-5)
  })

  test('is undefined when the viewer came from elsewhere', () => {
    expect(deltaFrom(MAP)).toBeUndefined()
    expect(deltaFrom('/chat/1/ShieldBattery', MAP)).toBeUndefined()
    expect(deltaFrom('/maps/all', '/chat/1/ShieldBattery', MAP)).toBeUndefined()
  })

  test('only looks behind the current entry', () => {
    const urls = ['/', MAP, '/maps/all'].map(p => (p === MAP ? p : `shieldbattery://app${p}`))
    expect(mapBrowserHistoryDelta(urls, 1)).toBeUndefined()
  })
})
