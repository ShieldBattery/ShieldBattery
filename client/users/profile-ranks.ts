import {
  getRankedTypesByActivity,
  LadderPlayer,
  ladderPlayerToMatchmakingDivision,
} from '../../common/ladder/ladder'
import {
  DivisionContext,
  MatchmakingDivision,
  MatchmakingType,
  NUM_PLACEMENT_MATCHES,
} from '../../common/matchmaking'

/** A ladder a player is ranked on this season, as the profile's ranks row shows it. */
export interface ProfileLadder {
  matchmakingType: MatchmakingType
  player: LadderPlayer
  division: MatchmakingDivision
}

/** The width of one ladder column on the wide layout, which is also its disc's diameter. */
export const LADDER_COLUMN_WIDTH = 152
/** The space between two ladder columns on the wide layout. */
export const LADDER_COLUMN_GAP = 48

/**
 * Returns the ladders to show in a player's ranks row: every mode they have played this season
 * whose division isn't Unrated, most games played first.
 */
export function getProfileLadders(
  ladder: Partial<Record<MatchmakingType, LadderPlayer>>,
  divisionContext: Readonly<DivisionContext>,
): ProfileLadder[] {
  const result: ProfileLadder[] = []
  for (const matchmakingType of getRankedTypesByActivity(ladder)) {
    const player = ladder[matchmakingType]!
    const division = ladderPlayerToMatchmakingDivision(player, divisionContext)
    if (division !== MatchmakingDivision.Unrated) {
      result.push({ matchmakingType, player, division })
    }
  }
  return result
}

/** Returns how many ladder columns fit on one line in a row `rowWidth` pixels wide (at least 1). */
export function getLadderSlotCount(rowWidth: number): number {
  return Math.max(
    1,
    Math.floor((rowWidth + LADDER_COLUMN_GAP) / (LADDER_COLUMN_WIDTH + LADDER_COLUMN_GAP)),
  )
}

/**
 * Splits `ladders` into the ones a row with `slotCount` slots shows, and whether it needs an "All
 * ladders" link. The link takes the last slot, so a row that can't fit every ladder shows one fewer
 * than it has slots for.
 */
export function fitLaddersToSlots<T>(
  ladders: ReadonlyArray<T>,
  slotCount: number,
): { shown: ReadonlyArray<T>; hasMore: boolean } {
  if (ladders.length <= slotCount) {
    return { shown: ladders, hasMore: false }
  }
  return { shown: ladders.slice(0, Math.max(0, slotCount - 1)), hasMore: true }
}

/** Returns whether `player` is still playing the placement matches that hide their rating. */
export function isInPlacements(player: Readonly<Pick<LadderPlayer, 'lifetimeGames'>>): boolean {
  return player.lifetimeGames < NUM_PLACEMENT_MATCHES
}

/**
 * Returns whether `player` has a place on their ladder's ranking. The server sends a rank below 1
 * for a player missing from the ranking.
 */
export function hasLadderRank(player: Readonly<Pick<LadderPlayer, 'rank'>>): boolean {
  return player.rank >= 1
}
