import { SbUserId } from '../users/sb-user-id'
import { SandboxScenarioSummary } from './scenario'
import { PostScenarioAttemptRequest, ScenarioErrorCode } from './scenario-api'

/**
 * Where the scenario file on this computer came from: saved here by a game (`local`), written from
 * the server as a cache (`server`), or neither known, for a file saved before scenarios were kept
 * on accounts or put in the folder by hand (`unclaimed`). An unclaimed file is claimed by the
 * account that syncs next, as one of its own.
 */
export type LocalScenarioSource = 'local' | 'server' | 'unclaimed'

/** What this computer knows of a scenario file's place on the server. */
export interface LocalScenarioSync {
  source: LocalScenarioSource
  /** The account whose scenario it is. Unset for an unclaimed file. */
  authorId?: SbUserId
  /** The server's version of the content the server last had of it, once it has had any. */
  version?: number
  /** Whether the file holds changes of its author's that the server doesn't have yet. */
  pending: boolean
  /** Why the server refused the file as it is, if it did. */
  refused?: LocalScenarioRefusal
}

/** A scenario on this computer, as the app lists it, with what it knows of its place on the server. */
export type LocalScenarioSummary = SandboxScenarioSummary & { sync: LocalScenarioSync }

/**
 * Why the server refused an upload of a scenario file, for refusals that stand until the file
 * changes: its content isn't a scenario the server takes, it can't be read on this computer, or
 * its id is another account's scenario on the server (`notAuthor`: the file stays on this computer
 * only, and is moved to an id of its own once that scenario is opened from the server, or with
 * `sandboxScenarioReassign`).
 */
export type LocalScenarioRefusal =
  | ScenarioErrorCode.NotAuthor
  | ScenarioErrorCode.InvalidScenario
  | ScenarioErrorCode.NewerFormat
  | ScenarioErrorCode.TooLarge
  | 'unreadable'
  | 'other'

/** A scenario file of an account whose content the server doesn't have yet. */
export interface PendingScenarioUpload {
  id: string
  /** The `updatedAt` of the file when it was listed. */
  updatedAt: string
  /** Counts the changes made in the app since its last upload that leave `updatedAt` as it was. */
  edits: number
  /**
   * The ShieldBattery game its position was taken from, to be credited when the server first gets
   * it.
   */
  fromGameId?: string
}

/** What the server made of an upload of a scenario file. */
export interface ScenarioUploaded {
  /** The account that uploaded it. */
  userId: SbUserId
  /** The `updatedAt` of the content uploaded. */
  updatedAt: string
  /** The `edits` of the {@link PendingScenarioUpload} it was uploaded for. */
  edits: number
  /** The version the server keeps the content as. */
  version: number
  /** The {@link scenarioChallengeHash} of the content uploaded. */
  challengeHash: string
}

/** A refusal of an upload, which stands until the file changes. */
export interface ScenarioUploadRefused {
  userId: SbUserId
  /** The `updatedAt` of the content refused. */
  updatedAt: string
  /** The `edits` of the {@link PendingScenarioUpload} it was refused for. */
  edits: number
  reason: LocalScenarioRefusal
}

/** What the server told of a scenario whose content is written to this computer as a cache. */
export interface ScenarioCacheMeta {
  authorId: SbUserId
  /** The server's version of the content. */
  version: number
  /** The server's challenge hash of the content. */
  challengeHash: string
  /** The game the scenario's position was taken from, credited wherever it is shown. */
  fromGameId?: string
}

/**
 * How writing a server scenario to this computer went: `written` (or already there), or
 * `keptLocal` where the file there holds changes its author made on this computer that the server
 * doesn't have yet, which are uploaded rather than written over.
 */
export type ScenarioCacheResult = 'written' | 'keptLocal'

/** An attempt at a scenario waiting to be sent to the server as progress of the account. */
export interface QueuedScenarioAttempt {
  /** Names the queued attempt, to take it out of the queue once sent. */
  id: string
  scenarioId: string
  request: PostScenarioAttemptRequest
}
