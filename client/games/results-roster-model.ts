import type { TFunction } from 'i18next'
import { ReadonlyDeep } from 'type-fest'
import { GameConfig, GameSource } from '../../common/games/configuration'
import { GameType, isTeamType } from '../../common/games/game-type'
import { GameRecordJson } from '../../common/games/games'
import { getTeamsFromConfig } from '../../common/games/matchups'
import { ReconciledPlayerResult, ReconciledResult } from '../../common/games/results'
import { getTeamNames, MapInfoJson } from '../../common/maps'
import {
  MatchmakingDivision,
  NUM_PLACEMENT_MATCHES,
  PublicMatchmakingRatingChangeJson,
} from '../../common/matchmaking'
import { RaceChar } from '../../common/races'
import { SbUserId } from '../../common/users/sb-user-id'

/** One player in a game's roster on its results page. */
export interface RosterPlayer {
  /** Unique among the game's players (computers have no id of their own). */
  key: string
  /** The player's user, or undefined for a computer. */
  userId?: SbUserId
  /** The player's name. Unused for a computer, which is always shown as one. */
  name: string
  avatarUrl?: string
  /** The race the player played, or picked if none was assigned. */
  race: RaceChar
  /** Whether the player picked Random and was assigned `race` for it. */
  pickedRandom: boolean
  /** The player's result in the game, if it has one to show. */
  result?: ReconciledResult
  ratingChange?: ReadonlyDeep<PublicMatchmakingRatingChangeJson>
  /** The division the player was in going into the game. */
  division?: MatchmakingDivision
}

/**
 * How a game's roster is laid out: two player panels for a one on one, a table per team for a team
 * game, and a single table of players otherwise.
 */
export type RosterLayout = 'oneVsOne' | 'teams' | 'players'

export function getRosterLayout(config: ReadonlyDeep<GameConfig>): RosterLayout {
  if (config.gameType === GameType.OneVsOne) {
    const sides = getTeamsFromConfig(config as GameConfig)
    if (sides?.length === 2 && sides.every(side => side.length === 1)) {
      return 'oneVsOne'
    }
  }
  return isTeamType(config.gameType) ? 'teams' : 'players'
}

/**
 * Which outcome columns a roster shows: the points and MMR change of a ranked game (whose team
 * tables carry the result in their headers instead), each player's result, or nothing, for a game
 * with no outcome to show.
 */
export type RosterColumns = 'ranked' | 'result' | 'none'

/**
 * Returns which outcome columns a game's roster shows. `masked` hides the outcome. A disputed game
 * shows its result column, though without results (see {@link getRosterTeams}).
 */
export function getRosterColumns(
  game: ReadonlyDeep<Pick<GameRecordJson, 'config' | 'results' | 'canceledAt' | 'disputable'>>,
  masked: boolean,
): RosterColumns {
  if (masked || !game.results || game.canceledAt || game.config.resultsExempt) {
    return 'none'
  }
  if (!game.disputable && game.config.gameSource === GameSource.Matchmaking) {
    return 'ranked'
  }
  return 'result'
}

/**
 * Returns the result a team's players share, given the results of its human players: the win,
 * loss or draw every one of them who has a result agrees on. Undefined when they disagree or none
 * of them has one.
 */
export function getTeamResult(
  results: ReadonlyArray<ReconciledResult | undefined>,
): Exclude<ReconciledResult, 'unknown'> | undefined {
  let shared: Exclude<ReconciledResult, 'unknown'> | undefined
  for (const result of results) {
    if (result === undefined || result === 'unknown') {
      continue
    }
    if (shared !== undefined && shared !== result) {
      return undefined
    }
    shared = result
  }
  return shared
}

/**
 * Returns which of their placement matches the game a rating change came from was for its player,
 * counting from 1, or undefined once the player has finished them (their rating is real from the
 * last placement match on).
 */
export function getPlacementMatch(
  change: Readonly<Pick<PublicMatchmakingRatingChangeJson, 'lifetimeGames'>>,
): number | undefined {
  // `lifetimeGames` counts the game the change came from.
  return change.lifetimeGames < NUM_PLACEMENT_MATCHES
    ? Math.max(change.lifetimeGames, 1)
    : undefined
}

/**
 * Returns whether a game's roster has a column for its players' rank badges: only a ranked game
 * whose players' rating changes are known has any badges to show. The rating changes come with the
 * game, so the column never appears after the rest of the roster.
 */
export function hasRankBadgeColumn(
  game: ReadonlyDeep<Pick<GameRecordJson, 'config'>>,
  ratingChanges: ReadonlyMap<SbUserId, unknown> | undefined,
): boolean {
  return game.config.gameSource === GameSource.Matchmaking && !!ratingChanges?.size
}

/** The details of a game's human players that aren't part of its record. */
export interface RosterLookups {
  getUser: (userId: SbUserId) => { name: string; avatarUrl?: string } | undefined
  ratingChanges?: ReadonlyMap<SbUserId, ReadonlyDeep<PublicMatchmakingRatingChangeJson>>
  divisions?: ReadonlyMap<SbUserId, MatchmakingDivision>
}

/**
 * Returns a game's players for its roster, in its config's teams (empty teams included, so each
 * team keeps its position). Results are joined to players by user id, so a result for a user the
 * config doesn't list is dropped. A disputed game's players get no result, since the results
 * didn't stand, but still show the race they were assigned.
 */
export function getRosterTeams(
  game: ReadonlyDeep<Pick<GameRecordJson, 'config' | 'results' | 'canceledAt' | 'disputable'>>,
  { getUser, ratingChanges, divisions }: RosterLookups,
): RosterPlayer[][] {
  const results = new Map<SbUserId, ReadonlyDeep<ReconciledPlayerResult>>(game.results ?? [])
  const isDisputed = game.disputable && !game.canceledAt
  // A canceled game never assigned races, so its players show what they picked.
  const raceAssigned = !game.canceledAt

  return game.config.teams.map((team, teamIndex) =>
    team.map((p, playerIndex): RosterPlayer => {
      if (p.isComputer) {
        return {
          key: `computer-${teamIndex}-${playerIndex}`,
          name: '',
          race: p.race,
          pickedRandom: false,
        }
      }

      const result = results.get(p.id)
      const user = getUser(p.id)
      return {
        key: String(p.id),
        userId: p.id,
        name: user?.name ?? '',
        avatarUrl: user?.avatarUrl,
        race: raceAssigned ? (result?.race ?? p.race) : p.race,
        pickedRandom: raceAssigned && !!result?.race && p.race === 'r',
        result: isDisputed ? undefined : result?.result,
        ratingChange: ratingChanges?.get(p.id),
        division: divisions?.get(p.id),
      }
    }),
  )
}

/** Returns the names of a game's teams, as its type and map name them. */
export function getRosterTeamNames(
  game: ReadonlyDeep<GameRecordJson>,
  map: ReadonlyDeep<MapInfoJson> | undefined,
  t: TFunction,
): string[] {
  const numberedName = (i: number) =>
    t('game.teamName.number', { defaultValue: 'Team {{teamNumber}}', teamNumber: i + 1 })
  if (game.config.gameSource === GameSource.Matchmaking || !map) {
    return game.config.teams.map((_, i) => numberedName(i))
  }

  const names = getTeamNames(
    {
      gameType: game.config.gameType,
      gameSubType: game.config.gameSubType,
      umsForces: map.mapData.umsForces,
    },
    t,
  )
  return game.config.teams.map((_, i) => names[i] ?? numberedName(i))
}
