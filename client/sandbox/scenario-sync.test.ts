import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { PendingScenarioUpload, QueuedScenarioAttempt } from '../../common/sandbox/local-scenarios'
import { SandboxScenario, scenarioChallengeHash } from '../../common/sandbox/scenario'
import { PostScenarioAttemptRequest, ScenarioErrorCode } from '../../common/sandbox/scenario-api'
import sample from '../../common/sandbox/scenario-sample.json'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { FetchError, FetchNetworkError } from '../network/fetch-errors'
import {
  ScenarioSyncInterrupted,
  ScenarioSyncLocal,
  ScenarioSyncRunner,
  ScenarioSyncServer,
  SYNC_RETRY_DELAYS_MS,
  syncScenarios,
} from './scenario-sync'

const USER = makeSbUserId(10)
const ID = sample.id
const OTHER_ID = '1f8e2c71-5d3a-4b9e-8c1f-2a6b7d9e4f11'
const GAME_ID = '0189797a-7797-7f74-ac6c-f9a02cf0c609'

const log = { verbose: () => {}, warning: () => {}, error: () => {} }

function scenario(overrides: Partial<SandboxScenario> = {}): SandboxScenario {
  return { ...(JSON.parse(JSON.stringify(sample)) as SandboxScenario), ...overrides }
}

function fetchError(status: number, body?: object): FetchError {
  const text = body ? JSON.stringify(body) : ''
  return new FetchError(new Response(text, { status }), text)
}

function networkError(): FetchNetworkError {
  return new FetchNetworkError(new TypeError('Failed to fetch'))
}

function pending(overrides: Partial<PendingScenarioUpload> = {}): PendingScenarioUpload {
  return { id: ID, updatedAt: sample.updatedAt, edits: 0, ...overrides }
}

function queued(id: string, version = 1): QueuedScenarioAttempt {
  return {
    id,
    scenarioId: ID,
    request: { version, challengeHash: 'abc', passed: true, playedAt: 1000 },
  }
}

/** A scenarios folder holding `files`, which answers what is pending as it is set up to. */
function fakeLocal(files: Record<string, SandboxScenario> = { [ID]: scenario() }) {
  let uploads: PendingScenarioUpload[] = []
  let attempts: QueuedScenarioAttempt[] = []
  const local = {
    pendingUploads: vi.fn(async () => uploads),
    read: vi.fn(async (id: string) =>
      files[id]
        ? ({ ok: true, scenario: files[id] } as const)
        : ({ ok: false, reason: 'gone' } as const),
    ),
    uploaded: vi.fn(async () => {
      uploads = []
    }),
    uploadRefused: vi.fn(async () => {
      uploads = []
    }),
    reassign: vi.fn(async (id: string) => {
      files[OTHER_ID] = { ...files[id], id: OTHER_ID }
      delete files[id]
      uploads = [pending({ id: OTHER_ID })]
      return OTHER_ID
    }),
    remove: vi.fn(async () => {
      uploads = []
    }),
    cache: vi.fn(async () => {
      uploads = []
      return 'written' as const
    }),
    pendingAttempts: vi.fn(async () => attempts),
    attemptsSent: vi.fn(async () => {}),
  } satisfies ScenarioSyncLocal
  return {
    local,
    setUploads: (u: PendingScenarioUpload[]) => {
      uploads = u
    },
    setAttempts: (a: QueuedScenarioAttempt[]) => {
      attempts = a
    },
  }
}

function fakeServer() {
  return {
    upload: vi.fn(async (id: string) => ({
      scenario: { id, version: 2 } as any,
      created: true,
      newVersion: true,
    })),
    content: vi.fn(async (id: string) => ({
      version: 7,
      challengeHash: 'def',
      scenario: scenario({ id, name: 'From the server' }),
    })),
    postAttempt: vi.fn(async (_id: string, _request: PostScenarioAttemptRequest) => ({}) as any),
  } satisfies ScenarioSyncServer
}

describe('client/sandbox/scenario-sync', () => {
  test('uploads each pending scenario and records the version the server keeps it as', async () => {
    const { local, setUploads } = fakeLocal()
    setUploads([pending({ edits: 2 })])
    const server = fakeServer()
    const report = await syncScenarios(USER, local, server, log, new Set())

    expect(server.upload).toHaveBeenCalledWith(ID, JSON.stringify(scenario()), undefined)
    expect(local.uploaded).toHaveBeenCalledWith(ID, {
      userId: USER,
      updatedAt: sample.updatedAt,
      edits: 2,
      version: 2,
      challengeHash: scenarioChallengeHash(scenario()),
    })
    expect(report.uploaded).toEqual([ID])
  })

  test('the first upload of a practise cut carries the game to credit', async () => {
    const { local, setUploads } = fakeLocal()
    setUploads([pending({ fromGameId: GAME_ID })])
    const server = fakeServer()
    await syncScenarios(USER, local, server, log, new Set())
    expect(server.upload).toHaveBeenCalledWith(ID, expect.any(String), GAME_ID)
  })

  test('offline, nothing is recorded and the sync is interrupted to be tried later', async () => {
    const { local, setUploads } = fakeLocal()
    setUploads([pending()])
    const server = fakeServer()
    server.upload.mockRejectedValue(networkError())
    await expect(syncScenarios(USER, local, server, log, new Set())).rejects.toBeInstanceOf(
      ScenarioSyncInterrupted,
    )
    expect(local.uploaded).not.toHaveBeenCalled()
    expect(local.uploadRefused).not.toHaveBeenCalled()
    expect(local.pendingAttempts).not.toHaveBeenCalled()
  })

  test.each([500, 503, 401, 429])('a %d from the server interrupts the sync', async status => {
    const { local, setUploads } = fakeLocal()
    setUploads([pending()])
    const server = fakeServer()
    server.upload.mockRejectedValue(fetchError(status))
    await expect(syncScenarios(USER, local, server, log, new Set())).rejects.toBeInstanceOf(
      ScenarioSyncInterrupted,
    )
    expect(local.uploadRefused).not.toHaveBeenCalled()
  })

  test('a newer version on the server replaces the file', async () => {
    const { local, setUploads } = fakeLocal()
    setUploads([pending()])
    const server = fakeServer()
    server.upload.mockRejectedValue(fetchError(409, { code: ScenarioErrorCode.OutOfDate }))
    const report = await syncScenarios(USER, local, server, log, new Set())
    expect(server.content).toHaveBeenCalledWith(ID)
    expect(local.cache).toHaveBeenCalledWith(
      expect.objectContaining({ id: ID, name: 'From the server' }),
      { authorId: USER, version: 7, challengeHash: 'def' },
      { replace: true },
    )
    expect(report.replaced).toEqual([ID])
  })

  test('a scenario deleted on the server is deleted from this computer', async () => {
    const { local, setUploads } = fakeLocal()
    setUploads([pending()])
    const server = fakeServer()
    server.upload.mockRejectedValue(fetchError(410, { code: ScenarioErrorCode.Deleted }))
    await syncScenarios(USER, local, server, log, new Set())
    expect(local.remove).toHaveBeenCalledWith(ID)
  })

  test("a file whose id is another account's moves to a new id and is uploaded as that", async () => {
    const { local, setUploads } = fakeLocal()
    setUploads([pending()])
    const server = fakeServer()
    server.upload.mockRejectedValueOnce(fetchError(403, { code: ScenarioErrorCode.NotAuthor }))
    const report = await syncScenarios(USER, local, server, log, new Set())
    expect(local.reassign).toHaveBeenCalledWith(ID)
    expect(server.upload).toHaveBeenLastCalledWith(OTHER_ID, expect.any(String), undefined)
    expect(report.reassigned).toEqual([[ID, OTHER_ID]])
    expect(report.uploaded).toEqual([OTHER_ID])
  })

  test('a file whose map the server lacks waits for a later session', async () => {
    const { local, setUploads } = fakeLocal()
    setUploads([pending()])
    const server = fakeServer()
    server.upload.mockRejectedValue(fetchError(400, { code: ScenarioErrorCode.MapNotFound }))
    const skipped = new Set<string>()
    const report = await syncScenarios(USER, local, server, log, skipped)
    expect(report.skipped).toEqual([ID])
    expect(local.uploadRefused).not.toHaveBeenCalled()

    // Still pending, but not tried again in this session until the file changes.
    setUploads([pending()])
    server.upload.mockClear()
    await syncScenarios(USER, local, server, log, skipped)
    expect(server.upload).not.toHaveBeenCalled()
    setUploads([pending({ updatedAt: '2031-01-01T00:00:00.000Z' })])
    await syncScenarios(USER, local, server, log, skipped)
    expect(server.upload).toHaveBeenCalledOnce()
  })

  test.each([
    [400, ScenarioErrorCode.InvalidScenario, ScenarioErrorCode.InvalidScenario],
    [400, ScenarioErrorCode.NewerFormat, ScenarioErrorCode.NewerFormat],
    [413, undefined, ScenarioErrorCode.TooLarge],
    [400, undefined, 'other'],
  ])('a %d %s is a refusal that stands until the file changes', async (status, code, reason) => {
    const { local, setUploads } = fakeLocal()
    setUploads([pending({ edits: 1 })])
    const server = fakeServer()
    server.upload.mockRejectedValue(fetchError(status, code ? { code } : undefined))
    const report = await syncScenarios(USER, local, server, log, new Set())
    expect(local.uploadRefused).toHaveBeenCalledWith(ID, {
      userId: USER,
      updatedAt: sample.updatedAt,
      edits: 1,
      reason,
    })
    expect(report.refused).toEqual([ID])
  })

  test('a file that can no longer be read is refused without an upload', async () => {
    const { local, setUploads } = fakeLocal({})
    setUploads([pending()])
    const server = fakeServer()
    await syncScenarios(USER, local, server, log, new Set())
    expect(server.upload).not.toHaveBeenCalled()
    expect(local.uploadRefused).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ reason: 'unreadable' }),
    )
  })

  test('attempts are sent in order after the uploads, and taken out of the queue', async () => {
    const { local, setUploads, setAttempts } = fakeLocal()
    setUploads([pending()])
    setAttempts([queued('a'), queued('b', 2)])
    const server = fakeServer()
    const order: string[] = []
    server.upload.mockImplementation(async id => {
      order.push('upload')
      return { scenario: { id, version: 2 } as any, created: true, newVersion: true }
    })
    server.postAttempt.mockImplementation(async (_id, request) => {
      order.push(`attempt ${request.version}`)
      return {} as any
    })
    const report = await syncScenarios(USER, local, server, log, new Set())
    expect(order).toEqual(['upload', 'attempt 1', 'attempt 2'])
    expect(local.attemptsSent).toHaveBeenCalledWith(['a', 'b'])
    expect(report.attemptsSent).toBe(2)
  })

  test("an attempt the server refuses is dropped, and one it can't take now stays queued", async () => {
    const { local, setAttempts } = fakeLocal()
    setAttempts([queued('a'), queued('b'), queued('c')])
    const server = fakeServer()
    server.postAttempt
      .mockRejectedValueOnce(fetchError(409, { code: ScenarioErrorCode.ChallengeMismatch }))
      .mockResolvedValueOnce({} as any)
      .mockRejectedValueOnce(networkError())
    await expect(syncScenarios(USER, local, server, log, new Set())).rejects.toBeInstanceOf(
      ScenarioSyncInterrupted,
    )
    expect(local.attemptsSent).toHaveBeenCalledWith(['a', 'b'])
  })
})

describe('client/sandbox/scenario-sync ScenarioSyncRunner', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('runs at once when started, and not before', async () => {
    const sync = vi.fn(async () => {})
    const runner = new ScenarioSyncRunner(sync, log)
    runner.request()
    expect(sync).not.toHaveBeenCalled()
    runner.start(USER)
    await vi.runAllTimersAsync()
    expect(sync).toHaveBeenCalledExactlyOnceWith(USER, expect.any(Set))
  })

  test('requests during a run make one more run after it', async () => {
    let finish!: () => void
    const sync = vi.fn(
      () =>
        new Promise<void>(resolve => {
          finish = resolve
        }),
    )
    const runner = new ScenarioSyncRunner(sync, log)
    runner.start(USER)
    runner.request()
    runner.request()
    expect(sync).toHaveBeenCalledOnce()
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(sync).toHaveBeenCalledTimes(2)
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(sync).toHaveBeenCalledTimes(2)
  })

  test('an interrupted run is tried again later, waiting longer after each failure', async () => {
    const sync = vi.fn(async (): Promise<void> => {
      throw new ScenarioSyncInterrupted(networkError())
    })
    const runner = new ScenarioSyncRunner(sync, log)
    runner.start(USER)
    await vi.advanceTimersByTimeAsync(0)
    expect(sync).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(SYNC_RETRY_DELAYS_MS[0] - 1)
    expect(sync).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sync).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(SYNC_RETRY_DELAYS_MS[1])
    expect(sync).toHaveBeenCalledTimes(3)

    // Going offline stops the retries; connecting again syncs at once.
    runner.stop()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(sync).toHaveBeenCalledTimes(3)
    sync.mockResolvedValue(undefined)
    runner.start(USER)
    await vi.advanceTimersByTimeAsync(0)
    expect(sync).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(sync).toHaveBeenCalledTimes(4)
  })

  test('uploads skipped for a session are forgotten when another account starts', async () => {
    const sets: Array<Set<string>> = []
    const sync = vi.fn(async (_userId: unknown, skipped: Set<string>) => {
      skipped.add('x')
      sets.push(skipped)
    })
    const runner = new ScenarioSyncRunner(sync, log)
    runner.start(USER)
    await vi.advanceTimersByTimeAsync(0)
    runner.start(USER)
    await vi.advanceTimersByTimeAsync(0)
    runner.start(makeSbUserId(11))
    await vi.advanceTimersByTimeAsync(0)
    expect(sets[0]).toBe(sets[1])
    expect(sets[2]).not.toBe(sets[0])
    expect(sync).toHaveBeenLastCalledWith(11, expect.any(Set))
  })
})
