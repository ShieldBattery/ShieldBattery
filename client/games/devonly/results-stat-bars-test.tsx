import styled from 'styled-components'
import { Link, useParams } from 'wouter'
import { RaceChar } from '../../../common/races'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { bodyMedium, TitleMedium } from '../../styles/typography'
import { ResultsStatBars } from '../results-stat-bars'
import { ResultsStatBars as ResultsStatBarsModel, StatBarsPlayer } from '../results-stat-bars-model'

const BASE_URL = '/dev/games/results-stat-bars'

/** The width the stat bars get on the results page, in the app's smallest window and larger ones. */
const WIDTHS = [
  { label: '1024 × 640 window', width: 630 },
  { label: '1440 × 900 window (social sidebar open)', width: 712 },
  { label: '1920 × 1080 window', width: 794 },
]

const STAT_ORDER = [
  'unitsProduced',
  'unitsKilled',
  'unitsLost',
  'mineralsGathered',
  'gasGathered',
  'apm',
] as const
type StatKey = (typeof STAT_ORDER)[number]

interface DevPlayer {
  id: number
  name: string
  race: RaceChar
  stats: Record<StatKey, number | null>
}

function player(
  id: number,
  name: string,
  race: RaceChar,
  [unitsProduced, unitsKilled, unitsLost, mineralsGathered, gasGathered, apm]: Array<number | null>,
): DevPlayer {
  return {
    id,
    name,
    race,
    stats: { unitsProduced, unitsKilled, unitsLost, mineralsGathered, gasGathered, apm },
  }
}

const NIGHTFALL = player(1, 'nightfall', 't', [112, 74, 51, 9450, 2310, 214])
const ODESSA = player(2, 'odessa', 'p', [98, 54, 40, 8120, 1980, 167])
const VELTER = player(3, 'Velter', 'z', [121, 49, 66, 9020, 2655, 181])
const HUSH = player(4, 'hush', 'p', [104, 34, 52, 7880, 2010, 143])

interface Scenario {
  key: string
  label: string
  /** The game's teams; a single team of any size is a melee, with no team names. */
  sides: DevPlayer[][]
  twoSided: boolean
  hasTeams: boolean
  /** The logged-in user, for a per-player scenario. */
  viewer?: number
}

function many(count: number, offset: number): DevPlayer[] {
  const races: RaceChar[] = ['t', 'p', 'z']
  return Array.from({ length: count }, (_, i) =>
    player(offset + i, `Player${offset + i}`, races[i % 3], [
      60 + ((i * 37) % 70),
      20 + ((i * 29) % 60),
      30 + ((i * 17) % 50),
      5000 + ((i * 911) % 4000),
      1000 + ((i * 313) % 1500),
      100 + ((i * 41) % 120),
    ]),
  )
}

const FFA_PLAYERS: DevPlayer[] = [
  player(6, 'TheLastOverlord7', 'z', [150, 96, 40, 11200, 3000, 240]),
  NIGHTFALL,
  player(5, 'Quorra', 'z', [90, 30, 70, 7400, 1500, 150]),
  player(7, 'ArbiterOfFate', 'p', [101, 60, 55, 8800, 2400, 190]),
  VELTER,
  ODESSA,
  player(8, 'kimchi_drop', 't', [70, 22, 61, 6100, 1100, 120]),
  HUSH,
]

const SCENARIOS: Scenario[] = [
  {
    key: 'ranked-1v1',
    label: 'Ranked 1v1',
    sides: [[NIGHTFALL], [VELTER]],
    twoSided: true,
    hasTeams: false,
  },
  {
    key: 'ranked-2v2',
    label: 'Ranked 2v2',
    sides: [
      [NIGHTFALL, ODESSA],
      [VELTER, HUSH],
    ],
    twoSided: true,
    hasTeams: true,
  },
  {
    key: '3v3-long-names',
    label: '3v3 with long names and a player without an APM',
    sides: [
      [
        { ...NIGHTFALL, name: 'QuantumDragoon99' },
        { ...ODESSA, name: 'ProximaCentauri_Fan' },
        { ...HUSH, stats: { ...HUSH.stats, apm: null } },
      ],
      [{ ...VELTER, name: 'TheLastOverlord7' }, ...many(2, 20)],
    ],
    twoSided: true,
    hasTeams: true,
  },
  {
    key: '4v4',
    label: '4v4',
    sides: [many(4, 30), many(4, 40)],
    twoSided: true,
    hasTeams: true,
  },
  {
    key: 'melee-2',
    label: 'Melee with two players',
    sides: [[NIGHTFALL], [VELTER]],
    twoSided: true,
    hasTeams: false,
  },
  {
    key: 'melee-3',
    label: 'Melee with three players, as a participant',
    sides: [[NIGHTFALL, VELTER, HUSH]],
    twoSided: false,
    hasTeams: false,
    viewer: 1,
  },
  {
    key: 'ffa-participant',
    label: 'Free-for-all with 8 players, as a participant',
    sides: [FFA_PLAYERS],
    twoSided: false,
    hasTeams: false,
    viewer: 1,
  },
  {
    key: 'ffa-spectator',
    label: 'Free-for-all with 8 players, as a non-participant',
    sides: [FFA_PLAYERS],
    twoSided: false,
    hasTeams: false,
  },
]

function toModel(scenario: Scenario): ResultsStatBarsModel {
  const toPlayer = (p: DevPlayer): StatBarsPlayer => ({
    id: makeSbUserId(p.id),
    name: p.name,
    race: p.race,
  })
  const all = scenario.sides.flat()
  const rows = (stats: ReadonlyArray<StatKey>, averageApm: boolean) =>
    stats.map(stat => ({
      stat,
      average: averageApm && stat === 'apm',
      values: new Map<SbUserId, number | null>(all.map(p => [makeSbUserId(p.id), p.stats[stat]])),
    }))

  if (!scenario.twoSided) {
    return {
      layout: 'perPlayer',
      players: all.map(toPlayer),
      viewer: scenario.viewer !== undefined ? makeSbUserId(scenario.viewer) : undefined,
      rows: rows(STAT_ORDER, false),
    }
  }
  const [a, b] = scenario.sides
  return {
    layout: 'twoSided',
    hasTeams: scenario.hasTeams,
    sides: [
      { teamIndex: scenario.hasTeams ? 0 : undefined, players: a.map(toPlayer) },
      { teamIndex: scenario.hasTeams ? 1 : undefined, players: b.map(toPlayer) },
    ],
    rows: rows(
      ['unitsProduced', 'unitsKilled', 'mineralsGathered', 'gasGathered', 'apm'],
      scenario.hasTeams,
    ),
  }
}

const ListRoot = styled.div`
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const WidthLabel = styled.div`
  ${bodyMedium};
  margin-top: 16px;
  color: var(--theme-on-surface-variant);
`

/**
 * Shows the results page's real stat bars for each kind of game they lay out, at the widths they
 * get on the page, with the numbers built here instead of coming from the server.
 */
export function ResultsStatBarsTest() {
  const params = useParams<{ scenario?: string }>()
  const scenario = SCENARIOS.find(s => s.key === params.scenario)

  return (
    <ListRoot>
      <TitleMedium>Results page stat bars scenarios</TitleMedium>
      {SCENARIOS.map(s => (
        <Link key={s.key} href={`${BASE_URL}/${s.key}`}>
          {s.label}
        </Link>
      ))}
      {scenario
        ? WIDTHS.map(({ label, width }) => (
            <div key={label}>
              <WidthLabel>{label}</WidthLabel>
              <div style={{ width }}>
                <ResultsStatBars stats={toModel(scenario)} teamNames={['Team 1', 'Team 2']} />
              </div>
            </div>
          ))
        : null}
    </ListRoot>
  )
}
