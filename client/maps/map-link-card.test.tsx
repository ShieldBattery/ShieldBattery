import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { Provider as ReduxProvider } from 'react-redux'
import { Client, Provider as UrqlProvider } from 'urql'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { MapPageId, MapPageSubPage, MapPageTarget } from '../../common/map-url'
import {
  GetBatchMapInfoResponse,
  makeMapFamilyId,
  makeSbMapId,
  MapInfoJson,
  MapVisibility,
  SbMapId,
} from '../../common/maps'
import { encodePrettyId } from '../../common/pretty-id'
import { asMockedFunction } from '../../common/testing/mocks'
import { makeSbUserId } from '../../common/users/sb-user-id'
import createStore from '../create-store'
import { MapOwnerKind } from '../gql/graphql'
import { push } from '../navigation/routing'
import { fetchJson } from '../network/fetch'
import { MapPageLookup } from './actions'
import { FightingSpirit } from './devonly/maps-for-testing'
import {
  mapFromMessageLink,
  MapLinkCard,
  MapLinkCardContent,
  resolveLinkedMapFile,
} from './map-link-card'

vi.mock('../network/fetch', async importOriginal => ({
  ...(await importOriginal<typeof import('../network/fetch')>()),
  fetchJson: vi.fn(),
}))
vi.mock('../navigation/routing', async importOriginal => ({
  ...(await importOriginal<typeof import('../navigation/routing')>()),
  push: vi.fn(),
}))

const fetchJsonMock = asMockedFunction(fetchJson)
const pushMock = asMockedFunction(push)

beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

function uuid(kind: string, index: number): string {
  return `5eed0000-0000-0000-${kind}-${index.toString(16).padStart(12, '0')}`
}
const familyId = (index: number) => makeMapFamilyId(uuid('00fa', index))
const fileId = (index: number) => makeSbMapId(uuid('00f1', index))

const FAMILY = familyId(1)
const CURRENT_FILE = fileId(1)
const OTHER_FILE = fileId(2)
const UNKNOWN_ID = familyId(0xdead)
const BASE = 'https://shieldbattery.net'

function makeMap(id: SbMapId, overrides: Partial<MapInfoJson> = {}): MapInfoJson {
  return { ...FightingSpirit, id, publishedBy: undefined, ...overrides }
}

function makeTarget(overrides: Partial<MapPageTarget> = {}): MapPageTarget {
  return { id: FAMILY, subPage: undefined, fileId: undefined, ...overrides }
}

describe('client/maps/map-link-card/mapFromMessageLink', () => {
  test('reads links to map pages', () => {
    expect(
      mapFromMessageLink(
        `${BASE}/maps/${encodePrettyId(FAMILY)}/_/games?file=${encodePrettyId(OTHER_FILE)}`,
      ),
    ).toEqual({ id: FAMILY, subPage: MapPageSubPage.Games, fileId: OTHER_FILE })
    expect(mapFromMessageLink(`${BASE}/maps/${CURRENT_FILE}`)).toEqual({
      id: CURRENT_FILE,
      subPage: undefined,
      fileId: undefined,
    })
  })

  test('links that are not to a ShieldBattery map page name no map', () => {
    expect(mapFromMessageLink(`https://example.com/maps/${FAMILY}`)).toBeUndefined()
    expect(mapFromMessageLink(`${BASE}/maps/all`)).toBeUndefined()
    expect(mapFromMessageLink('not a url')).toBeUndefined()
  })
})

describe('client/maps/map-link-card/resolveLinkedMapFile', () => {
  const familyLookup: MapPageLookup = { currentFileId: CURRENT_FILE }
  const fileLookup: MapPageLookup = { fileId: OTHER_FILE, currentFileId: CURRENT_FILE }
  const unknown = { idLookup: undefined, fileLookup: undefined, isIdLoadedFile: false }

  test("a map's id shows its current file", () => {
    expect(resolveLinkedMapFile(makeTarget(), { ...unknown, idLookup: familyLookup })).toEqual({
      fileId: CURRENT_FILE,
      isFromParam: false,
      lookup: familyLookup,
    })
  })

  test('the file param picks the file, once it is known to name one', () => {
    const target = makeTarget({ fileId: OTHER_FILE })
    expect(resolveLinkedMapFile(target, { ...unknown, idLookup: familyLookup })).toBeUndefined()
    expect(
      resolveLinkedMapFile(target, { ...unknown, idLookup: familyLookup, fileLookup }),
    ).toEqual({ fileId: OTHER_FILE, isFromParam: true, lookup: fileLookup })
  })

  test('a file param that names no file falls back to the current file', () => {
    const target = makeTarget({ fileId: OTHER_FILE })
    // Naming a map rather than a file doesn't count either
    for (const lookup of [null, familyLookup]) {
      expect(
        resolveLinkedMapFile(target, { ...unknown, idLookup: familyLookup, fileLookup: lookup }),
      ).toEqual({ fileId: CURRENT_FILE, isFromParam: false, lookup: familyLookup })
    }
  })

  test("a file's id wins over the file param", () => {
    const target = makeTarget({ id: OTHER_FILE, fileId: CURRENT_FILE })
    expect(resolveLinkedMapFile(target, { ...unknown, idLookup: fileLookup })).toEqual({
      fileId: OTHER_FILE,
      isFromParam: false,
      lookup: fileLookup,
    })
  })

  test('an id that names no map shows nothing, whatever the file param says', () => {
    const target = makeTarget({ id: UNKNOWN_ID, fileId: OTHER_FILE })
    expect(resolveLinkedMapFile(target, { ...unknown, idLookup: null, fileLookup })).toBeNull()
  })

  test('an id that is an already loaded file needs no lookup', () => {
    const target = makeTarget({ id: CURRENT_FILE })
    expect(resolveLinkedMapFile(target, unknown)).toBeUndefined()
    expect(resolveLinkedMapFile(target, { ...unknown, isIdLoadedFile: true })).toEqual({
      fileId: CURRENT_FILE,
      isFromParam: false,
      lookup: undefined,
    })
  })
})

describe('client/maps/map-link-card/MapLinkCard', () => {
  /** The ids each lookup query asked about. */
  let lookupRequests: MapPageId[][]
  /** The ids each `batch-info` request asked for. */
  let infoRequests: SbMapId[][]
  let failLookups: boolean
  /** What the server knows: each map's lookup under every id that names it, and each file's info. */
  let serverLookups: Map<string, object>
  let serverMaps: Map<SbMapId, MapInfoJson>

  function addServerMap(
    id: MapPageId,
    currentFile: SbMapId,
    {
      files = [currentFile],
      ...family
    }: { files?: SbMapId[]; owner?: object; ownerKind?: MapOwnerKind; credit?: string } = {},
  ) {
    const familyFields = { id, current: { id: currentFile }, ...family }
    serverLookups.set(id, { id, file: null, family: familyFields })
    for (const file of files) {
      serverLookups.set(file, { id: file, file: { id: file }, family: familyFields })
      serverMaps.set(file, makeMap(file, { name: `Map ${file}` }))
    }
  }

  const client = {
    query: (_query: unknown, { ids }: { ids: MapPageId[] }) => ({
      toPromise: async () => {
        lookupRequests.push(ids)
        return failLookups
          ? { error: new Error('Server on fire') }
          : { data: { mapFamilyLookups: ids.flatMap(id => serverLookups.get(id) ?? []) } }
      },
    }),
  } as unknown as Client

  beforeEach(() => {
    lookupRequests = []
    infoRequests = []
    failLookups = false
    serverLookups = new Map()
    serverMaps = new Map()
    pushMock.mockReset()
    fetchJsonMock.mockReset()
    fetchJsonMock.mockImplementation(async url => {
      const params = new URL(url as string, BASE).searchParams
      const ids = params.getAll('m') as SbMapId[]
      if (!ids.length) {
        return { userInfos: [] }
      }
      infoRequests.push(ids)
      const response: GetBatchMapInfoResponse = {
        maps: ids.flatMap(id => serverMaps.get(id) ?? []),
        favoritedMapIds: [],
        libraryMapIds: [],
        users: [],
      }
      return response
    })
  })

  afterEach(() => {
    cleanup()
  })

  function renderCards(targets: MapPageTarget[], store = createStore()) {
    render(
      <ReduxProvider store={store}>
        <UrqlProvider value={client}>
          <div data-testid='container'>
            {targets.map((target, i) => (
              <MapLinkCard key={i} target={target} />
            ))}
          </div>
        </UrqlProvider>
      </ReduxProvider>,
    )
    return store
  }

  const cards = () => screen.queryAllByTestId('map-link-card-view-button')
  const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 0)))

  test("a link to a map shows its current file, and opens the link's page", async () => {
    addServerMap(FAMILY, CURRENT_FILE, { files: [CURRENT_FILE, OTHER_FILE] })
    renderCards([makeTarget({ subPage: MapPageSubPage.Games })])
    expect(cards()).toHaveLength(0)
    expect(screen.getByTestId('container').childElementCount).toBe(1)

    await waitFor(() => expect(cards()).toHaveLength(1))
    expect(screen.getByText(`Map ${CURRENT_FILE}`)).toBeTruthy()

    cards()[0].click()
    expect(pushMock).toHaveBeenCalledTimes(1)
    expect(pushMock.mock.calls[0][0]).toMatch(
      new RegExp(`^/maps/${encodePrettyId(FAMILY)}/map-[^/]+/games$`),
    )
  })

  test('a link with a file param shows that file and keeps it', async () => {
    addServerMap(FAMILY, CURRENT_FILE, { files: [CURRENT_FILE, OTHER_FILE] })
    renderCards([makeTarget({ fileId: OTHER_FILE })])

    await waitFor(() => expect(cards()).toHaveLength(1))
    expect(screen.getByText(`Map ${OTHER_FILE}`)).toBeTruthy()
    expect(infoRequests).toEqual([[OTHER_FILE]])

    cards()[0].click()
    expect(pushMock.mock.calls[0][0]).toContain(`?file=${encodePrettyId(OTHER_FILE)}`)
  })

  test('a map that is already loaded renders with no request', async () => {
    const store = createStore()
    store.dispatch({ type: '@maps/loadMapInfos', payload: [makeMap(CURRENT_FILE)] })
    renderCards([makeTarget({ id: CURRENT_FILE })], store)
    expect(cards()).toHaveLength(1)

    await settle()
    expect(lookupRequests).toEqual([])
    expect(infoRequests).toEqual([])
  })

  test('an id that names no map renders nothing, and is not looked up again', async () => {
    const store = renderCards([makeTarget({ id: UNKNOWN_ID })])
    await waitFor(() => expect(screen.getByTestId('container').childElementCount).toBe(0))
    expect(lookupRequests).toEqual([[UNKNOWN_ID]])

    cleanup()
    renderCards([makeTarget({ id: UNKNOWN_ID })], store)
    expect(screen.getByTestId('container').childElementCount).toBe(0)
    await settle()
    expect(lookupRequests).toHaveLength(1)
    expect(infoRequests).toEqual([])
  })

  test('a failed lookup renders nothing until the card is mounted again', async () => {
    addServerMap(FAMILY, CURRENT_FILE)
    failLookups = true
    const store = renderCards([makeTarget()])
    await waitFor(() => expect(screen.getByTestId('container').childElementCount).toBe(0))

    failLookups = false
    cleanup()
    renderCards([makeTarget()], store)
    await waitFor(() => expect(cards()).toHaveLength(1))
  })

  test('a failed map request renders nothing until the card is mounted again', async () => {
    addServerMap(FAMILY, CURRENT_FILE)
    fetchJsonMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const store = renderCards([makeTarget()])
    await waitFor(() => expect(screen.getByTestId('container').childElementCount).toBe(0))

    cleanup()
    renderCards([makeTarget()], store)
    await waitFor(() => expect(cards()).toHaveLength(1))
    // What the link names was already known
    expect(lookupRequests).toHaveLength(1)
  })

  describe('once what is stored about a link is no longer recent', () => {
    const NEW_FILE = fileId(3)
    let now: number

    beforeEach(() => {
      now = 1000
      vi.spyOn(window.performance, 'now').mockImplementation(() => now)
    })

    afterEach(() => {
      vi.restoreAllMocks()
    })

    async function showThenChangeCurrentFile() {
      addServerMap(FAMILY, CURRENT_FILE)
      const store = renderCards([makeTarget()])
      await waitFor(() => expect(cards()).toHaveLength(1))
      cleanup()
      addServerMap(FAMILY, NEW_FILE, { files: [CURRENT_FILE, NEW_FILE] })
      return store
    }

    test("mounting the card again moves it to the map's new current file", async () => {
      const store = await showThenChangeCurrentFile()

      now += 30 * 1000
      renderCards([makeTarget()], store)
      await settle()
      expect(screen.getByText(`Map ${CURRENT_FILE}`)).toBeTruthy()
      expect(lookupRequests).toHaveLength(1)
      cleanup()

      now += 31 * 1000
      renderCards([makeTarget()], store)
      // What was known is shown until the answer arrives
      expect(screen.getByText(`Map ${CURRENT_FILE}`)).toBeTruthy()
      await waitFor(() => expect(screen.getByText(`Map ${NEW_FILE}`)).toBeTruthy())
      expect(lookupRequests).toHaveLength(2)
    })

    test("a changed map's info is updated", async () => {
      addServerMap(FAMILY, CURRENT_FILE)
      const store = renderCards([makeTarget()])
      await waitFor(() => expect(cards()).toHaveLength(1))
      cleanup()

      serverMaps.set(CURRENT_FILE, makeMap(CURRENT_FILE, { name: 'Renamed' }))
      now += 61 * 1000
      renderCards([makeTarget()], store)
      await waitFor(() => expect(screen.getByText('Renamed')).toBeTruthy())
    })

    test('the card stays when neither request succeeds', async () => {
      const store = await showThenChangeCurrentFile()

      now += 61 * 1000
      failLookups = true
      fetchJsonMock.mockRejectedValue(new TypeError('Failed to fetch'))
      renderCards([makeTarget()], store)
      await settle()
      expect(lookupRequests).toHaveLength(2)
      expect(screen.getByText(`Map ${CURRENT_FILE}`)).toBeTruthy()
    })

    test('an id that names no map is still not looked up again', async () => {
      const store = renderCards([makeTarget({ id: UNKNOWN_ID })])
      await waitFor(() => expect(screen.getByTestId('container').childElementCount).toBe(0))
      cleanup()

      now += 24 * 60 * 60 * 1000
      renderCards([makeTarget({ id: UNKNOWN_ID })], store)
      await settle()
      expect(lookupRequests).toHaveLength(1)
    })
  })

  test('links on one page share their requests, none of them over the limit', async () => {
    const count = 45
    const targets = Array.from({ length: count }, (_, i) => {
      addServerMap(familyId(i + 1), fileId(i + 1))
      return makeTarget({ id: familyId(i + 1) })
    })
    renderCards([...targets, targets[0], makeTarget({ id: UNKNOWN_ID })])

    await waitFor(() => expect(cards()).toHaveLength(count + 1))
    expect(lookupRequests.map(ids => ids.length)).toEqual([40, 6])
    expect(infoRequests.flat()).toHaveLength(count)
    expect(new Set(infoRequests.flat()).size).toBe(count)
    expect(infoRequests).toHaveLength(2)
    expect(Math.max(...infoRequests.map(ids => ids.length))).toBeLessThanOrEqual(40)
  })
})

describe('client/maps/map-link-card/MapLinkCardContent', () => {
  afterEach(() => {
    cleanup()
  })

  function renderContent(props: Partial<React.ComponentProps<typeof MapLinkCardContent>> = {}) {
    return render(
      <ReduxProvider store={createStore()}>
        <MapLinkCardContent
          map={makeMap(CURRENT_FILE)}
          isLobbyHost={false}
          onClick={() => {}}
          onPreview={() => {}}
          onPlay={() => {}}
          {...props}
        />
      </ReduxProvider>,
    )
  }

  test('shows the name without color codes, and the facts of a melee map', () => {
    const { container } = renderContent({
      map: makeMap(CURRENT_FILE, { name: '\x03Fighting \x04Spirit' }),
    })
    expect(screen.getByText('Fighting Spirit')).toBeTruthy()
    expect(container.textContent).toContain('Melee · 4 players · 128×128 · Jungle world')
    expect(container.textContent).not.toContain('Unlisted')
  })

  test('a UMS map counts its UMS slots, and says when it uses EUDs', () => {
    const mapData = { ...FightingSpirit.mapData, umsSlots: 6 }
    let { container } = renderContent({ map: makeMap(CURRENT_FILE, { kind: 'ums', mapData }) })
    expect(container.textContent).toContain('UMS · 6 players')
    cleanup()

    container = renderContent({
      map: makeMap(CURRENT_FILE, { kind: 'ums', mapData: { ...mapData, isEud: true } }),
    }).container
    expect(container.textContent).toContain('UMS · EUD · 6 players')
  })

  test('says when the map is unlisted', () => {
    const { container } = renderContent({
      map: makeMap(CURRENT_FILE, { visibility: MapVisibility.Unlisted }),
    })
    expect(container.textContent).toContain('Unlisted')
  })

  test('names the maker, or else who is credited, or else the publisher', () => {
    const map = makeMap(CURRENT_FILE, { publishedBy: makeSbUserId(3) })

    let { container } = renderContent({ map, ownerId: makeSbUserId(2), credit: 'Someone' })
    expect(container.textContent).toContain('by ')
    expect(container.textContent).not.toContain('Someone')
    expect(container.textContent).not.toContain('Published')
    cleanup()

    container = renderContent({ map, credit: 'Blizzard Entertainment' }).container
    expect(container.textContent).toContain('by Blizzard Entertainment')
    expect(container.textContent).not.toContain('Published')
    cleanup()

    container = renderContent({ map }).container
    expect(container.textContent).toContain('Published by')
  })

  test('playing the map does not also open its page', () => {
    const onClick = vi.fn()
    const onPlay = vi.fn()
    renderContent({ onClick, onPlay })
    const button = screen.getByTestId('map-link-card-play-button')
    expect(button.textContent).toContain('Create lobby')

    button.click()
    expect(onPlay).toHaveBeenCalledTimes(1)
    expect(onClick).not.toHaveBeenCalled()
  })

  test("previewing the map's image does not also open its page", () => {
    const onClick = vi.fn()
    const onPreview = vi.fn()
    renderContent({ onClick, onPreview })

    screen.getByTestId('map-link-card-preview-button').click()
    expect(onPreview).toHaveBeenCalledTimes(1)
    expect(onClick).not.toHaveBeenCalled()
  })

  test('a map with no image has nothing to preview', () => {
    renderContent({ map: makeMap(CURRENT_FILE, { image256Url: undefined }) })
    expect(screen.queryByTestId('map-link-card-preview-button')).toBeNull()
  })

  test('offers to switch the lobby the viewer is hosting', () => {
    renderContent({ isLobbyHost: true })
    expect(screen.getByTestId('map-link-card-play-button').textContent).toContain('Use in lobby')
  })

  test('no map renders the loading placeholder', () => {
    const { container } = renderContent({ map: undefined })
    expect(screen.queryByTestId('map-link-card-view-button')).toBeNull()
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
  })
})
