import { useState } from 'react'
import styled from 'styled-components'
import { Link, useParams } from 'wouter'
import { GameConfigPlayer, GameSource } from '../../../common/games/configuration'
import { GameType } from '../../../common/games/game-type'
import { GameRecordJson } from '../../../common/games/games'
import { ReconciledPlayerResult } from '../../../common/games/results'
import {
  MatchmakingDivision,
  MatchmakingType,
  PublicMatchmakingRatingChangeJson,
} from '../../../common/matchmaking'
import { RaceChar } from '../../../common/races'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { CheckBox } from '../../material/check-box'
import { bodyMedium, TitleMedium } from '../../styles/typography'
import { GameFeedbackState, GivenGameFeedback } from '../game-feedback'
import { ResultsRoster } from '../results-roster'
import {
  getRosterColumns,
  getRosterLayout,
  getRosterTeams,
  hasRankBadgeColumn,
} from '../results-roster-model'

const BASE_URL = '/dev/games/results-roster'
/** The names a custom top vs bottom game's teams get. */
const CUSTOM_TEAM_NAMES = ['Top', 'Bottom']
/** When a blocked commend becomes available again. */
const COMMEND_BLOCKED_UNTIL = new Date(Date.now() + 3 * 60 * 60 * 1000)
const SELF = makeSbUserId(1)

/**
 * The width the roster gets beside the map on the results page, in the app's smallest window and in
 * a large one.
 */
const ROSTER_WIDTHS = [
  { label: '1024 × 640 window', width: 630 },
  { label: '1440 × 900 window (social sidebar open)', width: 712 },
  { label: '1920 × 1080 window', width: 794 },
]

interface DevPlayer {
  id: number
  name: string
  /** The race picked in the lobby or queue. */
  picked: RaceChar
  /** The race played, when it differs from the one picked (a Random pick). */
  played?: RaceChar
  computer?: boolean
  result?: ReconciledPlayerResult['result']
  /** Points and MMR after the game and their changes, for a ranked game with results. */
  rating?: { points: number; pointsChange: number; rating: number; ratingChange: number }
  lifetimeGames?: number
  division?: MatchmakingDivision
}

interface Scenario {
  key: string
  label: string
  gameType: GameType
  ranked: boolean
  teams: DevPlayer[][]
  state: 'final' | 'inProgress' | 'disputed' | 'canceled'
  masked?: boolean
  resultsExempt?: boolean
  /** Whether the feedback window is open for the viewer (they played, and it's within a day). */
  feedbackOpen: boolean
  /** Feedback the viewer gave before the page opened. */
  given?: ReadonlyArray<[number, GivenGameFeedback]>
  /** A player the viewer can't commend right now. */
  commendBlocked?: number
}

const NIGHTFALL: DevPlayer = { id: 1, name: 'nightfall', picked: 't' }
const ODESSA: DevPlayer = { id: 2, name: 'odessa', picked: 'p' }
const VELTER: DevPlayer = { id: 3, name: 'Velter', picked: 'r', played: 'z' }
const HUSH: DevPlayer = { id: 4, name: 'hush', picked: 'p' }
const QUORRA: DevPlayer = { id: 5, name: 'Quorra', picked: 'z' }

const RANKED_2V2_TEAMS: DevPlayer[][] = [
  [
    {
      ...NIGHTFALL,
      result: 'win',
      rating: { points: 1984, pointsChange: 24, rating: 1623, ratingChange: 12 },
      division: MatchmakingDivision.Platinum1,
    },
    {
      ...ODESSA,
      result: 'win',
      rating: { points: 412, pointsChange: 38, rating: 0, ratingChange: 0 },
      lifetimeGames: 3,
      division: MatchmakingDivision.Unrated,
    },
  ],
  [
    {
      ...VELTER,
      result: 'loss',
      rating: { points: 2215, pointsChange: -19, rating: 1702, ratingChange: -11 },
      division: MatchmakingDivision.Platinum1,
    },
    {
      ...HUSH,
      name: 'ProximaCentauri_',
      result: 'loss',
      rating: { points: 1450, pointsChange: -16, rating: 1588, ratingChange: -10 },
      division: MatchmakingDivision.Gold2,
    },
  ],
]

const SCENARIOS: Scenario[] = [
  {
    key: 'ranked-2v2',
    label: 'Ranked 2v2, final (placement player, commended player, Random pick, long name)',
    gameType: GameType.TopVsBottom,
    ranked: true,
    teams: RANKED_2V2_TEAMS,
    state: 'final',
    feedbackOpen: true,
    given: [[2, 'commend']],
    commendBlocked: 4,
  },
  {
    key: 'ranked-1v1',
    label: 'Ranked 1v1, final',
    gameType: GameType.OneVsOne,
    ranked: true,
    teams: [
      [
        {
          ...NIGHTFALL,
          result: 'loss',
          rating: { points: 4453, pointsChange: 0, rating: 1531, ratingChange: -15 },
          division: MatchmakingDivision.Gold2,
        },
      ],
      [
        {
          ...QUORRA,
          result: 'win',
          rating: { points: 4610, pointsChange: 22, rating: 1548, ratingChange: 15 },
          division: MatchmakingDivision.Gold2,
        },
      ],
    ],
    state: 'final',
    feedbackOpen: true,
  },
  {
    key: 'ranked-1v1-placement',
    label: 'Ranked 1v1, final, opponent in placement matches',
    gameType: GameType.OneVsOne,
    ranked: true,
    teams: [
      [
        {
          ...NIGHTFALL,
          result: 'win',
          rating: { points: 12_453, pointsChange: 138, rating: 2531, ratingChange: 9 },
          division: MatchmakingDivision.Champion,
        },
      ],
      [
        {
          ...QUORRA,
          name: 'WWWWWWWWWWWWWWWW',
          result: 'loss',
          rating: { points: 120, pointsChange: 10, rating: 0, ratingChange: 0 },
          lifetimeGames: 1,
          division: MatchmakingDivision.Unrated,
        },
      ],
    ],
    state: 'final',
    feedbackOpen: true,
    given: [[5, 'report']],
  },
  {
    key: 'in-progress',
    label: 'Ranked 2v2, in progress',
    gameType: GameType.TopVsBottom,
    ranked: true,
    teams: [
      [NIGHTFALL, ODESSA],
      [VELTER, HUSH],
    ],
    state: 'inProgress',
    feedbackOpen: false,
  },
  {
    key: 'disputed',
    label: 'Ranked 1v1, disputed',
    gameType: GameType.OneVsOne,
    ranked: true,
    teams: [[{ ...NIGHTFALL, result: 'win' }], [{ ...QUORRA, result: 'win' }]],
    state: 'disputed',
    feedbackOpen: true,
  },
  {
    key: 'disputed-2v2',
    label: 'Ranked 2v2, disputed',
    gameType: GameType.TopVsBottom,
    ranked: true,
    teams: [
      [
        { ...NIGHTFALL, result: 'win' },
        { ...ODESSA, result: 'win' },
      ],
      [
        { ...VELTER, result: 'win' },
        { ...HUSH, result: 'loss' },
      ],
    ],
    state: 'disputed',
    feedbackOpen: true,
  },
  {
    key: 'canceled',
    label: 'Ranked 2v2, canceled',
    gameType: GameType.TopVsBottom,
    ranked: true,
    teams: [
      [NIGHTFALL, ODESSA],
      [VELTER, HUSH],
    ],
    state: 'canceled',
    feedbackOpen: false,
  },
  {
    key: 'spoiler-free',
    label: 'Ranked 1v1, spoiler-free',
    gameType: GameType.OneVsOne,
    ranked: true,
    teams: [
      [
        {
          ...VELTER,
          result: 'win',
          rating: { points: 2215, pointsChange: 19, rating: 1702, ratingChange: 11 },
          division: MatchmakingDivision.Platinum1,
        },
      ],
      [
        {
          ...QUORRA,
          result: 'loss',
          rating: { points: 4610, pointsChange: -22, rating: 1548, ratingChange: -15 },
          division: MatchmakingDivision.Gold2,
        },
      ],
    ],
    state: 'final',
    masked: true,
    feedbackOpen: false,
  },
  {
    key: 'spoiler-free-2v2',
    label: 'Ranked 2v2, spoiler-free, viewer played',
    gameType: GameType.TopVsBottom,
    ranked: true,
    teams: RANKED_2V2_TEAMS,
    state: 'final',
    masked: true,
    feedbackOpen: true,
  },
  {
    key: 'custom-computers',
    label: 'Custom top vs bottom with computers',
    gameType: GameType.TopVsBottom,
    ranked: false,
    teams: [
      [NIGHTFALL, ODESSA, { id: 0, name: '', picked: 'z', computer: true }],
      [VELTER, HUSH, { id: 0, name: '', picked: 'p', computer: true }],
    ],
    state: 'final',
    resultsExempt: true,
    feedbackOpen: false,
  },
  {
    key: 'custom-ffa',
    label: 'Custom free-for-all, 8 players',
    gameType: GameType.FreeForAll,
    ranked: false,
    teams: [
      [
        { id: 6, name: 'TheLastOverlord7', picked: 'z', result: 'win' },
        { ...NIGHTFALL, result: 'loss' },
        { ...QUORRA, result: 'loss' },
        { id: 7, name: 'ArbiterOfFate', picked: 'r', played: 'p', result: 'loss' },
        { ...VELTER, picked: 'z', played: undefined, result: 'loss' },
        { ...ODESSA, result: 'loss' },
        { id: 8, name: 'kimchi_drop', picked: 't', result: 'loss' },
        { ...HUSH, result: 'loss' },
      ],
    ],
    state: 'final',
    feedbackOpen: true,
    given: [[5, 'commend']],
  },
  {
    key: 'old-game',
    label: 'Custom 2v2 from long ago (no feedback)',
    gameType: GameType.TopVsBottom,
    ranked: false,
    teams: [
      [
        { ...NIGHTFALL, result: 'win' },
        { ...ODESSA, result: 'win' },
      ],
      [
        { ...VELTER, result: 'loss' },
        { ...HUSH, result: 'loss' },
      ],
    ],
    state: 'final',
    feedbackOpen: false,
  },
]

function toConfigPlayer(player: DevPlayer): GameConfigPlayer {
  return {
    id: makeSbUserId(player.id),
    race: player.picked,
    isComputer: !!player.computer,
  }
}

function buildGame(scenario: Scenario): GameRecordJson {
  const players = scenario.teams.flat()
  const hasResults = scenario.state === 'final' || scenario.state === 'disputed'
  return {
    id: 'dev-results-roster',
    startTime: Date.now() - 60 * 60 * 1000,
    mapId: 'dev-map',
    config: {
      gameSource: scenario.ranked ? GameSource.Matchmaking : GameSource.Lobby,
      gameSourceExtra: scenario.ranked
        ? {
            type:
              scenario.gameType === GameType.OneVsOne
                ? MatchmakingType.Match1v1
                : MatchmakingType.Match2v2,
          }
        : undefined,
      gameType: scenario.gameType,
      gameSubType: scenario.gameType === GameType.TopVsBottom ? scenario.teams[0].length : 0,
      teams: scenario.teams.map(team => team.map(toConfigPlayer)),
      resultsExempt: scenario.resultsExempt,
    },
    disputable: scenario.state === 'disputed',
    disputeRequested: false,
    disputeReviewed: false,
    gameLength: hasResults ? 13 * 60 * 1000 : null,
    results:
      hasResults && !scenario.resultsExempt
        ? players
            .filter(p => !p.computer)
            .map(p => [
              makeSbUserId(p.id),
              { result: p.result ?? 'unknown', race: p.played ?? p.picked, apm: 180 },
            ])
        : null,
    canceledAt: scenario.state === 'canceled' ? Date.now() : undefined,
  } as unknown as GameRecordJson
}

function toRatingChange(
  player: DevPlayer,
  scenario: Scenario,
): PublicMatchmakingRatingChangeJson | undefined {
  if (!player.rating) {
    return undefined
  }
  return {
    userId: makeSbUserId(player.id),
    matchmakingType:
      scenario.gameType === GameType.OneVsOne ? MatchmakingType.Match1v1 : MatchmakingType.Match2v2,
    gameId: 'dev-results-roster',
    changeDate: Date.now(),
    outcome: player.result === 'win' ? 'win' : 'loss',
    rating: player.rating.rating,
    ratingChange: player.rating.ratingChange,
    points: player.rating.points,
    pointsChange: player.rating.pointsChange,
    bonusUsed: 200,
    bonusUsedChange: Math.max(0, Math.round(player.rating.pointsChange / 2)),
    lifetimeGames: player.lifetimeGames ?? 40,
  }
}

const ListRoot = styled.div`
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const Controls = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
`

const WidthLabel = styled.div`
  ${bodyMedium};
  margin-top: 16px;
  color: var(--theme-on-surface-variant);
`

function ScenarioRoster({
  scenario,
  width,
  seasonsLoaded,
}: {
  scenario: Scenario
  width: number
  /** Whether the seasons that place players into divisions have loaded. */
  seasonsLoaded: boolean
}) {
  const [given, setGiven] = useState<ReadonlyMap<SbUserId, GivenGameFeedback>>(
    () => new Map((scenario.given ?? []).map(([id, kind]) => [makeSbUserId(id), kind])),
  )
  const game = buildGame(scenario)
  const players = scenario.teams.flat()
  const devPlayerById = new Map(players.filter(p => !p.computer).map(p => [makeSbUserId(p.id), p]))

  const ratingChanges = new Map<SbUserId, PublicMatchmakingRatingChangeJson>()
  const divisions = new Map<SbUserId, MatchmakingDivision>()
  if (scenario.state === 'final') {
    for (const p of players) {
      const change = toRatingChange(p, scenario)
      if (change) {
        ratingChanges.set(change.userId, change)
      }
    }
  }
  if (seasonsLoaded) {
    for (const p of players) {
      if (p.division) {
        divisions.set(makeSbUserId(p.id), p.division)
      }
    }
  }

  const teams = getRosterTeams(game, {
    getUser: userId => {
      const p = devPlayerById.get(userId)
      return p ? { name: p.name } : undefined
    },
    ratingChanges,
    divisions,
  }).map((teamPlayers, i) => ({
    name: scenario.ranked ? `Team ${i + 1}` : CUSTOM_TEAM_NAMES[i],
    players: teamPlayers,
  }))

  const others = players.filter(p => !p.computer && p.id !== 1).map(p => makeSbUserId(p.id))
  const feedback: GameFeedbackState = {
    candidates: scenario.feedbackOpen ? others.filter(id => !given.has(id)) : [],
    commendAvailability: userId =>
      scenario.commendBlocked !== undefined && userId === makeSbUserId(scenario.commendBlocked)
        ? { kind: 'blocked', reason: 'recent', until: COMMEND_BLOCKED_UNTIL }
        : { kind: 'available' },
    givenFeedback: userId => (scenario.feedbackOpen ? given.get(userId) : undefined),
    commend: userId => setGiven(prev => new Map(prev).set(userId, 'commend')),
  }

  return (
    <div style={{ width }}>
      <ResultsRoster
        layout={getRosterLayout(game.config)}
        teams={teams}
        columns={getRosterColumns(game, !!scenario.masked)}
        showBadges={hasRankBadgeColumn(game, ratingChanges)}
        selfId={SELF}
        feedback={feedback}
        onReport={userId => setGiven(prev => new Map(prev).set(userId, 'report'))}
        onOpenProfile={() => {}}
      />
    </div>
  )
}

/**
 * Shows the results page's real roster for each kind of game it has to lay out, at the widths it
 * gets on the page, with the game's state built here instead of coming from the server. The viewer
 * is always nightfall.
 */
export function ResultsRosterTest() {
  const params = useParams<{ scenario?: string }>()
  const scenario = SCENARIOS.find(s => s.key === params.scenario)
  const [seasonsLoaded, setSeasonsLoaded] = useState(true)

  return (
    <ListRoot>
      <TitleMedium>Results page roster scenarios</TitleMedium>
      {SCENARIOS.map(s => (
        <Link key={s.key} href={`${BASE_URL}/${s.key}`}>
          {s.label}
        </Link>
      ))}
      {scenario ? (
        <>
          <Controls>
            <CheckBox
              label='Seasons loaded (rank badges shown)'
              checked={seasonsLoaded}
              onChange={() => setSeasonsLoaded(!seasonsLoaded)}
            />
          </Controls>
          {ROSTER_WIDTHS.map(({ label, width }) => (
            <div key={label}>
              <WidthLabel>{label}</WidthLabel>
              <ScenarioRoster
                key={scenario.key}
                scenario={scenario}
                width={width}
                seasonsLoaded={seasonsLoaded}
              />
            </div>
          ))}
        </>
      ) : null}
    </ListRoot>
  )
}
