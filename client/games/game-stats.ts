import { TFunction } from 'i18next'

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
