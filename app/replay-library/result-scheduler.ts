import { getErrorStack } from '../../common/errors'
import { ReplayPlayerResult, ReplayResults } from '../../common/replays-library'
import type { ReplayLibraryLogger } from './replay-watcher'
import type { ResultResponse } from './worker/messages'

/** How long results are collected before they're reported, so a fast run doesn't report each one. */
const REPORT_INTERVAL_MS = 200

/**
 * How many times in a row the reader may break down before it's left alone until the app's next
 * run. It would otherwise be restarted for every replay if it can't work at all.
 */
const MAX_CONSECUTIVE_BREAKDOWNS = 5

/** How many of the replays most recently asked for are kept ahead of the rest. */
const MAX_WANTED = 100

/** A replay whose result is still to be worked out, and the contents it was indexed with. */
export interface PendingReplay {
  id: number
  path: string
  contentHash: string | null
  fileSize: number | null
}

/** The part of the replay index this works from. */
export interface ResultStore {
  /** The replays whose results are to be worked out from their files, newest first. */
  getReplaysPendingResults(): PendingReplay[]
  /** Saves a replay's results, unless its contents have changed. Returns whether it did. */
  setPlayerResults(replay: PendingReplay, playerResults: ReplayPlayerResult[]): boolean
}

/**
 * Works out one replay's results, one at a time. Rejects if it was closed or broke down before it
 * had an answer.
 */
export interface ResultReader {
  read(replayPath: string, play: boolean): Promise<ResultResponse>
  close(): void
}

/**
 * Works out the results of the index's replays in the background, each just once. Every replay is
 * first read for a result it shows by itself, which takes milliseconds, and the ones that don't are
 * played once those are done, which can take seconds each. Replays asked for (the ones on screen) go
 * ahead of the rest.
 */
export class ResultScheduler {
  private pending = new Map<number, PendingReplay>()
  /** Ids in the order to work through them; ones no longer in `pending` are skipped. */
  private toRead: number[] = []
  private toPlay: number[] = []
  /**
   * The replays most recently asked for, latest first. Includes ones not in `pending`, which they
   * may yet join: a ShieldBattery game's replay does once the server has no results for it.
   */
  private wanted: number[] = []

  private readonly needsPlaying = new Set<number>()
  /** Replays that couldn't be looked at, left alone until the app's next run. */
  private readonly skipped = new Set<number>()

  private running = false
  private stale = false
  /** Whether the reader was closed on the replay being worked on. */
  private abandoned = false
  private consecutiveBreakdowns = 0
  private unreported: ReplayResults[] = []
  private reportTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly store: ResultStore,
    private readonly reader: ResultReader,
    private readonly logger: ReplayLibraryLogger,
    private readonly onResults: (results: ReplayResults[]) => void,
    private paused = false,
  ) {}

  /** Picks up replays added to (or changed in) the index since. */
  refresh(): void {
    this.stale = true
    this.start()
  }

  /** Puts replays ahead of all others (including ones put there before), in the given order. */
  prioritize(replayIds: ReadonlyArray<number>): void {
    this.wanted = [...new Set([...replayIds, ...this.wanted])].slice(0, MAX_WANTED)
    this.start()
  }

  /** Stops working while paused, abandoning a replay that's being worked on. */
  setPaused(paused: boolean): void {
    if (this.paused === paused) {
      return
    }
    this.paused = paused
    if (paused) {
      this.abandoned = true
      this.reader.close()
    } else {
      this.start()
    }
  }

  private start(): void {
    if (this.running || this.paused || this.consecutiveBreakdowns >= MAX_CONSECUTIVE_BREAKDOWNS) {
      return
    }
    this.running = true
    this.run()
      .catch(err => {
        this.logger.error(`Error working out replay results: ${getErrorStack(err)}`)
      })
      .finally(() => {
        this.running = false
        // Frees the memory playing games took, which never shrinks by itself
        this.reader.close()
        if (this.stale) {
          this.start()
        }
      })
  }

  private async run(): Promise<void> {
    while (!this.paused && this.consecutiveBreakdowns < MAX_CONSECUTIVE_BREAKDOWNS) {
      if (this.stale) {
        this.stale = false
        this.loadPending()
      }
      const replay = this.takeNext()
      if (!replay) {
        return
      }
      await this.work(replay)
    }
  }

  private loadPending(): void {
    const replays = this.store.getReplaysPendingResults().filter(r => !this.skipped.has(r.id))
    this.pending = new Map(replays.map(r => [r.id, r]))
    const ids = [...this.pending.keys()]
    this.toRead = ids.filter(id => !this.needsPlaying.has(id))
    this.toPlay = ids.filter(id => this.needsPlaying.has(id))
  }

  private takeNext(): PendingReplay | undefined {
    const wanted = this.wanted.filter(id => this.pending.has(id))
    const wantedId = wanted.find(id => !this.needsPlaying.has(id)) ?? wanted[0]
    if (wantedId !== undefined) {
      return this.pending.get(wantedId)
    }

    for (const queue of [this.toRead, this.toPlay]) {
      while (queue.length > 0) {
        const id = queue.shift()!
        // A replay that was wanted may have moved on from the queue it's listed in
        if (this.pending.has(id) && (queue === this.toPlay || !this.needsPlaying.has(id))) {
          return this.pending.get(id)
        }
      }
    }
    return undefined
  }

  private async work(replay: PendingReplay): Promise<void> {
    const play = this.needsPlaying.has(replay.id)
    let response: ResultResponse
    this.abandoned = false
    try {
      response = await this.reader.read(replay.path, play)
    } catch (err) {
      if (this.abandoned) {
        this.stale = true
        return
      }
      // This says more about the reader than about the replay, so no result is saved for it
      this.logger.error(
        `Replay result worker broke down on '${replay.path}': ${getErrorStack(err)}`,
      )
      this.consecutiveBreakdowns += 1
      this.skip(replay)
      return
    }
    this.consecutiveBreakdowns = 0

    switch (response.type) {
      case 'needsPlaying':
        this.needsPlaying.add(replay.id)
        this.toPlay.push(replay.id)
        return
      case 'unreadable':
        // Likely deleted, which the folder watcher will notice
        this.logger.verbose(`Couldn't read '${replay.path}' for its result: ${response.error}`)
        this.skip(replay)
        return
      case 'failed':
        this.logger.warning(`Couldn't work out who won '${replay.path}': ${response.error}`)
        this.save(replay, [])
        return
      case 'result':
        this.save(replay, response.playerResults)
        return
      default:
        response satisfies never
    }
  }

  private skip(replay: PendingReplay): void {
    this.skipped.add(replay.id)
    this.pending.delete(replay.id)
  }

  private save(replay: PendingReplay, playerResults: ReplayPlayerResult[]): void {
    this.pending.delete(replay.id)
    this.needsPlaying.delete(replay.id)
    if (!this.store.setPlayerResults(replay, playerResults)) {
      // The file changed in the meantime, so the result may be of what it held before
      this.stale = true
      return
    }
    this.unreported.push({ replayId: replay.id, playerResults })
    this.reportTimer ??= setTimeout(() => {
      this.reportTimer = undefined
      const results = this.unreported
      this.unreported = []
      this.onResults(results)
    }, REPORT_INTERVAL_MS)
  }
}
