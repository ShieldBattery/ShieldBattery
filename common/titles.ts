import { MatchmakingDivision } from './matchmaking'
import { getProgressValue, ProgressMetric, ProgressValues } from './progress'

/**
 * Every title a user can hold, in display order. The ids are stored in the database
 * (`user_titles.title_id`), so they must never be renamed or reused for a different title.
 */
export const ALL_TITLE_IDS = [
  'novice',
  'additionalPylons',
  'enTaroAdun',
  'stormCaller',
  'powerOverwhelming',
  'khalasChosen',
  'executor',
  'spawnMoreOverlords',
  'lingFlood',
  'mutaStacker',
  'darkSwarm',
  'hiveMind',
  'cerebrate',
  'supplyBlocked',
  'stimJunkie',
  'spiderMiner',
  'siegeMode',
  'nuclearLaunchDetected',
  'magistrate',
  'coinFlip',
  'wildcard',
  'identityCrisis',
  'agentOfChaos',
  'chimera',
  'xelNaga',
  'dabbler',
  'offRacer',
  'tripleThreat',
  'triumvirate',
  'initiate',
  'contender',
  'skirmisher',
  'tactician',
  'virtuoso',
  'gosu',
  'onTheBoard',
  'upAndComer',
  'ace',
  'leagueMenace',
  'finalBoss',
  'giantKiller',
  'cartographer',
  'grandTour',
  'loneWolf',
  'gladiator',
  'wingman',
  'bigGameHunter',
  'freeForAllStar',
  'funMapFanatic',
  'freshMeat',
  'oneMoreGame',
  'battleTested',
  'ggNoRe',
  'oldHabits',
  'broodWarLifer',
  'clockedIn',
  'overtime',
  'noLifer',
  'touchGrass',
  'established',
  'seasonTicketHolder',
  'oldGuard',
  'cheesemonger',
  'minedOut',
  'siblingRivalry',
  'grudgeMatch',
  'hatTrick',
  'stillGotIt',
  'keyboardWarrior',
  'leagueChampion',
  'exterminator',
  'caster',
  'administrator',
  'moderator',
  'developer',
] as const

export type TitleId = (typeof ALL_TITLE_IDS)[number]

const TITLE_ID_SET: ReadonlySet<string> = new Set(ALL_TITLE_IDS)

export function isTitleId(value: unknown): value is TitleId {
  return typeof value === 'string' && TITLE_ID_SET.has(value)
}

/** The title every user holds, and the one displayed when a user hasn't equipped another. */
export const DEFAULT_TITLE_ID: TitleId = 'novice'

/** Groups of titles that are displayed together, each usually a progression of tiers. */
export enum TitleTrack {
  Starter = 'starter',
  Protoss = 'protoss',
  Zerg = 'zerg',
  Terran = 'terran',
  Random = 'random',
  EveryRace = 'everyRace',
  Rank = 'rank',
  League = 'league',
  Ranked = 'ranked',
  Mode = 'mode',
  GamesPlayed = 'gamesPlayed',
  TimePlayed = 'timePlayed',
  Veteran = 'veteran',
  Feats = 'feats',
  Community = 'community',
  Staff = 'staff',
}

/** How a title's text is colored when displayed. */
export enum TitleTone {
  Standard = 'standard',
  Protoss = 'protoss',
  Zerg = 'zerg',
  Terran = 'terran',
  Random = 'random',
  Staff = 'staff',
}

/**
 * Divisions that rank titles are awarded for, in ascending order. Reaching a division in any
 * ranked mode awards that division's title and every one below it.
 */
export enum TitleDivision {
  Bronze = 1,
  Silver = 2,
  Gold = 3,
  Platinum = 4,
  Diamond = 5,
  Champion = 6,
}

const TITLE_DIVISIONS: Readonly<Record<MatchmakingDivision, TitleDivision | undefined>> = {
  [MatchmakingDivision.Unrated]: undefined,
  [MatchmakingDivision.Bronze1]: TitleDivision.Bronze,
  [MatchmakingDivision.Bronze2]: TitleDivision.Bronze,
  [MatchmakingDivision.Bronze3]: TitleDivision.Bronze,
  [MatchmakingDivision.Silver1]: TitleDivision.Silver,
  [MatchmakingDivision.Silver2]: TitleDivision.Silver,
  [MatchmakingDivision.Silver3]: TitleDivision.Silver,
  [MatchmakingDivision.Gold1]: TitleDivision.Gold,
  [MatchmakingDivision.Gold2]: TitleDivision.Gold,
  [MatchmakingDivision.Gold3]: TitleDivision.Gold,
  [MatchmakingDivision.Platinum1]: TitleDivision.Platinum,
  [MatchmakingDivision.Platinum2]: TitleDivision.Platinum,
  [MatchmakingDivision.Platinum3]: TitleDivision.Platinum,
  [MatchmakingDivision.Diamond1]: TitleDivision.Diamond,
  [MatchmakingDivision.Diamond2]: TitleDivision.Diamond,
  [MatchmakingDivision.Diamond3]: TitleDivision.Diamond,
  [MatchmakingDivision.Champion]: TitleDivision.Champion,
}

/** Returns the title division a matchmaking division belongs to, if it's a rated one. */
export function toTitleDivision(division: MatchmakingDivision): TitleDivision | undefined {
  return TITLE_DIVISIONS[division]
}

/**
 * What it takes to hold a title. Earned titles are stated purely in terms of progress metrics (see
 * common/progress.ts), so a title for a new threshold of something already measured is only a new
 * entry in `TITLES`, and a new kind of behavior only needs a new metric recorded where it happens.
 */
export type TitleRequirement =
  /** Held by everyone without being recorded. */
  | { kind: 'default' }
  /** Handed out by an admin rather than earned. */
  | { kind: 'granted' }
  /** `metric` has reached `value`. */
  | { kind: 'atLeast'; metric: ProgressMetric; value: number }
  /** Every one of `metrics` has reached `value`. */
  | { kind: 'eachAtLeast'; metrics: ReadonlyArray<ProgressMetric>; value: number }

export interface TitleDefinition {
  id: TitleId
  track: TitleTrack
  requirement: TitleRequirement
  tone: TitleTone
  /** Whether the requirement is hidden until the title is unlocked. */
  secret?: boolean
}

const HOUR_MS = 60 * 60 * 1000

function atLeast(metric: ProgressMetric, value: number): TitleRequirement {
  return { kind: 'atLeast', metric, value }
}

/** Defines a progression of titles that unlock as `metric` reaches each of `values`. */
function tiers(
  track: TitleTrack,
  metric: ProgressMetric,
  entries: ReadonlyArray<[id: TitleId, value: number]>,
  /** The first tier (0-based) displayed in `tone` rather than the standard one. */
  tonedFrom: number = Infinity,
  tone: TitleTone = TitleTone.Standard,
): TitleDefinition[] {
  return entries.map(([id, value], i) => ({
    id,
    track,
    requirement: atLeast(metric, value),
    tone: i >= tonedFrom ? tone : TitleTone.Standard,
  }))
}

function single(
  id: TitleId,
  track: TitleTrack,
  requirement: TitleRequirement,
  extra: Partial<Pick<TitleDefinition, 'tone' | 'secret'>> = {},
): TitleDefinition {
  return { id, track, requirement, tone: TitleTone.Standard, ...extra }
}

const EVERY_RACE: ReadonlyArray<ProgressMetric> = ['raceWinsP', 'raceWinsT', 'raceWinsZ']

/** Every title definition, in display order. */
export const TITLES: ReadonlyArray<TitleDefinition> = [
  single('novice', TitleTrack.Starter, { kind: 'default' }),

  ...tiers(
    TitleTrack.Protoss,
    'raceWinsP',
    [
      ['additionalPylons', 25],
      ['enTaroAdun', 100],
      ['stormCaller', 250],
      ['powerOverwhelming', 500],
      ['khalasChosen', 1000],
      ['executor', 2500],
    ],
    3,
    TitleTone.Protoss,
  ),
  ...tiers(
    TitleTrack.Zerg,
    'raceWinsZ',
    [
      ['spawnMoreOverlords', 25],
      ['lingFlood', 100],
      ['mutaStacker', 250],
      ['darkSwarm', 500],
      ['hiveMind', 1000],
      ['cerebrate', 2500],
    ],
    3,
    TitleTone.Zerg,
  ),
  ...tiers(
    TitleTrack.Terran,
    'raceWinsT',
    [
      ['supplyBlocked', 25],
      ['stimJunkie', 100],
      ['spiderMiner', 250],
      ['siegeMode', 500],
      ['nuclearLaunchDetected', 1000],
      ['magistrate', 2500],
    ],
    3,
    TitleTone.Terran,
  ),
  ...tiers(
    TitleTrack.Random,
    'raceWinsR',
    [
      ['coinFlip', 25],
      ['wildcard', 100],
      ['identityCrisis', 250],
      ['agentOfChaos', 500],
      ['chimera', 1000],
      ['xelNaga', 2500],
    ],
    3,
    TitleTone.Random,
  ),

  ...(
    [
      ['dabbler', 10],
      ['offRacer', 25],
      ['tripleThreat', 100],
      ['triumvirate', 250],
    ] as const
  ).map(([id, value]) =>
    single(id, TitleTrack.EveryRace, { kind: 'eachAtLeast', metrics: EVERY_RACE, value }),
  ),

  ...tiers(TitleTrack.Rank, 'peakDivision', [
    ['initiate', TitleDivision.Bronze],
    ['contender', TitleDivision.Silver],
    ['skirmisher', TitleDivision.Gold],
    ['tactician', TitleDivision.Platinum],
    ['virtuoso', TitleDivision.Diamond],
    ['gosu', TitleDivision.Champion],
  ]),

  ...tiers(TitleTrack.League, 'leagueWins', [
    ['onTheBoard', 1],
    ['upAndComer', 25],
    ['ace', 100],
    ['leagueMenace', 250],
    ['finalBoss', 500],
  ]),

  single('giantKiller', TitleTrack.Ranked, atLeast('rankedUpsetWins', 10)),
  single('cartographer', TitleTrack.Ranked, atLeast('rankedMapsWon', 20)),
  single('grandTour', TitleTrack.Ranked, atLeast('rankedModesInSeason', 5)),

  ...tiers(TitleTrack.Mode, 'rankedWins1v1', [
    ['loneWolf', 100],
    ['gladiator', 500],
  ]),
  single('wingman', TitleTrack.Mode, atLeast('rankedWins2v2', 100)),
  single('bigGameHunter', TitleTrack.Mode, atLeast('rankedWinsBgh', 100)),
  single('freeForAllStar', TitleTrack.Mode, atLeast('ffaWins', 25)),
  single('funMapFanatic', TitleTrack.Mode, atLeast('umsGames', 50)),

  ...tiers(TitleTrack.GamesPlayed, 'gamesPlayed', [
    ['freshMeat', 10],
    ['oneMoreGame', 100],
    ['battleTested', 500],
    ['ggNoRe', 1000],
    ['oldHabits', 2500],
    ['broodWarLifer', 5000],
  ]),

  ...tiers(TitleTrack.TimePlayed, 'msPlayed', [
    ['clockedIn', 24 * HOUR_MS],
    ['overtime', 100 * HOUR_MS],
    ['noLifer', 500 * HOUR_MS],
    ['touchGrass', 1000 * HOUR_MS],
  ]),

  single('established', TitleTrack.Veteran, atLeast('gamesPlayed', 1)),
  single('seasonTicketHolder', TitleTrack.Veteran, atLeast('rankedSeasons', 3)),
  single('oldGuard', TitleTrack.Veteran, atLeast('rankedSeasons', 10)),

  single('cheesemonger', TitleTrack.Feats, atLeast('rankedQuickWins', 10), { secret: true }),
  single('minedOut', TitleTrack.Feats, atLeast('rankedLongWins', 1), { secret: true }),
  single('siblingRivalry', TitleTrack.Feats, atLeast('rankedMirrorWins', 100), { secret: true }),
  single('grudgeMatch', TitleTrack.Feats, atLeast('rankedRematchWins', 5), { secret: true }),
  single('hatTrick', TitleTrack.Feats, atLeast('rankedRandomHatTrick', 1), { secret: true }),
  single('stillGotIt', TitleTrack.Feats, atLeast('rankedComeback', 1), { secret: true }),
  single('keyboardWarrior', TitleTrack.Feats, atLeast('chatDays', 100), { secret: true }),

  ...(['leagueChampion', 'exterminator', 'caster'] as const).map(id =>
    single(id, TitleTrack.Community, { kind: 'granted' }),
  ),
  ...(['administrator', 'moderator', 'developer'] as const).map(id =>
    single(id, TitleTrack.Staff, { kind: 'granted' }, { tone: TitleTone.Staff }),
  ),
]

const TITLES_BY_ID: ReadonlyMap<string, TitleDefinition> = new Map(TITLES.map(t => [t.id, t]))

/**
 * Returns a title's definition, or `undefined` for an id that isn't in this build's catalog. A
 * client that's older than the server can be sent ids it doesn't know, so anything displaying a
 * title has to handle that rather than assume the definition exists.
 */
export function getTitleDefinition(id: string | undefined): TitleDefinition | undefined {
  return id !== undefined ? TITLES_BY_ID.get(id) : undefined
}

/** Whether a title is handed out by admins rather than earned. */
export function isGrantedTitle(id: TitleId): boolean {
  return TITLES_BY_ID.get(id)?.requirement.kind === 'granted'
}

/** IDs of every title an admin can grant. */
export const GRANTED_TITLE_IDS: ReadonlyArray<TitleId> = TITLES.filter(
  t => t.requirement.kind === 'granted',
).map(t => t.id)

/** Returns the metrics a requirement is checked against. */
export function getRequirementMetrics(
  requirement: TitleRequirement,
): ReadonlyArray<ProgressMetric> {
  switch (requirement.kind) {
    case 'default':
    case 'granted':
      return []
    case 'atLeast':
      return [requirement.metric]
    case 'eachAtLeast':
      return requirement.metrics
    default:
      requirement satisfies never
      return []
  }
}

/**
 * Progress toward a title's requirement. `current` may exceed `target` once the requirement is met.
 */
export interface TitleProgress {
  current: number
  target: number
}

/**
 * Returns progress toward a requirement, in the units of the metric it's checked against, or
 * `undefined` for requirements that aren't measured (the default and granted titles).
 */
export function getTitleProgress(
  requirement: TitleRequirement,
  values: Readonly<ProgressValues>,
): TitleProgress | undefined {
  switch (requirement.kind) {
    case 'default':
    case 'granted':
      return undefined
    case 'atLeast':
      return { current: getProgressValue(values, requirement.metric), target: requirement.value }
    case 'eachAtLeast':
      return {
        current: Math.min(...requirement.metrics.map(m => getProgressValue(values, m))),
        target: requirement.value,
      }
    default:
      requirement satisfies never
      return undefined
  }
}

/** Whether `values` satisfy an earned title's requirement. Granted titles are never earned. */
export function isRequirementMet(
  requirement: TitleRequirement,
  values: Readonly<ProgressValues>,
): boolean {
  if (requirement.kind === 'default') {
    return true
  }
  const progress = getTitleProgress(requirement, values)
  return progress !== undefined && progress.current >= progress.target
}

/** Titles that are earned through progress (as opposed to the default and granted ones). */
export const EARNED_TITLES: ReadonlyArray<TitleDefinition> = TITLES.filter(
  t => getRequirementMetrics(t.requirement).length > 0,
)

const EARNED_TITLES_BY_METRIC: ReadonlyMap<
  ProgressMetric,
  ReadonlyArray<TitleDefinition>
> = (() => {
  const byMetric = new Map<ProgressMetric, TitleDefinition[]>()
  for (const title of EARNED_TITLES) {
    for (const metric of getRequirementMetrics(title.requirement)) {
      byMetric.set(metric, [...(byMetric.get(metric) ?? []), title])
    }
  }
  return byMetric
})()

/** Returns the ids of every earned title whose requirement `values` satisfy, in display order. */
export function getEarnedTitleIds(values: Readonly<ProgressValues>): TitleId[] {
  return EARNED_TITLES.filter(t => isRequirementMet(t.requirement, values)).map(t => t.id)
}

/**
 * Returns the ids of the earned titles that a change to some metrics newly satisfied: those that
 * depend on a metric in `changed`, are met by `after`, and weren't met by `before`.
 *
 * `before` only narrows the result down, so passing values older than the ones `after` replaced
 * (or none at all) is safe as long as recording a title that's already held is harmless.
 */
export function getNewlyEarnedTitleIds(
  changed: Iterable<ProgressMetric>,
  before: Readonly<ProgressValues>,
  after: Readonly<ProgressValues>,
): TitleId[] {
  const result = new Set<TitleId>()
  for (const metric of changed) {
    for (const title of EARNED_TITLES_BY_METRIC.get(metric) ?? []) {
      if (
        isRequirementMet(title.requirement, after) &&
        !isRequirementMet(title.requirement, before)
      ) {
        result.add(title.id)
      }
    }
  }
  return Array.from(result)
}
