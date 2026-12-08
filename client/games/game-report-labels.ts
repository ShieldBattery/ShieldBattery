import { GameReportReason, GameReportResolution } from '../gql/graphql'

export function gameReportReasonToLabel(reason: GameReportReason): string {
  switch (reason) {
    case GameReportReason.Cheating:
      return 'Cheating or exploiting'
    case GameReportReason.Abandoning:
      return 'Left the game'
    case GameReportReason.Griefing:
      return 'Griefing'
    case GameReportReason.AbusiveChat:
      return 'Abusive chat'
    case GameReportReason.Other:
      return 'Other'
    default:
      return reason satisfies never
  }
}

export function gameReportResolutionToLabel(resolution: GameReportResolution): string {
  switch (resolution) {
    case GameReportResolution.Actioned:
      return 'Actioned'
    case GameReportResolution.Dismissed:
      return 'Dismissed'
    case GameReportResolution.Abusive:
      return 'Abusive report'
    case GameReportResolution.Duplicate:
      return 'Duplicate'
    default:
      return resolution satisfies never
  }
}

/**
 * Color tone for a report's resolved state. Only outcomes that reflect real action
 * (`Actioned`/`Duplicate`) read as positive; `Dismissed`/`Abusive` are muted so they don't look
 * "handled well" at a glance, and anything unresolved stays amber ("still pending").
 */
export function gameReportResolvedTone(
  resolvedAt: unknown,
  resolution: GameReportResolution | null | undefined,
): 'positive' | 'muted' | 'pending' {
  if (!resolvedAt) {
    return 'pending'
  }
  return resolution === GameReportResolution.Actioned ||
    resolution === GameReportResolution.Duplicate
    ? 'positive'
    : 'muted'
}

/** The tone type `gameReportResolvedTone` produces. */
export type GameReportTone = ReturnType<typeof gameReportResolvedTone>
