import { beforeEach, describe, expect, test, vi } from 'vitest'
import { GetGameResponse } from '../../common/games/games'
import { ResultsSubPage } from '../../common/games/results-sub-page'
import { encodePrettyId } from '../../common/pretty-id'
import { fetchJson } from '../network/fetch'
import { ensureReplayCached, startReplay } from '../replays/action-creators'
import { getGameReplayTimestampUrl, watchGameReplay } from './action-creators'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('../../common/ipc', () => ({
  TypedIpcRenderer: class {
    invoke = mocks.invoke
  },
}))
vi.mock('../logging/logger', () => ({ default: { error: vi.fn() } }))
vi.mock('../network/fetch', async importOriginal => ({
  ...(await importOriginal<typeof import('../network/fetch')>()),
  fetchJson: vi.fn(),
}))
vi.mock('../replays/action-creators', () => ({
  ensureReplayCached: vi.fn(),
  startReplay: vi.fn((args: unknown) => ({ type: 'startReplay', args })),
}))

const GAME_ID = 'game-1'
const HELD_REPLAY = { id: 'replay-1', hash: 'abc' }
const FRESH_REPLAY = {
  gameId: GAME_ID,
  id: 'replay-1',
  hash: 'abc',
  url: 'https://example.org/fresh',
  filename: 'replay',
}

const VIEW_URL_PART = `games/${GAME_ID}/replay/views`

/** Answers the game fetch with `response` and the replay view request with nothing. */
function mockGameFetch(response: Partial<GetGameResponse>) {
  vi.mocked(fetchJson).mockImplementation(((url: string) =>
    Promise.resolve(url.includes(VIEW_URL_PART) ? undefined : response)) as any)
}

function gameFetches() {
  return vi.mocked(fetchJson).mock.calls.filter(([url]) => !String(url).includes(VIEW_URL_PART))
}

function viewFetches() {
  return vi.mocked(fetchJson).mock.calls.filter(([url]) => String(url).includes(VIEW_URL_PART))
}

function runWatch(startFrame?: number): Promise<{ dispatched: unknown[]; error: unknown }> {
  const dispatched: unknown[] = []
  return new Promise(resolve => {
    watchGameReplay(
      HELD_REPLAY,
      GAME_ID,
      {
        onSuccess: () => resolve({ dispatched, error: undefined }),
        onError: error => resolve({ dispatched, error }),
      },
      startFrame,
    )(action => {
      dispatched.push(action)
      return action
    }, vi.fn())
  })
}

describe('client/games/action-creators/getGameReplayTimestampUrl', () => {
  const gameUuid = '9a3e0000-0000-0000-0000-000000000077'
  const routeId = encodePrettyId(gameUuid)

  test('links to the results page at a time', () => {
    expect(getGameReplayTimestampUrl(gameUuid, 900)).toBe(`/games/${routeId}?t=15m0s`)
  })

  test('links to a tab of the results page at a time', () => {
    expect(getGameReplayTimestampUrl(gameUuid, 900, ResultsSubPage.Summary)).toBe(
      `/games/${routeId}/summary?t=15m0s`,
    )
  })
})

describe('client/games/action-creators/watchGameReplay', () => {
  beforeEach(() => {
    mocks.invoke.mockReset()
    vi.mocked(fetchJson).mockReset()
    vi.mocked(fetchJson).mockResolvedValue(undefined)
    vi.mocked(ensureReplayCached).mockReset()
    vi.mocked(startReplay).mockClear()
  })

  test('starts a cached replay without fetching anything', async () => {
    mocks.invoke.mockResolvedValue('C:/cache/replay-1.rep')

    const { error } = await runWatch()

    expect(error).toBeUndefined()
    expect(gameFetches()).toHaveLength(0)
    expect(ensureReplayCached).not.toHaveBeenCalled()
    expect(startReplay).toHaveBeenCalledWith({
      path: 'C:/cache/replay-1.rep',
      name: `Replay ${GAME_ID}`,
    })
  })

  test('starts a replay at the given frame', async () => {
    mocks.invoke.mockResolvedValue('C:/cache/replay-1.rep')

    await runWatch(1000)

    expect(startReplay).toHaveBeenCalledWith({
      path: 'C:/cache/replay-1.rep',
      name: `Replay ${GAME_ID}`,
      startFrame: 1000,
    })
  })

  test('downloads an uncached replay from a freshly fetched URL, since a held one can expire', async () => {
    mocks.invoke.mockResolvedValue(null)
    mockGameFetch({ replay: FRESH_REPLAY })
    vi.mocked(ensureReplayCached).mockResolvedValue('C:/cache/replay-1.rep')

    const { dispatched, error } = await runWatch()

    expect(error).toBeUndefined()
    expect(ensureReplayCached).toHaveBeenCalledWith(FRESH_REPLAY, undefined)
    expect(dispatched).toContainEqual({
      type: '@games/getGameRecord',
      payload: { replay: FRESH_REPLAY },
    })
    expect(startReplay).toHaveBeenCalledWith({
      path: 'C:/cache/replay-1.rep',
      name: `Replay ${GAME_ID}`,
    })
  })

  test('fails when the refetched game no longer has a replay', async () => {
    mocks.invoke.mockResolvedValue(null)
    mockGameFetch({})

    const { error } = await runWatch()

    expect(error).toBeInstanceOf(Error)
    expect(ensureReplayCached).not.toHaveBeenCalled()
    expect(startReplay).not.toHaveBeenCalled()
  })

  test('records a watch view when the replay is cached', async () => {
    mocks.invoke.mockResolvedValue('C:/cache/replay-1.rep')

    await runWatch()

    expect(viewFetches()).toHaveLength(1)
    expect(viewFetches()[0][1]).toMatchObject({ method: 'POST' })
    expect(String(viewFetches()[0][1]?.body)).toBe('kind=watch')
  })

  test('records a watch view when the replay has to be downloaded', async () => {
    mocks.invoke.mockResolvedValue(null)
    mockGameFetch({ replay: FRESH_REPLAY })
    vi.mocked(ensureReplayCached).mockResolvedValue('C:/cache/replay-1.rep')

    await runWatch()

    expect(viewFetches()).toHaveLength(1)
  })

  test('still watches when recording the view fails', async () => {
    mocks.invoke.mockResolvedValue('C:/cache/replay-1.rep')
    vi.mocked(fetchJson).mockRejectedValue(new Error('offline'))

    const { error } = await runWatch()

    expect(error).toBeUndefined()
    expect(startReplay).toHaveBeenCalled()
  })
})
