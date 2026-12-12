import { useState } from 'react'
import ReactDOM from 'react-dom'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { Link, useParams } from 'wouter'
import { GameSource } from '../../../common/games/configuration'
import { GameType, isTeamType } from '../../../common/games/game-type'
import { GameRecordJson } from '../../../common/games/games'
import {
  GameClientPlayerResult,
  GameClientResult,
  ReconciledResult,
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
import { push } from '../../navigation/routing'
import { makePublicAssetUrl } from '../../network/server-url'
import { useAppDispatch } from '../../redux-hooks'
import { TitleMedium } from '../../styles/typography'
import { PostGamePlayer, PostGameState } from '../post-game-atoms'
import { PostGameScreen, PostGameSearchStatus } from '../post-game-screen'
import { PostGameScreenLayer } from '../post-game-screen-overlay'
import { getPostGameLengthMs, getPostGameOutcome, getPostGameStanding } from '../post-game-view'

const BASE_URL = '/dev/matchmaking/post-game-screen'
const GAME_ID = 'dev-post-game'
const SELF = makeSbUserId(1)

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

interface DevPlayer {
  name: string
  race: RaceChar
  teamId: number
  division?: MatchmakingDivision
  /** What the game process reported for this player. Defaults to the team's outcome. */
  local?: GameClientResult
}

interface Scenario {
  key: string
  label: string
  type: MatchmakingType
  /** The players, the user first. */
  players: DevPlayer[]
  /** The user's team's outcome in the game process's report, or undefined for no report. */
  localOutcome?: 'win' | 'loss' | 'draw'
  /** The server's results, when the game has them. */
  server?: 'results' | 'disputed' | 'canceled'
  /** The user's team's outcome in the server's results. Defaults to `localOutcome`. */
  serverOutcome?: 'win' | 'loss'
  /** The user's points and lifetime games going into the game. */
  before?: { points: number; lifetimeGames: number }
  /** The user's points change from the game, when the server has a result. */
  change?: { pointsChange: number; ratingChange: number; bonusUsedChange?: number }
  leagueCount?: number
  searchStatus?: PostGameSearchStatus
  searchRefused?: boolean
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
  { name: 'nightfall', race: 't', teamId: 0, division: MatchmakingDivision.Gold2 },
  { name: 'Quorra', race: 'p', teamId: 0, division: MatchmakingDivision.Gold3 },
]

const TWO_VS_TWO: DevPlayer[] = [
  { name: 'nightfall', race: 't', teamId: 0, division: MatchmakingDivision.Platinum1 },
  { name: 'odessa', race: 'z', teamId: 0, division: MatchmakingDivision.Unrated },
  { name: 'Velter', race: 'z', teamId: 1, division: MatchmakingDivision.Platinum2 },
  { name: 'hush', race: 'p', teamId: 1, division: MatchmakingDivision.Gold1 },
]

const THREE_VS_THREE: DevPlayer[] = [
  { name: 'nightfall', race: 't', teamId: 0, division: MatchmakingDivision.Platinum1 },
  { name: 'odessa', race: 'z', teamId: 0, division: MatchmakingDivision.Unrated },
  { name: 'Marrow', race: 'p', teamId: 0, division: MatchmakingDivision.Platinum3 },
  { name: 'Velter', race: 'z', teamId: 1, division: MatchmakingDivision.Platinum2 },
  { name: 'hush', race: 'p', teamId: 1, division: MatchmakingDivision.Gold1 },
  { name: 'QuantumDragoon99', race: 'z', teamId: 1, division: MatchmakingDivision.Platinum1 },
]

const T1 = MatchmakingType.Match1v1
const T2 = MatchmakingType.Match2v2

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
    key: 'left-early',
    label: '2v2 left early',
    type: T2,
    players: TWO_VS_TWO.map((p, i) =>
      i === 0
        ? { ...p, local: GameClientResult.Defeat }
        : { ...p, local: GameClientResult.Playing },
    ),
    localOutcome: 'loss',
    before: { points: divisionPoints(T2, 9, 144), lifetimeGames: 40 },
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
function buildScenario(scenario: Scenario) {
  const players: PostGamePlayer[] = scenario.players.map((p, i) => ({
    userId: makeSbUserId(i + 1),
    name: p.name,
    race: p.race,
    teamId: p.teamId,
    division: p.division,
  }))
  const gameType = isSoloType(scenario.type) ? GameType.OneVsOne : GameType.TopVsBottom
  const selfTeam = scenario.players[0].teamId
  const isAlly = (p: DevPlayer, i: number) =>
    i === 0 || (isTeamType(gameType) && p.teamId === selfTeam)
  const gameLengthMs = 14 * 60_000 + 32_000

  const localResults: Record<string, GameClientPlayerResult> = {}
  if (scenario.localOutcome) {
    scenario.players.forEach((p, i) => {
      localResults[String(makeSbUserId(i + 1))] = {
        result: p.local ?? toClientResult(teamResult(scenario.localOutcome!, isAlly(p, i))),
        race: p.race === 'r' ? 'p' : p.race,
        apm: 180,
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

  const before = scenario.before
  const change: PublicMatchmakingRatingChangeJson | undefined =
    scenario.change && before
      ? {
          userId: SELF,
          matchmakingType: scenario.type,
          gameId: GAME_ID,
          changeDate: Date.now(),
          outcome: scenario.change.ratingChange < 0 ? 'loss' : 'win',
          rating: before.lifetimeGames + 1 < 5 ? 0 : 1560,
          ratingChange: before.lifetimeGames + 1 < 5 ? 0 : scenario.change.ratingChange,
          points: before.points + scenario.change.pointsChange,
          pointsChange: scenario.change.pointsChange,
          bonusUsed: scenario.change.bonusUsedChange ?? 0,
          bonusUsedChange: scenario.change.bonusUsedChange ?? 0,
          lifetimeGames: before.lifetimeGames + 1,
        }
      : undefined

  const leagues = LEAGUES.slice(0, scenario.leagueCount ?? 0)
  const postGame: PostGameState = {
    gameId: GAME_ID,
    gameType,
    matchmakingType: scenario.type,
    mapName: 'Fighting Spirit',
    mapImageUrl: makePublicAssetUrl('images/map-placeholder.jpg'),
    selfId: SELF,
    players,
    preGameStanding: before ? { ...before, season: SEASON } : undefined,
    localResult: scenario.localOutcome
      ? { gameId: GAME_ID, results: localResults, timeMs: gameLengthMs - 284_000 }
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
        }
      : undefined,
    exitedNormally: true,
    revealPlayed: false,
  }

  return { postGame, game, change }
}

const ListRoot = styled.div`
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
`

function ScenarioScreen({ scenario }: { scenario: Scenario }) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const portalElem = useExternalElement()
  const [{ postGame, game, change }] = useState(() => buildScenario(scenario))
  const [revealPlayed, setRevealPlayed] = useState(false)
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
        postGame={{ ...postGame, revealPlayed }}
        outcome={outcome}
        standing={standing}
        gameLengthMs={getPostGameLengthMs(postGame, game)}
        disputeNotice={outcome === 'disputed' && game ? getDisputeNotice(game, t) : undefined}
        canRequestReview={outcome === 'disputed'}
        isRequestingReview={false}
        hasReplay={scenario.server !== undefined}
        feedback={feedback}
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
      />
    </PostGameScreenLayer>,
    portalElem,
  )
}

/**
 * Shows the real post-game screen, in its real layer, for each scenario it has to handle. The
 * scenario's state is built here instead of coming from a game.
 */
export function PostGameScreenTest() {
  const params = useParams<{ scenario?: string }>()
  const scenario = SCENARIOS.find(s => s.key === params.scenario)

  return (
    <ListRoot>
      <TitleMedium>Post-game screen scenarios</TitleMedium>
      {SCENARIOS.map(s => (
        <Link key={s.key} href={`${BASE_URL}/${s.key}`}>
          {s.label}
        </Link>
      ))}
      {scenario ? <ScenarioScreen key={scenario.key} scenario={scenario} /> : null}
    </ListRoot>
  )
}
