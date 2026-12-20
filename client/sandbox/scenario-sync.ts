import {
  LocalScenarioRefusal,
  PendingScenarioUpload,
  QueuedScenarioAttempt,
  ScenarioCacheMeta,
  ScenarioCacheResult,
  ScenarioUploaded,
  ScenarioUploadRefused,
} from '../../common/sandbox/local-scenarios'
import { SandboxScenarioReadResult, scenarioChallengeHash } from '../../common/sandbox/scenario'
import {
  GetScenarioContentResponse,
  PostScenarioAttemptRequest,
  PostScenarioAttemptResponse,
  ScenarioErrorCode,
  UploadScenarioResponse,
} from '../../common/sandbox/scenario-api'
import { SbUserId } from '../../common/users/sb-user-id'
import { isFetchError } from '../network/fetch-errors'

/** The scenarios folder of the app, as the sync uses it (see the `sandboxScenario*` IPC calls). */
export interface ScenarioSyncLocal {
  pendingUploads(userId: SbUserId): Promise<PendingScenarioUpload[]>
  read(id: string): Promise<SandboxScenarioReadResult>
  uploaded(id: string, uploaded: ScenarioUploaded): Promise<void>
  uploadRefused(id: string, refused: ScenarioUploadRefused): Promise<void>
  reassign(id: string): Promise<string>
  remove(id: string): Promise<void>
  cache(
    scenario: unknown,
    meta: ScenarioCacheMeta,
    options?: { replace?: boolean },
  ): Promise<ScenarioCacheResult>
  pendingAttempts(userId: SbUserId): Promise<QueuedScenarioAttempt[]>
  attemptsSent(ids: string[]): Promise<void>
}

/** The server's scenario API, as the sync uses it. Failures throw `FetchError`s. */
export interface ScenarioSyncServer {
  /** Uploads a scenario file (`PUT /scenarios/:id`). */
  upload(id: string, content: string, fromGameId?: string): Promise<UploadScenarioResponse>
  /** The content of the version of the scenario the caller plays (`GET /scenarios/:id/content`). */
  content(id: string): Promise<GetScenarioContentResponse>
  postAttempt(id: string, request: PostScenarioAttemptRequest): Promise<PostScenarioAttemptResponse>
}

export interface ScenarioSyncLogger {
  verbose(message: string): void
  warning(message: string): void
}

/** Thrown when the server can't be reached or can't answer now, for the sync to be tried later. */
export class ScenarioSyncInterrupted extends Error {
  constructor(cause: unknown) {
    super(`The scenario sync was interrupted: ${String((cause as any)?.message ?? cause)}`, {
      cause,
    })
    this.name = 'ScenarioSyncInterrupted'
  }
}

/** What one run of the sync did. */
export interface ScenarioSyncReport {
  uploaded: string[]
  refused: string[]
  /** Scenario files moved to a new id, as `[old, new]`. */
  reassigned: Array<[string, string]>
  /** Scenarios deleted on the server, and so from this computer. */
  removed: string[]
  /** Scenarios whose file was replaced by the server's newer content. */
  replaced: string[]
  /** Uploads left for a later session (their map isn't on the server). */
  skipped: string[]
  attemptsSent: number
  attemptsDropped: number
}

/**
 * What a failed request means for the sync: try again later (the server couldn't be reached or
 * answered with trouble of its own), or the server's answer, which stands.
 */
function answerOf(err: unknown): { code?: string; status: number } | undefined {
  if (!isFetchError(err)) {
    return undefined
  }
  const { status } = err
  if (status >= 500 || status === 401 || status === 408 || status === 429) {
    return undefined
  }
  return { code: err.code, status }
}

function refusalOf(answer: { code?: string; status: number }): LocalScenarioRefusal {
  switch (answer.code) {
    case ScenarioErrorCode.InvalidScenario:
    case ScenarioErrorCode.NewerFormat:
    case ScenarioErrorCode.TooLarge:
      return answer.code
    default:
      return answer.status === 413 ? ScenarioErrorCode.TooLarge : 'other'
  }
}

/** The key of an upload left for a later session: the file as it was when it was refused. */
function skipKey(upload: PendingScenarioUpload): string {
  return `${upload.id}@${upload.updatedAt}#${upload.edits}`
}

/**
 * Brings the server up to date with the scenarios folder for the account `userId`: uploads every
 * scenario of the account whose content the server doesn't have (claiming unclaimed files first),
 * then sends the attempts it made, in order.
 *
 * What the server answers decides what becomes of a file: a newer version on the server
 * (`outOfDate`) replaces it, one deleted there is deleted here, and one the server knows as another
 * account's moves to a new id of its own and is uploaded as that. Files the server refuses as they
 * are (not a valid scenario, too large) wait until they change; those whose map the server doesn't
 * have wait for a later session, kept in `skipped`. An attempt the server refuses is dropped.
 *
 * Throws {@link ScenarioSyncInterrupted} when the server can't be reached or answers with trouble
 * of its own; what was done before then is kept, and the rest is tried again on the next run.
 */
export async function syncScenarios(
  userId: SbUserId,
  local: ScenarioSyncLocal,
  server: ScenarioSyncServer,
  log: ScenarioSyncLogger,
  skipped: Set<string>,
): Promise<ScenarioSyncReport> {
  const report: ScenarioSyncReport = {
    uploaded: [],
    refused: [],
    reassigned: [],
    removed: [],
    replaced: [],
    skipped: [],
    attemptsSent: 0,
    attemptsDropped: 0,
  }

  // A file moved to a new id is uploaded in a second pass, under that id.
  for (let pass = 0; pass < 2; pass++) {
    let reassigned = false
    for (const pending of await local.pendingUploads(userId)) {
      if (skipped.has(skipKey(pending))) {
        continue
      }
      reassigned =
        (await uploadOne(userId, pending, local, server, log, skipped, report)) || reassigned
    }
    if (!reassigned) {
      break
    }
  }

  const attempts = await local.pendingAttempts(userId)
  const done: string[] = []
  try {
    for (const attempt of attempts) {
      try {
        await server.postAttempt(attempt.scenarioId, attempt.request)
        report.attemptsSent++
      } catch (err) {
        const answer = answerOf(err)
        if (!answer) {
          throw new ScenarioSyncInterrupted(err)
        }
        log.warning(
          `Dropping an attempt at sandbox scenario ${attempt.scenarioId} the server refused: ` +
            `${answer.code ?? answer.status}`,
        )
        report.attemptsDropped++
      }
      done.push(attempt.id)
    }
  } finally {
    if (done.length) {
      await local.attemptsSent(done)
    }
  }

  return report
}

/** Uploads one scenario file. Resolves to whether it was moved to a new id, to upload again. */
async function uploadOne(
  userId: SbUserId,
  pending: PendingScenarioUpload,
  local: ScenarioSyncLocal,
  server: ScenarioSyncServer,
  log: ScenarioSyncLogger,
  skipped: Set<string>,
  report: ScenarioSyncReport,
): Promise<boolean> {
  const { id, edits } = pending
  const read = await local.read(id)
  if (!read.ok) {
    await local.uploadRefused(id, {
      userId,
      updatedAt: pending.updatedAt,
      edits,
      reason: 'unreadable',
    })
    report.refused.push(id)
    return false
  }
  const { scenario } = read
  try {
    const response = await server.upload(id, JSON.stringify(scenario), pending.fromGameId)
    await local.uploaded(id, {
      userId,
      updatedAt: scenario.updatedAt,
      edits,
      version: response.scenario.version,
      challengeHash: scenarioChallengeHash(scenario),
    })
    report.uploaded.push(id)
    return false
  } catch (err) {
    const answer = answerOf(err)
    if (!answer) {
      throw new ScenarioSyncInterrupted(err)
    }
    switch (answer.code) {
      case ScenarioErrorCode.OutOfDate: {
        log.verbose(`The server has a newer version of sandbox scenario ${id}; replacing the file`)
        const content = await fetchOrInterrupt(() => server.content(id))
        await local.cache(
          content.scenario,
          { authorId: userId, version: content.version, challengeHash: content.challengeHash },
          { replace: true },
        )
        report.replaced.push(id)
        return false
      }
      case ScenarioErrorCode.Deleted:
        log.verbose(`Sandbox scenario ${id} was deleted on the server; deleting the file`)
        await local.remove(id)
        report.removed.push(id)
        return false
      case ScenarioErrorCode.NotAuthor: {
        const newId = await local.reassign(id)
        report.reassigned.push([id, newId])
        return true
      }
      case ScenarioErrorCode.MapNotFound:
        log.warning(`The server doesn't have the map of sandbox scenario ${id}; trying it later`)
        skipped.add(skipKey(pending))
        report.skipped.push(id)
        return false
      default:
        await local.uploadRefused(id, {
          userId,
          updatedAt: scenario.updatedAt,
          edits,
          reason: refusalOf(answer),
        })
        report.refused.push(id)
        return false
    }
  }
}

async function fetchOrInterrupt<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request()
  } catch (err) {
    throw new ScenarioSyncInterrupted(err)
  }
}

/** How long a sync waits to be tried again after each interrupted run in a row, in ms. */
export const SYNC_RETRY_DELAYS_MS: ReadonlyArray<number> = [
  15_000,
  30_000,
  60_000,
  2 * 60_000,
  5 * 60_000,
  10 * 60_000,
]

/**
 * Runs the scenario sync for the logged in account whenever it is asked to, one run at a time: a
 * request during a run makes one more run after it. A run that fails is tried again after a delay
 * that grows with each failure in a row. Nothing runs while no account is set.
 */
export class ScenarioSyncRunner {
  private userId: SbUserId | undefined
  private running = false
  private again = false
  private failures = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  /** Uploads left for a later session, for the account set. */
  private skipped = new Set<string>()

  constructor(
    private readonly sync: (userId: SbUserId, skipped: Set<string>) => Promise<unknown>,
    private readonly log: ScenarioSyncLogger & { error(message: string): void },
  ) {}

  /** Starts syncing for `userId` (logged in, or connected again), and syncs at once. */
  start(userId: SbUserId) {
    if (userId !== this.userId) {
      this.skipped = new Set()
    }
    this.userId = userId
    this.failures = 0
    this.clearRetry()
    this.request()
  }

  /** Stops syncing until the next {@link start}; a run in progress finishes. */
  stop() {
    this.userId = undefined
    this.again = false
    this.clearRetry()
  }

  /** Asks for a run: at once if none is running, else right after the one that is. */
  request() {
    if (this.userId === undefined) {
      return
    }
    if (this.running) {
      this.again = true
      return
    }
    this.clearRetry()
    this.loop().catch(err => this.log.error(`Scenario sync loop failed: ${err?.stack ?? err}`))
  }

  private clearRetry() {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
  }

  private async loop() {
    this.running = true
    try {
      do {
        this.again = false
        const userId = this.userId
        if (userId === undefined) {
          return
        }
        try {
          await this.sync(userId, this.skipped)
          this.failures = 0
        } catch (err: any) {
          if (err instanceof ScenarioSyncInterrupted) {
            this.log.warning(err.message)
          } else {
            this.log.error(`Scenario sync failed: ${err?.stack ?? err}`)
          }
          if (this.userId === userId && !this.again) {
            const delay =
              SYNC_RETRY_DELAYS_MS[Math.min(this.failures, SYNC_RETRY_DELAYS_MS.length - 1)]
            this.failures++
            this.retryTimer = setTimeout(() => {
              this.retryTimer = undefined
              this.request()
            }, delay)
          }
        }
      } while (this.again && this.userId !== undefined)
    } finally {
      this.running = false
    }
  }
}
