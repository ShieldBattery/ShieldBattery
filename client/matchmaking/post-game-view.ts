import { ReadonlyDeep } from 'type-fest'
import { isTeamType } from '../../common/games/game-type'
import { GameRecordJson, LadderRankChange } from '../../common/games/games'
import { GameClientResult } from '../../common/games/results'
import { LeagueJson } from '../../common/leagues/leagues'
import {
  getDivisionContext,
  getDivisionsForPointsChange,
  isSoloType,
  MatchmakingDivision,
  MatchmakingDivisionWithBounds,
  MatchmakingSeasonJson,
  NUM_PLACEMENT_MATCHES,
  pointsToMatchmakingDivisionAndBounds,
  PublicMatchmakingRatingChangeJson,
} from '../../common/matchmaking'
import { PostGamePlayer, PostGameState } from './post-game-atoms'

/**
 * Whether the game's record says its results are under dispute. The `canRequestReview` flag only
 * comes with a fetched record, so the record needs fetching again when this turns true.
 */
export function isPostGameRecordDisputed(
  game: ReadonlyDeep<Pick<GameRecordJson, 'disputable' | 'canceledAt'>> | undefined,
): boolean {
  return !!game?.disputable && !game.canceledAt
}

/**
 * How the game went for the user, as far as the screen knows:
 *
 * - `inProgress`: they left a team game that their team is still playing
 * - `disputed`: the players' reports didn't agree
 * - `noResult`: the game ended with no result, or was canceled
 */
export type PostGameOutcome = 'victory' | 'defeat' | 'draw' | 'inProgress' | 'disputed' | 'noResult'

/**
 * Works out the outcome to show. A result from the server wins over what the game process reported,
 * which only stands in until the server has one.
 */
export function getPostGameOutcome(
  postGame: ReadonlyDeep<Pick<PostGameState, 'gameType' | 'selfId' | 'players' | 'localResult'>>,
  game: ReadonlyDeep<Pick<GameRecordJson, 'results' | 'disputable' | 'canceledAt'>> | undefined,
): PostGameOutcome {
  if (game?.canceledAt) {
    return 'noResult'
  }
  if (game?.disputable) {
    return 'disputed'
  }
  if (game?.results) {
    const selfResult = game.results.find(([id]) => id === postGame.selfId)?.[1]
    if (!selfResult) {
      return 'noResult'
    }
    switch (selfResult.result) {
      case 'win':
        return 'victory'
      case 'loss':
        return 'defeat'
      case 'draw':
      case 'unknown':
        return 'draw'
      default:
        return selfResult.result satisfies never
    }
  }

  const localResults = postGame.localResult?.results
  const selfLocal = localResults?.[String(postGame.selfId)]
  if (!localResults || !selfLocal) {
    return 'noResult'
  }
  if (selfLocal.result === GameClientResult.Victory) {
    return 'victory'
  }

  const teammateStillPlaying = getTeammates(postGame).some(
    p => localResults[String(p.userId)]?.result === GameClientResult.Playing,
  )
  if (teammateStillPlaying) {
    return 'inProgress'
  }

  return selfLocal.result === GameClientResult.Playing ? 'draw' : 'defeat'
}

/** A division's span of points, as one stretch of the standing's division bar. */
export interface DivisionBarStep {
  kind: 'bar'
  division: MatchmakingDivision
  /** The division's lowest points value. */
  low: number
  /** The points value the bar ends at (the next division's lowest). */
  high: number
  /** The points this step of the reveal starts at. */
  from: number
  /** The points this step of the reveal ends at. */
  to: number
}

/**
 * The Champion division, which has no next division for a bar to fill toward, so it shows the
 * user's ladder rank and points total instead.
 */
export interface ChampionStep {
  kind: 'champion'
  division: MatchmakingDivision.Champion
  /** The points total this step of the reveal starts at. */
  from: number
  /** The points total this step of the reveal ends at. */
  to: number
  /** The user's ladder rank at the start and end of this step, when it's known. */
  rank?: { from: number; to: number }
}

/** One division the standing's reveal moves through. */
export type StandingStep = DivisionBarStep | ChampionStep

/** How the user's standing changed with the game, in the steps its reveal goes through. */
export interface StandingChange {
  change: ReadonlyDeep<PublicMatchmakingRatingChangeJson>
  /**
   * The divisions the reveal moves through, in order, starting with the one the user was in. Empty
   * while the user is still in placement matches.
   */
  steps: ReadonlyArray<StandingStep>
  /** What the change did to the user's division. */
  label: 'division' | 'promoted' | 'demoted' | 'placed'
  /** Set while the user is in placement matches: which placement match this game was. */
  placementMatch?: number
  /** The base and bonus parts of the points change, when bonus points went into it. */
  bonusSplit?: { base: number; bonus: number }
  leagues: ReadonlyArray<{ league: ReadonlyDeep<LeagueJson>; pointsChange: number }>
}

/** The user's standing in the game's mode before the server's result lands. */
export interface StandingBeforeResult {
  division: MatchmakingDivision
  /** The division at the pre-game points, when the pre-game standing is known. */
  step?: StandingStep
  /** Set while the user is in placement matches: how many of them they had played. */
  placementsPlayed?: number
}

/**
 * What the standing strip shows:
 *
 * - `pending`: the game is still going on without the user, so the standing stays as it was
 * - `confirming`: waiting on the server's result
 * - `unchanged`: the result is in but didn't move the user's standing
 * - `changed`: the result is in and moved the user's standing
 * - `disputed`/`none`: there is no standing to show
 */
export type PostGameStanding =
  | { kind: 'pending'; before: StandingBeforeResult }
  | { kind: 'confirming'; before: StandingBeforeResult }
  | { kind: 'unchanged'; before: StandingBeforeResult }
  | { kind: 'changed'; standing: StandingChange }
  | { kind: 'disputed' }
  | { kind: 'none' }

function clamp(value: number, low: number, high: number) {
  return Math.min(Math.max(value, low), high)
}

/**
 * Builds the step for a division moving from `from` points to `to` points (both clamped to the
 * division). `rank` is the user's ladder rank over the step, which only Champion shows.
 */
function makeStep(
  [division, lowBound, high]: Readonly<MatchmakingDivisionWithBounds>,
  from: number,
  to: number,
  rank: ChampionStep['rank'],
): StandingStep {
  const low = Math.max(0, lowBound)
  if (division === MatchmakingDivision.Champion) {
    return {
      kind: 'champion',
      division,
      from: Math.max(from, low),
      to: Math.max(to, low),
      ...(rank ? { rank } : {}),
    }
  }
  return {
    kind: 'bar',
    division,
    low,
    high,
    from: clamp(from, low, high),
    to: clamp(to, low, high),
  }
}

/** How one digit place of a rank turns while the rank's change is revealed. */
export interface RankDigitSpin {
  /** The place's position at the start: the digit it shows, from 0 to 9. */
  from: number
  /**
   * The place's position at the end. Positions past 9 or below 0 wrap around (so the place turns
   * through every digit on the way), and the digit shown is the position modulo 10.
   */
  to: number
  /** When the place lands, in seconds from the start of the spin. 0 for a place that stays. */
  end: number
}

/** When the first place of a rank that changes lands, in seconds from the start of its spin. */
const RANK_SPIN_FIRST_LANDING = 0.9
/** How much later each lower place that changes lands than the one above it, in seconds. */
const RANK_SPIN_STAGGER = 0.25

/**
 * Plans the spin of a rank changing from `from` to `to`, with one entry per digit place of the
 * longer of the two (the highest place first; a place the shorter one lacks starts or ends at 0).
 * Each place that changes turns a full revolution plus the difference, in the direction the rank
 * moved, so even a move of one place reads as motion. The highest changed place lands first and
 * each lower one a little after it. `duration` is when the last place lands, in seconds.
 */
export function getRankSpin(
  from: number,
  to: number,
): { places: RankDigitSpin[]; duration: number } {
  const numPlaces = String(Math.max(from, to)).length
  const direction = to < from ? -1 : 1
  const places: RankDigitSpin[] = []
  let changed = 0
  for (let i = numPlaces - 1; i >= 0; i--) {
    const place = 10 ** i
    const fromDigit = Math.floor(from / place) % 10
    const toDigit = Math.floor(to / place) % 10
    if (fromDigit === toDigit) {
      places.push({ from: fromDigit, to: fromDigit, end: 0 })
    } else {
      const turns = ((((direction * (toDigit - fromDigit)) % 10) + 10) % 10) + 10
      places.push({
        from: fromDigit,
        to: fromDigit + direction * turns,
        end: RANK_SPIN_FIRST_LANDING + RANK_SPIN_STAGGER * changed,
      })
      changed += 1
    }
  }
  return { places, duration: Math.max(0, ...places.map(p => p.end)) }
}

/** Returns where a place spinning as `spin` is, `seconds` into the spin. */
export function getRankDigitPosition(spin: RankDigitSpin, seconds: number): number {
  if (spin.end <= 0) {
    return spin.to
  }
  const t = clamp(seconds / spin.end, 0, 1)
  // Eases out (cubic), so each place slows into its landing
  return spin.from + (spin.to - spin.from) * (1 - (1 - t) ** 3)
}

/** Returns the digit a rank place shows at `position` (see `RankDigitSpin`). */
export function getRankDigit(position: number): number {
  return ((Math.round(position) % 10) + 10) % 10
}

/**
 * Returns how many of a spinning rank's places lead with a 0, `seconds` into the spin. These are
 * places only the longer of the two ranks needs, so they show dimmed while the rank spins and close
 * once it lands. The last place is never one of them.
 */
export function getRankLeadingZeros(places: ReadonlyArray<RankDigitSpin>, seconds: number): number {
  let count = 0
  while (
    count < places.length - 1 &&
    getRankDigit(getRankDigitPosition(places[count], seconds)) === 0
  ) {
    count += 1
  }
  return count
}

/** Returns how far along its bar `points` is, from 0 to 1. */
export function getBarFraction(step: Pick<DivisionBarStep, 'low' | 'high'>, points: number) {
  return step.high > step.low ? clamp((points - step.low) / (step.high - step.low), 0, 1) : 0
}

/**
 * Works out the divisions a rating change moved the user through, and what it did to them.
 * `ladderRank` is the user's ladder rank before and after the game, if known.
 */
export function getStandingChange(
  change: ReadonlyDeep<PublicMatchmakingRatingChangeJson>,
  season: ReadonlyDeep<MatchmakingSeasonJson>,
  leagues: ReadonlyArray<{ league: ReadonlyDeep<LeagueJson>; pointsChange: number }>,
  ladderRank?: Readonly<LadderRankChange>,
): StandingChange {
  const bonusSplit =
    change.bonusUsedChange !== 0
      ? { base: change.pointsChange - change.bonusUsedChange, bonus: change.bonusUsedChange }
      : undefined

  // `lifetimeGames` counts this game
  if (change.lifetimeGames < NUM_PLACEMENT_MATCHES) {
    return {
      change,
      steps: [],
      label: 'division',
      placementMatch: change.lifetimeGames,
      bonusSplit,
      leagues,
    }
  }

  const context = getDivisionContext(new Date(change.changeDate), season)
  const solo = isSoloType(change.matchmakingType)
  const start = change.points - change.pointsChange
  const end = change.points

  // A step the user arrives in partway through the reveal shows the rank they ended with, and one
  // they leave partway through shows the rank they started with, so only a reveal that stays in
  // one division moves the rank
  const arrivedRank = ladderRank && { from: ladderRank.after, to: ladderRank.after }
  const leftRank = ladderRank && { from: ladderRank.before, to: ladderRank.before }

  if (change.lifetimeGames === NUM_PLACEMENT_MATCHES) {
    const placed = pointsToMatchmakingDivisionAndBounds(solo, end, context)
    return {
      change,
      steps: [
        { kind: 'bar', division: MatchmakingDivision.Unrated, low: 0, high: 0, from: 0, to: 0 },
        makeStep(placed, start, end, arrivedRank),
      ],
      label: 'placed',
      bonusSplit,
      leagues,
    }
  }

  const divisions = getDivisionsForPointsChange(solo, start, end, context)
  const isLoss = change.pointsChange < 0
  const last = divisions.length - 1
  const steps = divisions.map((bounds, i) => {
    // A step that isn't the first or last crosses its whole division
    const entry = isLoss ? bounds[2] : bounds[1]
    const exit = isLoss ? bounds[1] : bounds[2]
    const from = i === 0 ? start : entry
    const to = i === last ? end : exit
    let rank: ChampionStep['rank']
    if (last === 0) {
      rank = ladderRank && { from: ladderRank.before, to: ladderRank.after }
    } else {
      rank = i === 0 ? leftRank : arrivedRank
    }
    return makeStep(bounds, from, to, rank)
  })

  let label: StandingChange['label'] = 'division'
  if (steps.length > 1) {
    label = isLoss ? 'demoted' : 'promoted'
  }

  return { change, steps, label, bonusSplit, leagues }
}

/** Works out the standing to show before the server's result lands. */
export function getStandingBeforeResult(
  postGame: ReadonlyDeep<Pick<PostGameState, 'selfId' | 'players' | 'preGameStanding'>>,
  matchmakingType: PostGameState['matchmakingType'],
  at: Date,
): StandingBeforeResult {
  const before = postGame.preGameStanding
  if (!before) {
    const self = postGame.players.find(p => p.userId === postGame.selfId)
    return { division: self?.division ?? MatchmakingDivision.Unrated }
  }

  if (before.lifetimeGames < NUM_PLACEMENT_MATCHES) {
    return { division: MatchmakingDivision.Unrated, placementsPlayed: before.lifetimeGames }
  }

  const bounds = pointsToMatchmakingDivisionAndBounds(
    isSoloType(matchmakingType),
    before.points,
    getDivisionContext(at, before.season),
  )
  const rank = before.rank !== undefined ? { from: before.rank, to: before.rank } : undefined
  return { division: bounds[0], step: makeStep(bounds, before.points, before.points, rank) }
}

/**
 * Works out what the standing strip shows for `outcome`. `mmrChange` is the user's rating change
 * from the game, if the server has one; `hasServerResult` is whether the server's record of the
 * game has results.
 */
export function getPostGameStanding({
  postGame,
  outcome,
  hasServerResult,
  mmrChange,
  season,
  at,
}: {
  postGame: ReadonlyDeep<PostGameState>
  outcome: PostGameOutcome
  hasServerResult: boolean
  mmrChange: ReadonlyDeep<PublicMatchmakingRatingChangeJson> | undefined
  /** The game's season, if known. */
  season: ReadonlyDeep<MatchmakingSeasonJson> | undefined
  at: Date
}): PostGameStanding {
  const before = getStandingBeforeResult(postGame, postGame.matchmakingType, at)
  switch (outcome) {
    case 'inProgress':
      return { kind: 'pending', before }
    case 'disputed':
      return { kind: 'disputed' }
    case 'noResult':
      return { kind: 'none' }
    case 'victory':
    case 'defeat':
    case 'draw':
      break
    default:
      return outcome satisfies never
  }

  if (mmrChange && season) {
    return {
      kind: 'changed',
      standing: getStandingChange(
        mmrChange,
        season,
        getLeagueChanges(postGame),
        postGame.viewerStanding?.ladderRank,
      ),
    }
  }
  return hasServerResult ? { kind: 'unchanged', before } : { kind: 'confirming', before }
}

/** The user's league points changes from the game, in the order the leagues started. */
export function getLeagueChanges(
  postGame: ReadonlyDeep<Pick<PostGameState, 'viewerStanding'>>,
): Array<{ league: ReadonlyDeep<LeagueJson>; pointsChange: number }> {
  const standing = postGame.viewerStanding
  if (!standing) {
    return []
  }
  const leaguesById = new Map(standing.leagues.map(l => [l.id, l]))
  const result: Array<{ league: ReadonlyDeep<LeagueJson>; pointsChange: number }> = []
  for (const change of standing.leagueChanges) {
    const league = leaguesById.get(change.leagueId)
    if (league) {
      result.push({ league, pointsChange: change.pointsChange })
    }
  }
  return result.sort((a, b) => a.league.startAt - b.league.startAt)
}

/** The most league cells the standing strip has room for. */
export const MAX_LEAGUE_CELLS = 6

/**
 * Splits league changes into those that get their own cell and those folded into a final "+N"
 * cell, which takes the last cell when there are more leagues than cells.
 */
export function splitLeagueCells<T>(leagues: ReadonlyArray<T>): {
  shown: ReadonlyArray<T>
  overflow: ReadonlyArray<T>
} {
  if (leagues.length <= MAX_LEAGUE_CELLS) {
    return { shown: leagues, overflow: [] }
  }
  return {
    shown: leagues.slice(0, MAX_LEAGUE_CELLS - 1),
    overflow: leagues.slice(MAX_LEAGUE_CELLS - 1),
  }
}

/**
 * Returns the user's teammates, not including the user. A game type without teams has none: its
 * players can all share one team ID (a ranked 1v1 puts both players in team 0), but each plays for
 * themselves.
 */
function getTeammates(
  postGame: ReadonlyDeep<Pick<PostGameState, 'gameType' | 'selfId' | 'players'>>,
): Array<ReadonlyDeep<PostGamePlayer>> {
  if (!isTeamType(postGame.gameType)) {
    return []
  }
  const self = postGame.players.find(p => p.userId === postGame.selfId)
  return postGame.players.filter(p => p.userId !== postGame.selfId && p.teamId === self?.teamId)
}

/**
 * Splits the game's players into the user's side and the others, each in game order with the user
 * leading their side. In a game type without teams the user's side holds only the user.
 */
export function getPostGameSides(
  postGame: ReadonlyDeep<Pick<PostGameState, 'gameType' | 'selfId' | 'players'>>,
): [
  own: ReadonlyArray<ReadonlyDeep<PostGamePlayer>>,
  other: ReadonlyArray<ReadonlyDeep<PostGamePlayer>>,
] {
  const teammates = new Set(getTeammates(postGame).map(p => p.userId))
  const own: Array<ReadonlyDeep<PostGamePlayer>> = []
  const other: Array<ReadonlyDeep<PostGamePlayer>> = []
  for (const p of postGame.players) {
    if (p.userId === postGame.selfId) {
      own.unshift(p)
    } else if (teammates.has(p.userId)) {
      own.push(p)
    } else {
      other.push(p)
    }
  }
  return [own, other]
}

/**
 * The length of the game to show: the server's once the game has results, otherwise how long it
 * had run when the user's game process exited.
 */
export function getPostGameLengthMs(
  postGame: ReadonlyDeep<Pick<PostGameState, 'localResult'>>,
  game: ReadonlyDeep<Pick<GameRecordJson, 'gameLength' | 'results'>> | undefined,
): number | undefined {
  if (game?.results && game.gameLength !== null) {
    return game.gameLength
  }
  return postGame.localResult?.timeMs
}
