import { GameType } from '../../../common/games/game-type'
import { MatchupString } from '../../../common/games/matchups'
import { MS_PER_GAME_FRAME } from '../../../common/games/replay-timestamp'
import { ReconciledResult } from '../../../common/games/results'
import {
  getTotalBonusPool,
  isSoloType,
  MatchmakingSeason,
  MatchmakingType,
  NUM_PLACEMENT_MATCHES,
  pointsToMatchmakingDivision,
} from '../../../common/matchmaking'
import {
  combineProgress,
  LONG_WIN_MIN_MS,
  ProgressMetric,
  ProgressValues,
  QUICK_WIN_MAX_MS,
} from '../../../common/progress'
import { RaceChar } from '../../../common/races'
import { TitleDivision, toTitleDivision } from '../../../common/titles'
import { SbUserId } from '../../../common/users/sb-user-id'

const MIRROR_MATCHUPS: ReadonlyArray<string> = ['p-p', 't-t', 'z-z']

const RACE_WIN_METRICS: Readonly<Record<RaceChar, ProgressMetric>> = {
  p: 'raceWinsP',
  t: 'raceWinsT',
  z: 'raceWinsZ',
  r: 'raceWinsR',
}

/**
 * Returns how long a player was in a game. The relay's frame count when the player's own result
 * report arrived is preferred, because the relay observed it: it covers only the time that player
 * was in the game, and a client can't inflate it. The game's reported length is the fallback for
 * players the relay recorded no report for.
 */
export function getPlayedMs(
  relayReportFrame: number | null | undefined,
  reportedGameLengthMs: number,
): number {
  const ms =
    relayReportFrame !== null && relayReportFrame !== undefined
      ? relayReportFrame * MS_PER_GAME_FRAME
      : reportedGameLengthMs
  return Math.max(0, ms)
}

/** Returns the progress any finished game gives a player, whatever kind of game it was. */
export function getGameProgress({
  gameType,
  result,
  playedMs,
}: {
  gameType: GameType
  result: ReconciledResult
  playedMs: number
}): ProgressValues {
  if (result !== 'win' && result !== 'loss' && result !== 'draw') {
    return {}
  }

  const progress: ProgressValues = {}
  if (playedMs > 0) {
    progress.msPlayed = playedMs
  }
  if (gameType === GameType.UseMapSettings) {
    progress.umsGames = 1
  }
  if (gameType === GameType.FreeForAll && result === 'win') {
    progress.ffaWins = 1
  }
  return progress
}

/**
 * Returns the progress a game gives a player when it counts toward their lifetime win/loss record
 * (`user_stats`), so these metrics stay equal to the totals a profile shows.
 */
export function getRecordedGameProgress(
  selectedRace: RaceChar,
  result: 'win' | 'loss',
): ProgressValues {
  const progress: ProgressValues = { gamesPlayed: 1 }
  if (result === 'win') {
    progress[RACE_WIN_METRICS[selectedRace]] = 1
  }
  return progress
}

/**
 * Returns the division a rating change left a player in, or `undefined` if they're still in their
 * placement matches (during which they're shown as unrated, whatever their points are).
 */
export function getRatedDivision(
  change: {
    matchmakingType: MatchmakingType
    points: number
    /** How many rated games the player has played in this mode, including this one. */
    lifetimeGames: number
    changeDate: Date
  },
  season: Readonly<MatchmakingSeason>,
  seasonEnd: Date | undefined,
): TitleDivision | undefined {
  if (change.lifetimeGames < NUM_PLACEMENT_MATCHES) {
    return undefined
  }

  return toTitleDivision(
    pointsToMatchmakingDivision(isSoloType(change.matchmakingType), change.points, {
      bonusPool: getTotalBonusPool(change.changeDate, season.startDate, seasonEnd),
      tableVersion: season.divisionTableVersion,
    }),
  )
}

/** Returns the progress a rated matchmaking game gives a player. */
export function getRatedGameProgress({
  matchmakingType,
  outcome,
  playedMs,
  assignedMatchup,
  division,
}: {
  matchmakingType: MatchmakingType
  outcome: 'win' | 'loss'
  playedMs: number
  /** The game's assigned matchup, if every player's assigned race is known. */
  assignedMatchup: MatchupString | null | undefined
  /** The division the game left the player in, if they're out of placements. */
  division: TitleDivision | undefined
}): ProgressValues {
  const progress: ProgressValues = {}
  if (division !== undefined) {
    progress.peakDivision = division
  }
  if (outcome !== 'win') {
    return progress
  }

  if (matchmakingType === MatchmakingType.Match1v1) {
    progress.rankedWins1v1 = 1
  } else if (matchmakingType === MatchmakingType.Match2v2) {
    progress.rankedWins2v2 = 1
  } else if (
    matchmakingType === MatchmakingType.Match2v2Bgh ||
    matchmakingType === MatchmakingType.Match3v3Bgh
  ) {
    progress.rankedWinsBgh = 1
  }

  // A length of 0 means the length isn't known, not that the game was over instantly.
  if (playedMs > 0 && playedMs < QUICK_WIN_MAX_MS) {
    progress.rankedQuickWins = 1
  } else if (playedMs > LONG_WIN_MIN_MS) {
    progress.rankedLongWins = 1
  }

  if (
    isSoloType(matchmakingType) &&
    assignedMatchup !== null &&
    assignedMatchup !== undefined &&
    MIRROR_MATCHUPS.includes(assignedMatchup)
  ) {
    progress.rankedMirrorWins = 1
  }

  return progress
}

/**
 * Collects observations of users' progress, combining the ones for the same user by each metric's
 * kind.
 */
export class ProgressObservations {
  private byUser = new Map<SbUserId, ProgressValues>()

  add(userId: SbUserId, observed: Readonly<ProgressValues>): this {
    const current = this.byUser.get(userId) ?? {}
    this.byUser.set(userId, { ...current, ...combineProgress(current, observed) })
    return this
  }

  get size(): number {
    return this.byUser.size
  }

  /** Removes and returns everything collected so far. */
  take(): Map<SbUserId, ProgressValues> {
    const taken = this.byUser
    this.byUser = new Map()
    return taken
  }

  toMap(): ReadonlyMap<SbUserId, Readonly<ProgressValues>> {
    return this.byUser
  }
}
