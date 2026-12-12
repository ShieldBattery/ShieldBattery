/** An action in the results page's overflow menu. */
export type ResultsMenuItemKind =
  | 'saveReplay'
  | 'downloadReplay'
  | 'resolveResults'
  | 'refundPoints'
  | 'dismissReviewRequest'
  | 'copyGameId'

export interface ResultsMenuContext {
  /** Whether the viewer can reach the game's replay file. */
  hasReplay: boolean
  /** Whether the page is running in the desktop app, which has a local replay library. */
  isElectron: boolean
  canManageGameReports: boolean
  hasDebugPermission: boolean
  /** The game's results are disputed (and it hasn't been canceled). */
  isDisputable: boolean
  isMatchmaking: boolean
  /** A player asked for a review that no admin has handled yet. */
  isReviewPending: boolean
}

/**
 * The groups of actions the overflow menu holds, in display order, with empty groups left out. The
 * menu puts a divider between groups. No groups means there is nothing to open a menu for.
 */
export function getResultsMenuGroups(context: ResultsMenuContext): ResultsMenuItemKind[][] {
  const replayItems: ResultsMenuItemKind[] = []
  if (context.hasReplay) {
    if (context.isElectron) {
      replayItems.push('saveReplay')
    }
    replayItems.push('downloadReplay')
  }

  const staffItems: ResultsMenuItemKind[] = []
  if (context.canManageGameReports) {
    if (context.isDisputable) {
      staffItems.push('resolveResults')
    }
    if (context.isMatchmaking) {
      staffItems.push('refundPoints')
    }
    if (context.isReviewPending) {
      staffItems.push('dismissReviewRequest')
    }
  }

  if (context.hasDebugPermission) {
    staffItems.push('copyGameId')
  }

  return [replayItems, staffItems].filter(group => group.length > 0)
}
