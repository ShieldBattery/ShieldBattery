import { beforeEach, describe, expect, test, vi } from 'vitest'
import { GetGameResponse } from '../../common/games/games'
import { ReplayChat } from '../../common/replays'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { fetchJson } from '../network/fetch'
import { ensureReplayCached, startReplay } from '../replays/action-creators'
import { loadGameChatTranscript, watchGameReplay } from './action-creators'
import { ChatTranscriptReplay, LoadedChatTranscript } from './chat-transcript'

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

function runWatch(): Promise<{ dispatched: unknown[]; error: unknown }> {
  const dispatched: unknown[] = []
  return new Promise(resolve => {
    watchGameReplay(HELD_REPLAY, GAME_ID, {
      onSuccess: () => resolve({ dispatched, error: undefined }),
      onError: error => resolve({ dispatched, error }),
    })(action => {
      dispatched.push(action)
      return action
    }, vi.fn())
  })
}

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

describe('client/games/action-creators/loadGameChatTranscript', () => {
  const REPLAYS: ChatTranscriptReplay[] = [1, 2, 3].map(id => ({
    id: `replay-${id}`,
    uploadedByUserId: makeSbUserId(id),
    url: `https://example.org/${id}`,
    hash: 'abc',
    frames: 5000,
  }))
  const CHAT: ReplayChat = {
    frames: 5000,
    players: [{ slotId: 0, name: 'p1', isObserver: false, userId: makeSbUserId(1) }],
    messages: [{ frame: 100, senderSlot: 0, text: 'gl hf' }],
    leaves: [],
  }

  function runLoad(
    replays: ChatTranscriptReplay[],
  ): Promise<{ loaded?: LoadedChatTranscript; error?: Error }> {
    return new Promise(resolve => {
      loadGameChatTranscript(
        replays.map(r => [r.uploadedByUserId]),
        replays,
        { onSuccess: loaded => resolve({ loaded }), onError: error => resolve({ error }) },
      )(vi.fn(), vi.fn())
    })
  }

  beforeEach(() => {
    mocks.invoke.mockReset()
    mocks.invoke.mockResolvedValue(CHAT)
    vi.mocked(ensureReplayCached).mockReset()
    vi.mocked(ensureReplayCached).mockImplementation(async ({ id }) => `C:/cache/${id}.rep`)
  })

  test('reads every replay', async () => {
    const { loaded } = await runLoad(REPLAYS)

    expect(loaded?.readReplays).toEqual(REPLAYS)
    expect(loaded?.unreadableReplays).toEqual([])
  })

  test("skips the replays that can't be downloaded or parsed", async () => {
    vi.mocked(ensureReplayCached).mockImplementation(async ({ id }) => {
      if (id === 'replay-1') {
        throw new Error('Failed to download replay: 404')
      }
      return `C:/cache/${id}.rep`
    })
    mocks.invoke.mockImplementation(async (_name: string, path: string) => {
      if (path.includes('replay-3')) {
        throw new Error('Not a replay')
      }
      return CHAT
    })

    const { loaded } = await runLoad(REPLAYS)

    expect(loaded?.readReplays).toEqual([REPLAYS[1]])
    expect(loaded?.unreadableReplays).toEqual([REPLAYS[0], REPLAYS[2]])
    expect(loaded?.transcript.lines).toMatchObject([{ kind: 'chat', text: 'gl hf' }])
  })

  test('fails if no replay can be read', async () => {
    mocks.invoke.mockRejectedValue(new Error('Not a replay'))

    const { loaded, error } = await runLoad(REPLAYS)

    expect(loaded).toBeUndefined()
    expect(error).toBeInstanceOf(Error)
  })

  test('loads an empty transcript for a game without replays', async () => {
    const { loaded } = await runLoad([])

    expect(loaded?.transcript.lines).toEqual([])
    expect(loaded?.unreadableReplays).toEqual([])
  })
})
