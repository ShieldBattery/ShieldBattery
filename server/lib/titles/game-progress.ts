import { GameType } from '../../../common/games/game-type'
import { MatchupString } from '../../../common/games/matchups'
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
} from '../../../common/progress'
import { RaceChar } from '../../../common/races'
import { TitleDivision, toTitleDivision } from '../../../common/titles'
import { SbUserId } from '../../../common/users/sb-user-id'
import { getPlayerGameTimeMs } from '../games/player-game-time'
import type { MatchmakingRating } from '../matchmaking/models'
import type { GameUserTimeEvidence } from '../models/games-users'

const MIRROR_MATCHUPS: ReadonlyArray<string> = ['p-p', 't-t', 'z-z']

const RACE_WIN_METRICS: Readonly<Record<RaceChar, ProgressMetric>> = {
  p: 'raceWinsP',
  t: 'raceWinsT',
  z: 'raceWinsZ',
  r: 'raceWinsR',
}

/** What the application of a game's reconciled results means for its players' progress. */
export interface GameResultsForProgress {
  gameId: string
  gameType: GameType
  gameStartTime: Date
  /** The game's reconciled length in milliseconds, which is 0 if it isn't known. */
  gameLengthMs: number
  /** When these results are being applied. */
  appliedAt: Date
  /** The game's assigned matchup, if every player's assigned race is known. */
  assignedMatchup: MatchupString | null | undefined
  /** The matchmaking season the game belongs to (the one its start time falls in). */
  season: Readonly<MatchmakingSeason>
  seasonEnd: Date | undefined
  /**
   * The players whose results count toward progress: every player the results were applied for,
   * or none while the results are disputed (they count once the dispute is resolved).
   */
  players: ReadonlyArray<PlayerResultForProgress>
}

/** What the application of a game's reconciled results did for one of its players. */
export interface PlayerResultForProgress {
  userId: SbUserId
  result: ReconciledResult
  /** Set when the game was added to the player's lifetime win/loss record (`user_stats`). */
  lifetimeRecord?: { selectedRace: RaceChar; result: 'win' | 'loss' }
  /** Set when the game changed the player's matchmaking rating. */
  rated?: {
    matchmakingType: MatchmakingType
    outcome: 'win' | 'loss'
    selectedRace: RaceChar
    points: number
    /** How many rated games the player has played in this mode, including this one. */
    lifetimeGames: number
    changeDate: Date
    /** Whether this was the player's first rated game of the season in this mode. */
    firstGameOfSeason: boolean
    /** Whether this was the player's first rated win of the season in this mode. */
    firstWinOfSeason: boolean
    /**
     * How much higher the opponent was rated than the player before the game (negative if they were
     * rated lower). Only set for a solo mode, and only if both had finished their placement matches.
     */
    opponentRatingGap: number | undefined
  }
  /** How many leagues the game counted as a win in for the player. */
  leagueWins: number
}

/**
 * Returns how long each of a game's players is credited with being in it, in milliseconds of game
 * time, which is 0 where that isn't known. This depends on when the results are being applied and
 * on what the game's record holds at that moment, so the same game can give another answer later.
 *
 * @param timeEvidence what the game's record holds about how long each player was in it
 */
export function getCreditedPlayTimes(
  results: Readonly<GameResultsForProgress>,
  timeEvidence: ReadonlyMap<SbUserId, Readonly<GameUserTimeEvidence>>,
): Map<SbUserId, number> {
  return new Map(
    results.players.map(({ userId }) => {
      const evidence = timeEvidence.get(userId)
      // A length of 0 means the length isn't known. It's still passed as a bound, which leaves the
      // time unknown too (0) when the relay recorded no frame, instead of leaving only the
      // wall-clock bounds, which include loading and however long the results took to be applied.
      const playedMs =
        getPlayerGameTimeMs({
          relayReportFrame: evidence?.relayReportFrame ?? null,
          departureTime: evidence?.departureTime ?? null,
          gameStartTime: results.gameStartTime,
          gameLengthMs: results.gameLengthMs,
          endedBy: results.appliedAt,
        }) ?? 0
      return [userId, playedMs]
    }),
  )
}

/**
 * Returns the progress a game's results give its players.
 *
 * @param playedMsByUser how long each player is credited with being in the game (see
 *   `getCreditedPlayTimes`)
 * @param seasonsPlayed how many matchmaking seasons each player whose `rated.firstGameOfSeason` is
 *   set has played in, counting this game's
 */
export function getGameResultsProgress(
  results: Readonly<GameResultsForProgress>,
  playedMsByUser: ReadonlyMap<SbUserId, number>,
  seasonsPlayed: ReadonlyMap<SbUserId, number>,
): ReadonlyMap<SbUserId, Readonly<ProgressValues>> {
  const progress = new ProgressObservations()
  for (const { userId, result, lifetimeRecord, rated, leagueWins } of results.players) {
    const playedMs = playedMsByUser.get(userId) ?? 0

    if (rated) {
      progress.add(
        userId,
        getRatedGameProgress({
          matchmakingType: rated.matchmakingType,
          outcome: rated.outcome,
          playedMs,
          assignedMatchup: results.assignedMatchup,
          division: getRatedDivision(rated, results.season, results.seasonEnd),
        }),
      )
      if (rated.firstGameOfSeason) {
        // The first rated game of a season in a mode is the only time the number of seasons a
        // player has played in can have changed.
        progress.add(userId, { rankedSeasons: seasonsPlayed.get(userId) ?? 0 })
      }
    }
    if (leagueWins > 0) {
      progress.add(userId, { leagueWins })
    }
    if (lifetimeRecord) {
      progress.add(
        userId,
        getRecordedGameProgress(lifetimeRecord.selectedRace, lifetimeRecord.result),
      )
    }
    progress.add(userId, getGameProgress({ gameType: results.gameType, result, playedMs }))
  }
  return progress.toMap()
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
 * Returns how much higher a player's opponent was rated before a game (see
 * `PlayerResultForProgress`).
 *
 * @param ratings the ratings of everyone in the game, as they were before it
 */
export function getOpponentRatingGap(
  userId: SbUserId,
  matchmakingType: MatchmakingType,
  ratings: ReadonlyArray<Readonly<Pick<MatchmakingRating, 'userId' | 'rating' | 'lifetimeGames'>>>,
): number | undefined {
  if (!isSoloType(matchmakingType) || ratings.some(r => r.lifetimeGames < NUM_PLACEMENT_MATCHES)) {
    return undefined
  }
  const own = ratings.find(r => r.userId === userId)
  const opponent = ratings.find(r => r.userId !== userId)
  return own && opponent ? opponent.rating - own.rating : undefined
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

  const winsMetric = getRankedWinsMetric(matchmakingType)
  if (winsMetric) {
    progress[winsMetric] = 1
  }
  return { ...progress, ...getRatedWinFeats({ matchmakingType, playedMs, assignedMatchup }) }
}

/** Returns the metric that counts a player's rated wins in a matchmaking mode, if one does. */
export function getRankedWinsMetric(
  matchmakingType: MatchmakingType,
): 'rankedWins1v1' | 'rankedWins2v2' | 'rankedWinsBgh' | undefined {
  switch (matchmakingType) {
    case MatchmakingType.Match1v1:
      return 'rankedWins1v1'
    case MatchmakingType.Match2v2:
      return 'rankedWins2v2'
    case MatchmakingType.Match2v2Bgh:
    case MatchmakingType.Match3v3Bgh:
      return 'rankedWinsBgh'
    case MatchmakingType.Match1v1Fastest:
    case MatchmakingType.Match2v2Fastest:
    case MatchmakingType.Match2v2Hunters:
    case MatchmakingType.Match3v3Fastest:
    case MatchmakingType.Match3v3Hunters:
      return undefined
    default:
      matchmakingType satisfies never
      return undefined
  }
}

/**
 * Returns the progress a rated win gives a player for how it was won, in any matchmaking mode, as
 * far as the game's own record shows it (see `getRatedWinRelationFeats` for the rest).
 */
export function getRatedWinFeats({
  matchmakingType,
  playedMs,
  assignedMatchup,
}: {
  matchmakingType: MatchmakingType
  /** How long the player was in the game, which is 0 if it isn't known. */
  playedMs: number
  /** The game's assigned matchup, if every player's assigned race is known. */
  assignedMatchup: MatchupString | null | undefined
}): ProgressValues {
  const progress: ProgressValues = {}
  if (playedMs > LONG_WIN_MIN_MS) {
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

  /**
   * Sets metrics of a user to values that were already counted, replacing what has been collected
   * for them. Unlike an observation, this can set an `increases` metric.
   */
  set(userId: SbUserId, values: Readonly<ProgressValues>): this {
    this.byUser.set(userId, { ...this.byUser.get(userId), ...values })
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
