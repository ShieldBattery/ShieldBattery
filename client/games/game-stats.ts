import { TFunction } from 'i18next'
import { SbUserId } from '../../common/users/sb-user-id'
import { StatBarRow } from './stat-bars'

/** A number from a game that its players can be compared on. */
export type GameStat =
  | 'unitsProduced'
  | 'unitsKilled'
  | 'unitsLost'
  | 'mineralsGathered'
  | 'gasGathered'
  | 'apm'
  | 'mmr'

/**
 * Returns the label for `stat`. `average` labels the figure as an average over several players
 * (only meaningful for APM and MMR, which are averaged rather than summed).
 */
export function getGameStatLabel(stat: GameStat, t: TFunction, average = false): string {
  switch (stat) {
    case 'unitsProduced':
      return t('game.stats.unitsProduced', 'Units produced')
    case 'unitsKilled':
      return t('game.stats.unitsKilled', 'Units killed')
    case 'unitsLost':
      return t('game.stats.unitsLost', 'Units lost')
    case 'mineralsGathered':
      return t('game.stats.mineralsGathered', 'Minerals gathered')
    case 'gasGathered':
      return t('game.stats.gasGathered', 'Gas gathered')
    case 'apm':
      return average ? t('game.stats.averageApm', 'Average APM') : t('game.stats.apm', 'APM')
    case 'mmr':
      return average ? t('game.stats.averageMmr', 'Average MMR') : t('game.stats.mmr', 'MMR')
    default:
      return stat satisfies never
  }
}

/** One stat compared between players or the sides they make up. */
export interface GameStatRow {
  stat: GameStat
  /** Whether a side's figure is the average of its players' values, rather than their sum. */
  average: boolean
  /**
   * Each player's value: `null` for a player whose numbers have no value for the stat, and no entry
   * for a player whose numbers aren't known (yet).
   */
  values: ReadonlyMap<SbUserId, number | null>
  /**
   * Ratings to split the bar by each side's chance to win (from the average of its players'
   * ratings), in place of the sides' figures. `null` for a player without a rating.
   */
  winChanceRatings?: ReadonlyMap<SbUserId, number | null>
}

/** Converts `rows` to the rows of a {@link StatBars} component, labeled for the current language. */
export function toStatBarRows(rows: ReadonlyArray<GameStatRow>, t: TFunction): StatBarRow[] {
  return rows.map(row => ({
    key: row.stat,
    label: getGameStatLabel(row.stat, t, row.average),
    combine: row.average ? 'average' : 'sum',
    values: row.values,
    winChanceRatings: row.winChanceRatings,
  }))
}
