import { ReadonlyDeep } from 'type-fest'
import { GameRecordJson } from '../../common/games/games'
import { getTeamsFromConfig } from '../../common/games/matchups'
import { GamePlayerStats } from '../../common/games/results'
import { SbUserId } from '../../common/users/sb-user-id'
import { GameStat, GameStatRow } from './game-stats'
import { getRosterLayout, RosterPlayer } from './results-roster-model'

/** A player shown in the stat bars' header. */
export interface StatBarsPlayer {
  id: SbUserId
  name: string
  race: RosterPlayer['race']
}

/** One side of a two-sided comparison. */
export interface StatBarsSide {
  /**
   * The index of the side's team in the game's config, for naming it. Undefined when the side is a
   * single player, which has no team name.
   */
  teamIndex?: number
  players: ReadonlyArray<StatBarsPlayer>
}

/**
 * What the results page's stat bars show: the sides of a two-sided game compared, or every player
 * of any other game for themselves.
 */
export type ResultsStatBars =
  | {
      layout: 'twoSided'
      /** In config order, except that a one on one has the viewer's side first. */
      sides: readonly [StatBarsSide, StatBarsSide]
      /** Whether a side is made up of several players, which makes the header name the teams. */
      hasTeams: boolean
      rows: ReadonlyArray<GameStatRow>
    }
  | {
      layout: 'perPlayer'
      players: ReadonlyArray<StatBarsPlayer>
      /** The logged-in user, if they played in the game. */
      viewer?: SbUserId
      rows: ReadonlyArray<GameStatRow>
    }

function toStatBarsPlayer(player: RosterPlayer, id: SbUserId): StatBarsPlayer {
  return { id, name: player.name, race: player.race }
}

function makeRow(
  stat: GameStat,
  average: boolean,
  players: ReadonlyArray<StatBarsPlayer>,
  stats: ReadonlyMap<SbUserId, ReadonlyDeep<GamePlayerStats>>,
): GameStatRow {
  const values = new Map<SbUserId, number | null>()
  for (const { id } of players) {
    const playerStats = stats.get(id)
    if (playerStats) {
      values.set(id, playerStats[stat as Exclude<GameStat, 'mmr'>])
    }
  }
  return { stat, average, values }
}

/**
 * Works out what the stat bars of a game's results page show, or undefined when they aren't shown:
 * for a game without results, a canceled one, one whose outcome is masked, and one in which any
 * player (a computer included) has no stored numbers, since the totals of a partial roster would
 * mislead. `rosterTeams` are the game's players as the roster shows them, in its config's teams.
 *
 * The sides of a two-sided game are in config order, except that in a one on one, whose roster
 * shows the viewer's own side first, the viewer's side comes first too.
 */
export function getResultsStatBars({
  game,
  masked,
  rosterTeams,
  stats,
  selfId,
}: {
  game: ReadonlyDeep<Pick<GameRecordJson, 'config' | 'results' | 'canceledAt'>>
  masked: boolean
  rosterTeams: ReadonlyArray<ReadonlyArray<RosterPlayer>>
  stats: ReadonlyMap<SbUserId, ReadonlyDeep<GamePlayerStats>> | undefined
  selfId: SbUserId | undefined
}): ResultsStatBars | undefined {
  if (masked || !game.results || game.canceledAt || !stats) {
    return undefined
  }

  const roster = rosterTeams.flat()
  if (!roster.length || roster.some(p => p.userId === undefined || !stats.has(p.userId))) {
    return undefined
  }
  const rosterById = new Map(roster.map(p => [p.userId!, p]))
  const toPlayers = (ids: ReadonlyArray<SbUserId>) =>
    ids.map(id => toStatBarsPlayer(rosterById.get(id)!, id))

  const configSides = getTeamsFromConfig(game.config as Parameters<typeof getTeamsFromConfig>[0])
  if (configSides?.length === 2) {
    const sideIds = configSides.map(side => side.map(p => (p.isComputer ? undefined : p.id)))
    if (sideIds.some(ids => ids.some(id => id === undefined || !rosterById.has(id)))) {
      return undefined
    }
    const hasTeams = configSides.some(side => side.length > 1)
    // `getTeamsFromConfig` only keeps a config's non-empty teams
    const nonEmptyTeams = game.config.teams.flatMap((team, i) => (team.length ? [i] : []))
    const splitFromOneTeam = nonEmptyTeams.length === 1
    const sides = sideIds.map((ids, i): StatBarsSide => ({
      teamIndex: hasTeams && !splitFromOneTeam ? nonEmptyTeams[i] : undefined,
      players: toPlayers(ids as SbUserId[]),
    })) as [StatBarsSide, StatBarsSide]
    // A one on one's roster puts the viewer's own side first, so the bars do as well
    if (
      selfId !== undefined &&
      getRosterLayout(game.config) === 'oneVsOne' &&
      sides[1].players[0].id === selfId
    ) {
      sides.reverse()
    }
    const players = sides.flatMap(side => side.players)
    const averageApm = hasTeams
    return {
      layout: 'twoSided',
      sides,
      hasTeams,
      rows: [
        makeRow('unitsProduced', false, players, stats),
        makeRow('unitsKilled', false, players, stats),
        makeRow('mineralsGathered', false, players, stats),
        makeRow('gasGathered', false, players, stats),
        makeRow('apm', averageApm, players, stats),
      ],
    }
  }

  const players = toPlayers(roster.map(p => p.userId!))
  return {
    layout: 'perPlayer',
    players,
    viewer: selfId !== undefined && rosterById.has(selfId) ? selfId : undefined,
    rows: (
      [
        'unitsProduced',
        'unitsKilled',
        'unitsLost',
        'mineralsGathered',
        'gasGathered',
        'apm',
      ] as const
    ).map(stat => makeRow(stat, false, players, stats)),
  }
}
