import { describe, expect, test } from 'vitest'
import {
  ALL_MAP_CATALOG_TABS,
  MAP_COLLECTIONS_SEGMENT,
  MAP_COMPARE_SEGMENT,
  MAP_FAVORITES_SEGMENT,
  MAP_LOCAL_FILE_PATH_PARAM,
  MapCatalogTab,
  mapCollectionIdFromSegment,
  MapCompareView,
  mapFileIdFromSegment,
  mapIdFromRouteSegment,
  mapPageFromUrl,
  MapPageSubPage,
  mapSlug,
  urlForLocalMapFile,
  urlForMap,
  urlForMapCatalog,
  urlForMapCollection,
  urlForMapCollections,
  urlForMapCompare,
} from './map-url'
import { makeMapCollectionId, makeMapFamilyId, makeSbMapId } from './maps'
import { encodePrettyId } from './pretty-id'

const MAP_ID = makeSbMapId('5eed0000-0000-0000-0000-00000000aaaa')
const OTHER_MAP_ID = makeSbMapId('5eed0000-0000-0000-0000-00000000bbbb')
const REPORT_ID = '5eed0000-0000-0000-0000-00000000cccc'
const FAMILY_ID = makeMapFamilyId('5eed0000-0000-0000-0000-00000000ffff')
const COLLECTION_ID = makeMapCollectionId('5eed0000-0000-0000-0000-00000000eeee')

describe('common/map-url', () => {
  test('slugs names, keeping version numbers readable', () => {
    expect(mapSlug('Polypoid 1.75')).toBe('polypoid-1-75')
    expect(mapSlug('Fighting Spirit (Ghost) 1.3')).toBe('fighting-spirit-ghost-1-3')
  })

  test('strips BW color codes before slugging', () => {
    expect(mapSlug('\x03Lost \x04Temple')).toBe('lost-temple')
  })

  test('uses a placeholder for missing or blank names', () => {
    expect(mapSlug(undefined)).toBe('_')
    expect(mapSlug('')).toBe('_')
    expect(mapSlug('   ')).toBe('_')
    expect(mapSlug('\x03')).toBe('_')
  })

  test('slugs non-Latin names to something stable', () => {
    expect(mapSlug('라데온')).toBe(mapSlug('라데온'))
    expect(mapSlug('라데온')).not.toBe('_')
  })

  test('builds map page URLs from a pretty id and slug', () => {
    expect(urlForMap(MAP_ID, 'Polypoid 1.75')).toBe(`/maps/${encodePrettyId(MAP_ID)}/polypoid-1-75`)
    expect(urlForMap(MAP_ID)).toBe(`/maps/${encodePrettyId(MAP_ID)}/_`)
    expect(urlForMap(MAP_ID, 'Polypoid', MapPageSubPage.Games)).toBe(
      `/maps/${encodePrettyId(MAP_ID)}/polypoid/games`,
    )
  })

  test("builds family page URLs that select one of the family's files", () => {
    const base = `/maps/${encodePrettyId(FAMILY_ID)}/polypoid`
    expect(urlForMap(FAMILY_ID, 'Polypoid')).toBe(base)
    expect(urlForMap(FAMILY_ID, 'Polypoid', undefined, MAP_ID)).toBe(
      `${base}?file=${encodePrettyId(MAP_ID)}`,
    )
    expect(urlForMap(FAMILY_ID, 'Polypoid', MapPageSubPage.Games, MAP_ID)).toBe(
      `${base}/games?file=${encodePrettyId(MAP_ID)}`,
    )
  })

  test('reads map ids from pretty ids and raw UUIDs', () => {
    expect(mapIdFromRouteSegment(encodePrettyId(MAP_ID))).toBe(MAP_ID)
    expect(mapIdFromRouteSegment(MAP_ID)).toBe(MAP_ID)
    expect(mapIdFromRouteSegment(MAP_ID.toUpperCase())).toBe(MAP_ID)
    expect(mapIdFromRouteSegment(encodePrettyId(FAMILY_ID))).toBe(FAMILY_ID)
  })

  test('reads file ids from pretty ids and raw UUIDs', () => {
    expect(mapFileIdFromSegment(encodePrettyId(MAP_ID))).toBe(MAP_ID)
    expect(mapFileIdFromSegment(MAP_ID.toUpperCase())).toBe(MAP_ID)
    expect(mapFileIdFromSegment('polypoid')).toBeUndefined()
  })

  test('rejects other id segments', () => {
    expect(mapIdFromRouteSegment('polypoid')).toBeUndefined()
    expect(mapIdFromRouteSegment('')).toBeUndefined()
    expect(mapIdFromRouteSegment('5eed0000-0000-0000-0000')).toBeUndefined()
  })

  test('never reads a catalog tab or the compare or collections segment as a map id', () => {
    for (const tab of ALL_MAP_CATALOG_TABS) {
      expect(mapIdFromRouteSegment(tab)).toBeUndefined()
    }
    expect(mapIdFromRouteSegment(MAP_COMPARE_SEGMENT)).toBeUndefined()
    expect(mapIdFromRouteSegment(MAP_COLLECTIONS_SEGMENT)).toBeUndefined()
    expect(mapIdFromRouteSegment(MAP_FAVORITES_SEGMENT)).toBeUndefined()
  })

  test('lists collections on the Collections tab', () => {
    expect(ALL_MAP_CATALOG_TABS).toContain(MapCatalogTab.Collections)
    expect(urlForMapCollections()).toBe(urlForMapCatalog(MapCatalogTab.Collections))
    expect(urlForMapCollections('q=ums')).toBe('/maps/collections?q=ums')
  })

  test('builds collection URLs from a pretty id and slug', () => {
    expect(urlForMapCollections()).toBe('/maps/collections')
    expect(urlForMapCollection(COLLECTION_ID, 'UMS night: 4.0 starters')).toBe(
      `/maps/collections/${encodePrettyId(COLLECTION_ID)}/ums-night-4-0-starters`,
    )
    expect(urlForMapCollection(COLLECTION_ID)).toBe(
      `/maps/collections/${encodePrettyId(COLLECTION_ID)}`,
    )
    expect(urlForMapCollection(COLLECTION_ID, '')).toBe(
      `/maps/collections/${encodePrettyId(COLLECTION_ID)}`,
    )
    expect(urlForMapCollection(COLLECTION_ID, undefined, REPORT_ID)).toBe(
      `/maps/collections/${encodePrettyId(COLLECTION_ID)}?report=${REPORT_ID}`,
    )
    expect(urlForMapCollection(COLLECTION_ID, 'Pool', REPORT_ID)).toBe(
      `/maps/collections/${encodePrettyId(COLLECTION_ID)}/pool?report=${REPORT_ID}`,
    )
  })

  test('reads collection ids from pretty ids and raw UUIDs', () => {
    expect(mapCollectionIdFromSegment(encodePrettyId(COLLECTION_ID))).toBe(COLLECTION_ID)
    expect(mapCollectionIdFromSegment(COLLECTION_ID.toUpperCase())).toBe(COLLECTION_ID)
    expect(mapCollectionIdFromSegment('ums-night')).toBeUndefined()
    expect(mapCollectionIdFromSegment('')).toBeUndefined()
  })

  test('builds compare URLs, leaving the default view out', () => {
    const base = `/maps/compare/${encodePrettyId(MAP_ID)}/${encodePrettyId(OTHER_MAP_ID)}`
    expect(urlForMapCompare(MAP_ID, OTHER_MAP_ID)).toBe(base)
    expect(urlForMapCompare(MAP_ID, OTHER_MAP_ID, MapCompareView.Split)).toBe(base)
    expect(urlForMapCompare(MAP_ID, OTHER_MAP_ID, MapCompareView.Slider)).toBe(
      `${base}?view=slider`,
    )
    expect(urlForMapCompare(MAP_ID, OTHER_MAP_ID, undefined, REPORT_ID)).toBe(
      `${base}?report=${REPORT_ID}`,
    )
    expect(urlForMapCompare(MAP_ID, OTHER_MAP_ID, MapCompareView.Fade, REPORT_ID)).toBe(
      `${base}?view=fade&report=${REPORT_ID}`,
    )
  })

  test('builds compare URLs with one map or none', () => {
    expect(urlForMapCompare()).toBe('/maps/compare')
    expect(urlForMapCompare(MAP_ID)).toBe(`/maps/compare/${encodePrettyId(MAP_ID)}`)
    expect(urlForMapCompare(undefined, OTHER_MAP_ID)).toBe('/maps/compare')
    expect(urlForMapCompare(MAP_ID, undefined, MapCompareView.Slider, REPORT_ID)).toBe(
      `/maps/compare/${encodePrettyId(MAP_ID)}?view=slider&report=${REPORT_ID}`,
    )
  })

  test('builds catalog URLs', () => {
    expect(urlForMapCatalog(MapCatalogTab.All)).toBe('/maps/all')
    expect(urlForMapCatalog(MapCatalogTab.Yours, 'lens=ums&q=bound')).toBe(
      '/maps/yours?lens=ums&q=bound',
    )
  })

  test('puts the Discover tab at /maps itself', () => {
    expect(urlForMapCatalog(MapCatalogTab.Discover)).toBe('/maps')
    expect(urlForMapCatalog(MapCatalogTab.Discover, 'lens=ums')).toBe('/maps?lens=ums')
    expect(ALL_MAP_CATALOG_TABS[0]).toBe(MapCatalogTab.Discover)
  })

  test('urlForLocalMapFile keeps any path intact in a query param', () => {
    const filePath = 'C:\\Maps & more\\50% #1\\(2)투혼+.scx'
    const url = new URL(urlForLocalMapFile(filePath), 'https://example.org')
    expect(url.pathname).toBe('/maps/local/file')
    expect(url.searchParams.get(MAP_LOCAL_FILE_PATH_PARAM)).toBe(filePath)
    expect(mapPageFromUrl(url)).toBeUndefined()

    const demoUrl = new URL(
      urlForLocalMapFile(filePath, MapPageSubPage.Demo),
      'https://example.org',
    )
    expect(demoUrl.pathname).toBe('/maps/local/file/demo')
    expect(demoUrl.searchParams.get(MAP_LOCAL_FILE_PATH_PARAM)).toBe(filePath)
    expect(mapPageFromUrl(demoUrl)).toBeUndefined()
  })
})

describe('common/map-url/mapPageFromUrl', () => {
  const read = (path: string) => mapPageFromUrl(new URL(path, 'https://shieldbattery.net'))
  const named = { id: FAMILY_ID, subPage: undefined, fileId: undefined }
  const id = encodePrettyId(FAMILY_ID)
  const file = encodePrettyId(MAP_ID)

  test('reads every URL the app builds for a map page', () => {
    expect(read(urlForMap(FAMILY_ID))).toEqual(named)
    expect(read(urlForMap(FAMILY_ID, 'Polypoid 1.75'))).toEqual(named)
    expect(read(urlForMap(FAMILY_ID, '라데온'))).toEqual(named)
    expect(read(urlForMap(FAMILY_ID, 'Polypoid', MapPageSubPage.Games, MAP_ID))).toEqual({
      id: FAMILY_ID,
      subPage: MapPageSubPage.Games,
      fileId: MAP_ID,
    })
  })

  test('reads raw UUIDs, and an id with no slug', () => {
    expect(read(`/maps/${FAMILY_ID}`)).toEqual(named)
    expect(read(`/maps/${FAMILY_ID.toUpperCase()}/polypoid`)).toEqual(named)
    expect(read(`/maps/${id}`)).toEqual(named)
    expect(read(`/maps/${id}/?file=${MAP_ID}`)).toEqual({ ...named, fileId: MAP_ID })
  })

  test('ignores the slug, a trailing slash, and what the page would ignore', () => {
    for (const path of ['_', 'a-stale-name', 'games', 'polypoid/', 'polypoid/stats']) {
      expect(read(`/maps/${id}/${path}`)).toEqual(named)
    }
    expect(read(`/maps/${id}/polypoid?file=polypoid&report=${REPORT_ID}#top`)).toEqual(named)
  })

  test('reads the sub-page and the file together', () => {
    expect(read(`/maps/${id}/_/games/?file=${file}`)).toEqual({
      id: FAMILY_ID,
      subPage: MapPageSubPage.Games,
      fileId: MAP_ID,
    })
  })

  test('rejects the other pages under /maps', () => {
    expect(read('/maps')).toBeUndefined()
    expect(read('/maps/')).toBeUndefined()
    for (const tab of ALL_MAP_CATALOG_TABS) {
      expect(read(`/maps/${tab}`)).toBeUndefined()
    }
    expect(read(`/maps/${MAP_FAVORITES_SEGMENT}`)).toBeUndefined()
    expect(read(urlForMapCompare(MAP_ID))).toBeUndefined()
    expect(read(urlForMapCompare(MAP_ID, OTHER_MAP_ID))).toBeUndefined()
    expect(read(urlForMapCollection(COLLECTION_ID, 'UMS night'))).toBeUndefined()
  })

  test('rejects ids that are not one, extra segments, and other paths', () => {
    expect(read('/maps/polypoid')).toBeUndefined()
    expect(read(`/maps/${id}x/polypoid`)).toBeUndefined()
    expect(read(`/maps/${id}/polypoid/games/extra`)).toBeUndefined()
    expect(read(`/maps/${id}//games`)).toBeUndefined()
    expect(read(`//maps/${id}`)).toBeUndefined()
    expect(read(`/games/${id}`)).toBeUndefined()
  })
})
