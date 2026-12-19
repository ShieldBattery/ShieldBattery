import { useEffect, useState } from 'react'
import ReactDOM from 'react-dom'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { Link, useParams } from 'wouter'
import { GameSource } from '../../../common/games/configuration'
import { GameType, isTeamType } from '../../../common/games/game-type'
import { GameRecordJson } from '../../../common/games/games'
import {
  GameClientResult,
  GamePlayerStats,
  LocalGamePlayerResult,
  ReconciledResult,
  ReportedPlayerStats,
} from '../../../common/games/results'
import { LeagueJson, makeLeagueId } from '../../../common/leagues/leagues'
import { makeSbMapId } from '../../../common/maps'
import {
  getAllDivisionsWithBounds,
  getDivisionContext,
  isSoloType,
  makeSeasonId,
  MatchmakingDivision,
  MatchmakingSeasonJson,
  MatchmakingType,
  matchmakingTypeToLabel,
  PublicMatchmakingRatingChangeJson,
} from '../../../common/matchmaking'
import { RaceChar } from '../../../common/races'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { openDialog } from '../../dialogs/action-creators'
import { DialogType } from '../../dialogs/dialog-type'
import { useExternalElement } from '../../dom/use-external-element-ref'
import { getDisputeNotice } from '../../games/game-disputes'
import { GameFeedbackState, GivenGameFeedback } from '../../games/game-feedback'
import { GameStat, getGameStatLabel } from '../../games/game-stats'
import { StatBars, StatPlayerId } from '../../games/stat-bars'
import { FightingSpirit } from '../../maps/devonly/maps-for-testing'
import { CheckBox } from '../../material/check-box'
import { push } from '../../navigation/routing'
import { useAppDispatch } from '../../redux-hooks'
import { labelMedium, TitleMedium } from '../../styles/typography'
import { PostGamePlayer, PostGameState } from '../post-game-atoms'
import { PostGameScreen, PostGameSearchStatus } from '../post-game-screen'
import { PostGameScreenLayer } from '../post-game-screen-overlay'
import { getPostGamePlayerRatings, getPostGameStats } from '../post-game-stats'
import { getPostGameLengthMs, getPostGameOutcome, getPostGameStanding } from '../post-game-view'

const BASE_URL = '/dev/matchmaking/post-game-screen'
const GAME_ID = 'dev-post-game'
const SELF = makeSbUserId(1)

/** Realistic in-game player colours, by player index. */
const PLAYER_COLORS = [
  '#f40404',
  '#0c48cc',
  '#2cb494',
  '#88409c',
  '#f88c14',
  '#703014',
  '#cce0d0',
  '#fcfc38',
]

const SEASON: MatchmakingSeasonJson = {
  id: makeSeasonId(1),
  name: 'Dev Season',
  startDate: Date.now() - 1000 * 60 * 60 * 24 * 7,
  resetMmr: true,
  divisionTableVersion: 2,
}

const LEAGUES: LeagueJson[] = [
  'Arto League',
  'Very Super Long League Name For Ultimate Testing',
  'Early League',
  'Yet Another League',
  'Weekend Cup',
  'Night Owls',
  'Clan Wars',
  'Rookie Ladder',
].map((name, i) => ({
  id: makeLeagueId(`league-${i}`),
  name,
  description: name,
  matchmakingType: MatchmakingType.Match1v1,
  signupsAfter: Date.now() - i * 1000,
  startAt: Date.now() - (8 - i) * 1000,
  endAt: Date.now() + 1000 * 60 * 60 * 24,
}))

/** Units produced, killed and lost, minerals and gas gathered, and APM. */
type StatLine = [number, number, number, number, number, number | null]

interface DevPlayer {
  name: string
  race: RaceChar
  teamId: number
  division?: MatchmakingDivision
  /** The player's MMR going into the game, unless they were in placement matches. */
  rating?: number
  /** The player's numbers at the end of the game. */
  stats: StatLine
  /** What the game process reported for this player. Defaults to the team's outcome. */
  local?: GameClientResult
}

interface Scenario {
  key: string
  label: string
  type: MatchmakingType
  /** The players, the user first. */
  players: DevPlayer[]
  /**
   * The players' numbers as the user's game process reported them, by player, when they differ
   * from their numbers at the end (because the user left early).
   */
  localStats?: StatLine[]
  /** The user's team's outcome in the game process's report, or undefined for no report. */
  localOutcome?: 'win' | 'loss' | 'draw'
  /** The server's results, when the game has them. */
  server?: 'results' | 'disputed' | 'canceled'
  /** The user's team's outcome in the server's results. Defaults to `localOutcome`. */
  serverOutcome?: 'win' | 'loss'
  /** The user's points and lifetime games going into the game. */
  before?: { points: number; lifetimeGames: number }
  /**
   * The user's ladder rank before and after the game. The rank before goes into their pre-game
   * standing, and both come with their standing once the server has a result.
   */
  rank?: { before: number; after: number }
  /** The user's points change from the game, when the server has a result. */
  change?: { pointsChange: number; ratingChange: number; bonusUsedChange?: number }
  leagueCount?: number
  searchStatus?: PostGameSearchStatus
  searchRefused?: boolean
  /** The index of a player whose numbers stay singled out, as if their row were hovered. */
  highlight?: number
  /** How the scenario changes a few seconds after it opens (e.g. the game it was left ending). */
  later?: Partial<Scenario>
}

function toStats([
  unitsProduced,
  unitsKilled,
  unitsLost,
  mineralsGathered,
  gasGathered,
  apm,
]: StatLine): ReportedPlayerStats {
  return {
    unitsProduced,
    unitsKilled,
    unitsLost,
    mineralsGathered,
    gasGathered,
    workerKills: Math.round(unitsKilled / 4),
    workerLosses: Math.round(unitsLost / 4),
    apm,
  }
}

/** The index of `division` among the divisions of `type`. */
function divisionIndex(type: MatchmakingType, division: MatchmakingDivision) {
  return getAllDivisionsWithBounds(
    isSoloType(type),
    getDivisionContext(new Date(), SEASON),
  ).findIndex(d => d[0] === division)
}

/** Points that sit `offset` past the lowest points of the `index`th division. */
function divisionPoints(type: MatchmakingType, index: number, offset: number) {
  const divisions = getAllDivisionsWithBounds(
    isSoloType(type),
    getDivisionContext(new Date(), SEASON),
  )
  return Math.max(0, divisions[index][1]) + offset
}

// A ranked 1v1 puts both players in one team
const ONE_VS_ONE: DevPlayer[] = [
  {
    name: 'nightfall',
    race: 't',
    teamId: 0,
    division: MatchmakingDivision.Gold2,
    rating: 1546,
    stats: [142, 96, 58, 18_450, 6400, 187],
  },
  {
    name: 'Quorra',
    race: 'p',
    teamId: 0,
    division: MatchmakingDivision.Gold3,
    rating: 1547,
    stats: [168, 71, 77, 16_920, 5390, 214],
  },
]

const TWO_VS_TWO: DevPlayer[] = [
  {
    name: 'nightfall',
    race: 't',
    teamId: 0,
    division: MatchmakingDivision.Platinum1,
    rating: 1609,
    stats: [212, 140, 96, 26_100, 8400, 171],
  },
  {
    name: 'odessa',
    race: 'z',
    teamId: 0,
    division: MatchmakingDivision.Unrated,
    stats: [188, 102, 131, 24_300, 7900, 189],
  },
  {
    name: 'Velter',
    race: 'z',
    teamId: 1,
    division: MatchmakingDivision.Platinum2,
    rating: 1716,
    stats: [230, 118, 104, 27_400, 8800, 190],
  },
  {
    name: 'hush',
    race: 'p',
    teamId: 1,
    division: MatchmakingDivision.Gold1,
    rating: 1602,
    stats: [196, 121, 112, 25_200, 8100, 177],
  },
]

/** How far everyone had got when the user left the 2v2 early. */
const TWO_VS_TWO_AT_LEAVING: StatLine[] = [
  [58, 31, 64, 7820, 2150, 164],
  [61, 40, 38, 8010, 2300, 182],
  [66, 35, 44, 8240, 2410, 186],
  [57, 37, 39, 7700, 2200, 171],
]

const THREE_VS_THREE: DevPlayer[] = [
  {
    name: 'nightfall',
    race: 't',
    teamId: 0,
    division: MatchmakingDivision.Platinum1,
    rating: 1609,
    stats: [104, 82, 70, 14_300, 4400, 171],
  },
  {
    name: 'odessa',
    race: 'z',
    teamId: 0,
    division: MatchmakingDivision.Unrated,
    stats: [121, 54, 88, 15_100, 4540, 189],
  },
  {
    name: 'Marrow',
    race: 'p',
    teamId: 0,
    division: MatchmakingDivision.Platinum3,
    rating: 1641,
    stats: [93, 65, 61, 12_500, 3700, 168],
  },
  {
    name: 'Velter',
    race: 'z',
    teamId: 1,
    division: MatchmakingDivision.Platinum2,
    rating: 1716,
    stats: [118, 48, 79, 13_200, 3900, 190],
  },
  {
    name: 'hush',
    race: 'p',
    teamId: 1,
    division: MatchmakingDivision.Gold1,
    rating: 1602,
    stats: [109, 71, 66, 12_870, 4180, 177],
  },
  {
    name: 'QuantumDragoon99',
    race: 'z',
    teamId: 1,
    division: MatchmakingDivision.Platinum1,
    rating: 1763,
    stats: [125, 45, 92, 13_700, 3900, 176],
  },
]

/** The 3v3's players after a long game, with six-digit mineral totals per team. */
const THREE_VS_THREE_LONG: DevPlayer[] = THREE_VS_THREE.map((p, i) => ({
  ...p,
  stats: [
    p.stats[0] * 4,
    p.stats[1] * 4,
    p.stats[2] * 4,
    [36_400, 39_800, 33_100, 37_200, 34_600, 38_900][i],
    [12_300, 13_900, 11_200, 12_700, 11_600, 13_400][i],
    p.stats[5],
  ],
}))

/** A 1v1 whose numbers sit at the ends of what a bar has to show. */
const EXTREMES: DevPlayer[] = [
  { ...ONE_VS_ONE[0], rating: 1546, stats: [0, 100, 0, 5000, 0, null] },
  { ...ONE_VS_ONE[1], rating: 1560, stats: [100, 0, 12, 5000, 0, 412] },
]

const T1 = MatchmakingType.Match1v1
const T2 = MatchmakingType.Match2v2

/** Points that sit `offset` past the lowest points of Champion in `type`. */
function championPoints(type: MatchmakingType, offset: number) {
  return divisionPoints(type, divisionIndex(type, MatchmakingDivision.Champion), offset)
}

/** A 1v1 between two Champions. */
const CHAMPION_1V1: DevPlayer[] = [
  { ...ONE_VS_ONE[0], division: MatchmakingDivision.Champion, rating: 2410 },
  { ...ONE_VS_ONE[1], division: MatchmakingDivision.Champion, rating: 2395 },
]

/** A 1v1 between a Diamond 3 player about to reach Champion and a Champion. */
const DIAMOND_1V1: DevPlayer[] = [
  { ...CHAMPION_1V1[0], division: MatchmakingDivision.Diamond3, rating: 2340 },
  CHAMPION_1V1[1],
]

const SCENARIOS: Scenario[] = [
  {
    key: 'before-result',
    label: '1v1 before the result',
    type: T1,
    players: ONE_VS_ONE,
    localOutcome: 'win',
    before: { points: divisionPoints(T1, 7, 250), lifetimeGames: 40 },
  },
  {
    key: 'after-result',
    label: '1v1 after the result',
    type: T1,
    players: ONE_VS_ONE,
    localOutcome: 'win',
    server: 'results',
    before: { points: divisionPoints(T1, 7, 250), lifetimeGames: 40 },
    change: { pointsChange: 24, ratingChange: 14 },
  },
  {
    key: 'searching',
    label: '1v1 after the result, searching',
    type: T1,
    players: ONE_VS_ONE,
    localOutcome: 'win',
    server: 'results',
    before: { points: divisionPoints(T1, 7, 250), lifetimeGames: 40 },
    change: { pointsChange: 24, ratingChange: 14 },
    searchStatus: { kind: 'searching', startTime: window.performance.now() - 42_000 },
  },
  {
    key: 'promotion',
    label: 'Promotion',
    type: T1,
    players: ONE_VS_ONE,
    localOutcome: 'win',
    server: 'results',
    before: { points: divisionPoints(T1, 9, -10), lifetimeGames: 40 },
    change: { pointsChange: 24, ratingChange: 14 },
  },
  {
    key: 'demotion',
    label: 'Demotion',
    type: T1,
    players: ONE_VS_ONE,
    localOutcome: 'loss',
    server: 'results',
    before: { points: divisionPoints(T1, 9, 6), lifetimeGames: 40 },
    change: { pointsChange: -22, ratingChange: -15 },
  },
  {
    key: 'placement',
    label: 'Placement 3 of 5',
    type: T1,
    players: ONE_VS_ONE,
    localOutcome: 'win',
    server: 'results',
    before: { points: 160, lifetimeGames: 2 },
    change: { pointsChange: 80, ratingChange: 0 },
  },
  {
    key: 'placed',
    label: 'Fifth placement',
    type: T1,
    players: ONE_VS_ONE,
    localOutcome: 'win',
    server: 'results',
    before: { points: divisionPoints(T1, 4, 50), lifetimeGames: 4 },
    change: { pointsChange: 96, ratingChange: 21 },
  },
  {
    key: 'bonus-loss',
    label: 'Bonus-covered loss',
    type: T1,
    players: ONE_VS_ONE,
    localOutcome: 'loss',
    server: 'results',
    before: { points: divisionPoints(T1, 7, 250), lifetimeGames: 40 },
    change: { pointsChange: 0, ratingChange: -15, bonusUsedChange: 14 },
  },
  {
    key: 'league',
    label: 'League game',
    type: T1,
    players: ONE_VS_ONE,
    localOutcome: 'win',
    server: 'results',
    before: { points: divisionPoints(T1, 7, 250), lifetimeGames: 40 },
    change: { pointsChange: 24, ratingChange: 14 },
    leagueCount: 8,
  },
  {
    key: 'disputed',
    label: 'Disputed',
    type: T1,
    players: ONE_VS_ONE,
    localOutcome: 'win',
    server: 'disputed',
    before: { points: divisionPoints(T1, 7, 250), lifetimeGames: 40 },
  },
  {
    key: 'no-result',
    label: 'No result',
    type: T1,
    players: ONE_VS_ONE,
    before: { points: divisionPoints(T1, 7, 250), lifetimeGames: 40 },
  },
  {
    key: 'extremes',
    label: '1v1 with extreme numbers (0 to 100, 100 to 0, equal, 0 to 0, no APM)',
    type: T1,
    players: EXTREMES,
    localOutcome: 'loss',
    server: 'results',
    before: { points: divisionPoints(T1, 7, 250), lifetimeGames: 40 },
    change: { pointsChange: -22, ratingChange: -14 },
  },
  {
    key: '2v2',
    label: '2v2',
    type: T2,
    players: TWO_VS_TWO,
    localOutcome: 'win',
    server: 'results',
    before: { points: divisionPoints(T2, 9, 144), lifetimeGames: 40 },
    change: { pointsChange: 22, ratingChange: 14 },
  },
  {
    key: 'placement-each-side',
    label: '2v2 with a placement player on each side',
    type: T2,
    players: TWO_VS_TWO.map((p, i) => (i === 3 ? { ...p, rating: undefined } : p)),
    localOutcome: 'loss',
    server: 'results',
    before: { points: divisionPoints(T2, 9, 144), lifetimeGames: 40 },
    change: { pointsChange: -20, ratingChange: -14 },
  },
  {
    key: 'left-early',
    label: '2v2 left early',
    type: T2,
    players: TWO_VS_TWO.map((p, i) =>
      i === 0
        ? { ...p, local: GameClientResult.Defeat }
        : { ...p, local: GameClientResult.Playing },
    ),
    localStats: TWO_VS_TWO_AT_LEAVING,
    localOutcome: 'loss',
    before: { points: divisionPoints(T2, 9, 144), lifetimeGames: 40 },
  },
  {
    key: 'left-early-ends',
    label: '2v2 left early, game ends after 4 seconds',
    type: T2,
    players: TWO_VS_TWO.map((p, i) =>
      i === 0
        ? { ...p, local: GameClientResult.Defeat }
        : { ...p, local: GameClientResult.Playing },
    ),
    localStats: TWO_VS_TWO_AT_LEAVING,
    localOutcome: 'loss',
    before: { points: divisionPoints(T2, 9, 144), lifetimeGames: 40 },
    later: {
      server: 'results',
      serverOutcome: 'win',
      change: { pointsChange: 22, ratingChange: 14 },
    },
  },
  {
    key: 'flipped',
    label: '2v2 flipped to victory',
    type: T2,
    players: TWO_VS_TWO.map((p, i) =>
      i === 0
        ? { ...p, local: GameClientResult.Defeat }
        : { ...p, local: GameClientResult.Playing },
    ),
    localStats: TWO_VS_TWO_AT_LEAVING,
    localOutcome: 'loss',
    server: 'results',
    serverOutcome: 'win',
    before: { points: divisionPoints(T2, 9, 144), lifetimeGames: 40 },
    change: { pointsChange: 22, ratingChange: 14 },
  },
  {
    key: '3v3',
    label: '3v3',
    type: MatchmakingType.Match3v3Hunters,
    players: THREE_VS_THREE,
    localOutcome: 'win',
    server: 'results',
    before: { points: divisionPoints(MatchmakingType.Match3v3Hunters, 9, 330), lifetimeGames: 40 },
    change: { pointsChange: 22, ratingChange: 14 },
  },
  {
    key: '3v3-long',
    label: '3v3 after a long game (six-digit mineral totals)',
    type: MatchmakingType.Match3v3Hunters,
    players: THREE_VS_THREE_LONG,
    localOutcome: 'win',
    server: 'results',
    before: { points: divisionPoints(MatchmakingType.Match3v3Hunters, 9, 330), lifetimeGames: 40 },
    change: { pointsChange: 22, ratingChange: 14 },
  },
  {
    key: '3v3-hover',
    label: '3v3 with a teammate in placement hovered',
    type: MatchmakingType.Match3v3Hunters,
    players: THREE_VS_THREE,
    localOutcome: 'win',
    server: 'results',
    before: { points: divisionPoints(MatchmakingType.Match3v3Hunters, 9, 330), lifetimeGames: 40 },
    change: { pointsChange: 22, ratingChange: 14 },
    highlight: 1,
  },
  {
    key: 'champion-climb',
    label: 'Champion climbs two places (#14 to #12)',
    type: T1,
    players: CHAMPION_1V1,
    localOutcome: 'win',
    server: 'results',
    before: { points: championPoints(T1, 734), lifetimeGames: 60 },
    change: { pointsChange: 48, ratingChange: 21 },
    rank: { before: 14, after: 12 },
  },
  {
    key: 'champion-holds',
    label: 'Champion rank holds (#57)',
    type: T1,
    players: CHAMPION_1V1,
    localOutcome: 'win',
    server: 'results',
    before: { points: championPoints(T1, 432), lifetimeGames: 60 },
    change: { pointsChange: 31, ratingChange: 14 },
    rank: { before: 57, after: 57 },
  },
  {
    key: 'champion-falls',
    label: 'Champion falls three places (#12 to #15)',
    type: T1,
    players: CHAMPION_1V1,
    localOutcome: 'loss',
    server: 'results',
    before: { points: championPoints(T1, 782), lifetimeGames: 60 },
    change: { pointsChange: -44, ratingChange: -19 },
    rank: { before: 12, after: 15 },
  },
  {
    key: 'champion-top-100',
    label: 'Champion enters the top 100 (#103 to #98)',
    type: T1,
    players: CHAMPION_1V1,
    localOutcome: 'win',
    server: 'results',
    before: { points: championPoints(T1, 310), lifetimeGames: 60 },
    change: { pointsChange: 46, ratingChange: 20 },
    rank: { before: 103, after: 98 },
  },
  {
    key: 'champion-first',
    label: 'Champion stays #1',
    type: T1,
    players: CHAMPION_1V1,
    localOutcome: 'win',
    server: 'results',
    before: { points: championPoints(T1, 2173), lifetimeGames: 60 },
    change: { pointsChange: 18, ratingChange: 8 },
    rank: { before: 1, after: 1 },
  },
  {
    key: 'champion-promotion',
    label: 'Promotion from Diamond 3 to Champion (arrives at #158)',
    type: T1,
    players: DIAMOND_1V1,
    localOutcome: 'win',
    server: 'results',
    before: { points: championPoints(T1, -28), lifetimeGames: 60 },
    change: { pointsChange: 48, ratingChange: 21 },
    rank: { before: 170, after: 158 },
  },
  {
    key: 'champion-demotion',
    label: 'Demotion from Champion (#161) to Diamond 3',
    type: T1,
    players: CHAMPION_1V1,
    localOutcome: 'loss',
    server: 'results',
    before: { points: championPoints(T1, 20), lifetimeGames: 60 },
    change: { pointsChange: -44, ratingChange: -19 },
    rank: { before: 161, after: 175 },
  },
  {
    key: 'champion-no-rank',
    label: 'Champion with no known rank',
    type: T1,
    players: CHAMPION_1V1,
    localOutcome: 'win',
    server: 'results',
    before: { points: championPoints(T1, 734), lifetimeGames: 60 },
    change: { pointsChange: 48, ratingChange: 21 },
  },
  {
    key: 'champion-pending',
    label: 'Champion 2v2 left early, result pending (#14)',
    type: T2,
    players: TWO_VS_TWO.map((p, i) =>
      i === 0
        ? { ...p, division: MatchmakingDivision.Champion, local: GameClientResult.Defeat }
        : { ...p, local: GameClientResult.Playing },
    ),
    localStats: TWO_VS_TWO_AT_LEAVING,
    localOutcome: 'loss',
    before: { points: championPoints(T2, 734), lifetimeGames: 60 },
    rank: { before: 14, after: 14 },
  },
  {
    key: 'search-refused',
    label: 'Search refused',
    type: T1,
    players: ONE_VS_ONE,
    localOutcome: 'win',
    server: 'results',
    before: { points: divisionPoints(T1, 7, 250), lifetimeGames: 40 },
    change: { pointsChange: 24, ratingChange: 14 },
    searchRefused: true,
  },
]

function teamResult(outcome: 'win' | 'loss' | 'draw', isOwnTeam: boolean): ReconciledResult {
  if (outcome === 'draw') return 'draw'
  return (outcome === 'win') === isOwnTeam ? 'win' : 'loss'
}

function toClientResult(result: ReconciledResult): GameClientResult {
  switch (result) {
    case 'win':
      return GameClientResult.Victory
    case 'loss':
      return GameClientResult.Defeat
    default:
      return GameClientResult.Playing
  }
}

/** Builds what the screen would know about `scenario`'s game, as the app does it. */
function buildScenario(scenario: Scenario, showColors: boolean) {
  const before = scenario.before
  const selfInPlacement = !!before && before.lifetimeGames < 5
  const players: PostGamePlayer[] = scenario.players.map((p, i) => ({
    userId: makeSbUserId(i + 1),
    name: p.name,
    race: p.race,
    teamId: p.teamId,
    division: p.division,
    rating: i === 0 && selfInPlacement ? undefined : p.rating,
  }))
  const gameType = isSoloType(scenario.type) ? GameType.OneVsOne : GameType.TopVsBottom
  const selfTeam = scenario.players[0].teamId
  const isAlly = (p: DevPlayer, i: number) =>
    i === 0 || (isTeamType(gameType) && p.teamId === selfTeam)
  const gameLengthMs = 14 * 60_000 + 32_000

  const localResults: Record<string, LocalGamePlayerResult> = {}
  const playerColors: Record<string, string> = {}
  if (showColors) {
    scenario.players.forEach((_, i) => {
      playerColors[String(makeSbUserId(i + 1))] = PLAYER_COLORS[i % PLAYER_COLORS.length]
    })
  }
  if (scenario.localOutcome) {
    scenario.players.forEach((p, i) => {
      const stats = toStats(scenario.localStats?.[i] ?? p.stats)
      localResults[String(makeSbUserId(i + 1))] = {
        result: p.local ?? toClientResult(teamResult(scenario.localOutcome!, isAlly(p, i))),
        race: p.race === 'r' ? 'p' : p.race,
        apm: stats.apm ?? 0,
        stats,
      }
    })
  }

  const finalOutcome = scenario.serverOutcome ?? scenario.localOutcome ?? 'draw'

  const game: GameRecordJson | undefined = scenario.server
    ? {
        id: GAME_ID,
        startTime: Date.now() - gameLengthMs,
        mapId: makeSbMapId('dev-map'),
        config: {
          gameSource: GameSource.Matchmaking,
          gameSourceExtra: { type: MatchmakingType.Match1v1 },
          gameType,
          gameSubType: 0,
          teams: [],
        },
        disputable: scenario.server === 'disputed',
        disputeRequested: false,
        disputeReviewed: false,
        gameLength: scenario.server === 'canceled' ? null : gameLengthMs + 312_000,
        results:
          scenario.server === 'canceled'
            ? null
            : scenario.players.map((p, i) => [
                makeSbUserId(i + 1),
                {
                  result: teamResult(finalOutcome, isAlly(p, i)),
                  race: p.race === 'r' ? 'p' : p.race,
                  apm: 180,
                },
              ]),
        selectedMatchup: null,
        assignedMatchup: null,
        canceledAt: scenario.server === 'canceled' ? Date.now() : null,
        manuallyResolved: false,
      }
    : undefined

  const storedStats = new Map<SbUserId, GamePlayerStats>()
  if (game?.results) {
    scenario.players.forEach((p, i) => {
      storedStats.set(makeSbUserId(i + 1), {
        ...toStats(p.stats),
        version: 1,
        time: gameLengthMs,
      })
    })
  }

  const change: PublicMatchmakingRatingChangeJson | undefined =
    scenario.change && before
      ? {
          userId: SELF,
          matchmakingType: scenario.type,
          gameId: GAME_ID,
          changeDate: Date.now(),
          outcome: scenario.change.ratingChange < 0 ? 'loss' : 'win',
          rating:
            before.lifetimeGames + 1 < 5
              ? 0
              : (players[0].rating ?? 1500) + scenario.change.ratingChange,
          ratingChange: before.lifetimeGames + 1 < 5 ? 0 : scenario.change.ratingChange,
          points: before.points + scenario.change.pointsChange,
          pointsChange: scenario.change.pointsChange,
          bonusUsed: scenario.change.bonusUsedChange ?? 0,
          bonusUsedChange: scenario.change.bonusUsedChange ?? 0,
          lifetimeGames: before.lifetimeGames + 1,
        }
      : undefined

  const mmrChanges = new Map<SbUserId, PublicMatchmakingRatingChangeJson>()
  if (change) {
    mmrChanges.set(SELF, change)
    players.slice(1).forEach((p, i) => {
      const won = teamResult(finalOutcome, isAlly(scenario.players[i + 1], i + 1)) === 'win'
      const ratingChange = won ? 14 : -14
      mmrChanges.set(p.userId, {
        ...change,
        userId: p.userId,
        outcome: won ? 'win' : 'loss',
        rating: p.rating === undefined ? 0 : p.rating + ratingChange,
        ratingChange: p.rating === undefined ? 0 : ratingChange,
        lifetimeGames: p.rating === undefined ? 3 : 40,
      })
    })
  }

  const leagues = LEAGUES.slice(0, scenario.leagueCount ?? 0)
  const postGame: PostGameState = {
    gameId: GAME_ID,
    gameType,
    matchmakingType: scenario.type,
    mapName: 'Fighting Spirit',
    mapImageUrl: FightingSpirit.image1024Url,
    selfId: SELF,
    players,
    preGameStanding: before
      ? {
          ...before,
          season: SEASON,
          ...(scenario.rank ? { rank: scenario.rank.before } : {}),
        }
      : undefined,
    localResult: scenario.localOutcome
      ? {
          gameId: GAME_ID,
          results: localResults,
          timeMs: gameLengthMs - 284_000,
          playerColors,
        }
      : undefined,
    viewerStanding: change
      ? {
          leagueChanges: leagues.map((l, i) => ({
            userId: SELF,
            leagueId: l.id,
            gameId: GAME_ID,
            changeDate: Date.now(),
            outcome: 'win',
            points: 100 + i * 10,
            pointsChange: 12 - i * 3,
          })),
          leagues,
          season: SEASON,
          ...(scenario.rank ? { ladderRank: scenario.rank } : {}),
        }
      : undefined,
    exitedNormally: true,
    revealPlayed: false,
    statsRevealPlayed: false,
  }

  return { postGame, game, change, storedStats, mmrChanges }
}

const ListRoot = styled.div`
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
`

function ScenarioScreen({ scenario, showColors }: { scenario: Scenario; showColors: boolean }) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const portalElem = useExternalElement()
  const [initial] = useState(() => buildScenario(scenario, showColors))
  const [later] = useState(() =>
    scenario.later ? buildScenario({ ...scenario, ...scenario.later }, showColors) : undefined,
  )
  const [hasChanged, setHasChanged] = useState(false)
  const { postGame, game, change, storedStats, mmrChanges } = hasChanged && later ? later : initial
  const [revealPlayed, setRevealPlayed] = useState(false)
  const [statsRevealPlayed, setStatsRevealPlayed] = useState(false)

  useEffect(() => {
    if (!later) {
      return undefined
    }
    const timer = setTimeout(() => setHasChanged(true), 4000)
    return () => clearTimeout(timer)
  }, [later])
  const [openedAt] = useState(() => new Date())
  const [searchStatus, setSearchStatus] = useState<PostGameSearchStatus>(
    scenario.searchStatus ?? { kind: 'idle' },
  )
  const [given, setGiven] = useState<ReadonlyMap<SbUserId, GivenGameFeedback>>(new Map())

  const outcome = getPostGameOutcome(postGame, game)
  const standing = getPostGameStanding({
    postGame,
    outcome,
    hasServerResult: !!game?.results,
    mmrChange: change,
    season: SEASON,
    at: openedAt,
  })
  const stats = getPostGameStats({
    postGame,
    outcome,
    storedStats,
    ratings: getPostGamePlayerRatings(postGame, mmrChanges),
  })
  const others = postGame.players.filter(p => p.userId !== SELF).map(p => p.userId)
  const feedback: GameFeedbackState = {
    candidates: game?.results && !game.disputable ? others.filter(id => !given.has(id)) : [],
    commendAvailability: () => ({ kind: 'available' }),
    givenFeedback: userId => given.get(userId),
    commend: userId => setGiven(prev => new Map(prev).set(userId, 'commend')),
  }
  const onClose = () => push(BASE_URL)

  return ReactDOM.createPortal(
    <PostGameScreenLayer onClose={onClose}>
      <PostGameScreen
        postGame={{ ...postGame, revealPlayed, statsRevealPlayed }}
        outcome={outcome}
        standing={standing}
        gameLengthMs={getPostGameLengthMs(postGame, game)}
        disputeNotice={outcome === 'disputed' && game ? getDisputeNotice(game, t) : undefined}
        canRequestReview={outcome === 'disputed'}
        isRequestingReview={false}
        hasReplay={scenario.server !== undefined}
        feedback={feedback}
        stats={stats}
        pinnedHighlightId={
          scenario.highlight !== undefined ? makeSbUserId(scenario.highlight + 1) : undefined
        }
        searchStatus={searchStatus}
        searchCaption={[T1, MatchmakingType.Match2v2Bgh]
          .map(type => matchmakingTypeToLabel(type, t))
          .join(' · ')}
        onClose={onClose}
        onSearchAgain={() => {
          if (scenario.searchRefused) {
            dispatch(
              openDialog({
                type: DialogType.EmailVerification,
                initData: { requiredForMatchmaking: true },
              }),
            )
          } else {
            setSearchStatus({ kind: 'searching', startTime: window.performance.now() })
          }
        }}
        onCancelSearch={() => setSearchStatus({ kind: 'idle' })}
        onReadyUp={() => setSearchStatus({ kind: 'found', accepted: true })}
        onWatchReplay={() => {}}
        onFullDetails={() => {}}
        onReport={userId => setGiven(prev => new Map(prev).set(userId, 'report'))}
        onRequestReview={() => {}}
        onReportBug={() => dispatch(openDialog({ type: DialogType.BugReport }))}
        onRevealPlayed={() => setRevealPlayed(true)}
        onStatsRevealPlayed={() => setStatsRevealPlayed(true)}
      />
    </PostGameScreenLayer>,
    portalElem,
  )
}

const FFA_KEY = 'free-for-all-bars'

const FFA_PLAYERS: ReadonlyArray<{ id: StatPlayerId; name: string; stats: StatLine }> = [
  { id: 1, name: 'TheLastOverlord7', stats: [131, 96, 41, 18_420, 5210, 214] },
  { id: 2, name: 'nightfall', stats: [102, 71, 66, 13_180, 3890, 186] },
  { id: 3, name: 'Quorra', stats: [88, 44, 59, 11_760, 2840, 157] },
  { id: 4, name: 'ArbiterOfFate', stats: [94, 52, 72, 12_240, 4320, 171] },
  { id: 5, name: 'Velter', stats: [79, 31, 68, 10_320, 2210, 203] },
  { id: 6, name: 'odessa', stats: [65, 22, 61, 8940, 3180, 148] },
  { id: 7, name: 'kimchi_drop', stats: [58, 17, 54, 8120, 1760, 122] },
  { id: 8, name: 'QuantumDragoon99', stats: [36, 9, 47, 5480, 1320, 96] },
]

const FFA_STATS: ReadonlyArray<Exclude<GameStat, 'mmr'>> = [
  'unitsProduced',
  'unitsKilled',
  'unitsLost',
  'mineralsGathered',
  'gasGathered',
  'apm',
]

const FfaCard = styled.div`
  width: min(704px, 100%);
  padding: 24px;

  display: flex;
  flex-direction: column;
  gap: 16px;

  background-color: var(--theme-container-low);
  border-radius: 8px;
`

const FfaChips = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
`

const FfaChip = styled.span<{ $highlighted: boolean }>`
  ${labelMedium};
  padding: 2px 6px;
  border-radius: 4px;
  background-color: ${props =>
    props.$highlighted ? 'rgb(from var(--theme-on-surface) r g b / 0.08)' : 'transparent'};

  &:focus-visible {
    outline: 2px solid var(--theme-primary);
    outline-offset: -2px;
  }
`

/**
 * The free-for-all stat bars, which no matchmaking mode uses: a segment per player, with the
 * viewer's value beside each bar until another player's name is hovered or focused.
 */
function FreeForAllBarsDemo() {
  const { t } = useTranslation()
  const [highlighted, setHighlighted] = useState<StatPlayerId>()
  const [revealPlayed, setRevealPlayed] = useState(false)
  const rows = FFA_STATS.map((stat, statIndex) => ({
    key: stat,
    label: getGameStatLabel(stat, t),
    combine: 'sum' as const,
    values: new Map(FFA_PLAYERS.map(p => [p.id, p.stats[statIndex]])),
  }))

  return (
    <FfaCard>
      <FfaChips>
        {FFA_PLAYERS.map(p => (
          <FfaChip
            key={p.id}
            $highlighted={p.id === highlighted}
            tabIndex={0}
            onPointerEnter={() => setHighlighted(p.id)}
            onPointerLeave={() => setHighlighted(undefined)}
            onFocus={() => setHighlighted(p.id)}
            onBlur={() => setHighlighted(undefined)}>
            {p.name}
          </FfaChip>
        ))}
      </FfaChips>
      <StatBars
        variant='freeForAll'
        players={FFA_PLAYERS}
        viewer={2}
        rows={rows}
        highlightedPlayer={highlighted}
        revealPlayed={revealPlayed}
        onRevealPlayed={() => setRevealPlayed(true)}
      />
    </FfaCard>
  )
}

/**
 * Shows the real post-game screen, in its real layer, for each scenario it has to handle. The
 * scenario's state is built here instead of coming from a game.
 */
export function PostGameScreenTest() {
  const params = useParams<{ scenario?: string }>()
  const scenario = SCENARIOS.find(s => s.key === params.scenario)
  const [showColors, setShowColors] = useState(true)

  return (
    <ListRoot>
      <TitleMedium>Post-game screen scenarios</TitleMedium>
      <CheckBox
        label='Game reports player colours'
        checked={showColors}
        onChange={() => setShowColors(!showColors)}
      />
      {SCENARIOS.map(s => (
        <Link key={s.key} href={`${BASE_URL}/${s.key}`}>
          {s.label}
        </Link>
      ))}
      <Link href={`${BASE_URL}/${FFA_KEY}`}>Free-for-all stat bars (8 players)</Link>
      {scenario ? (
        <ScenarioScreen
          key={`${scenario.key}-${showColors}`}
          scenario={scenario}
          showColors={showColors}
        />
      ) : null}
      {params.scenario === FFA_KEY ? <FreeForAllBarsDemo /> : null}
    </ListRoot>
  )
}
