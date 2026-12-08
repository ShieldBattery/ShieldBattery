import { TFunction } from 'i18next'
import { RestrictionReason, restrictionReasonToLabel } from './restrictions'

/** The preset reasons a ban can be given for. */
export enum BanReasonKind {
  Cheating = 'cheating',
  BanEvasion = 'banEvasion',
  AbusiveBehavior = 'abusiveBehavior',
  Griefing = 'griefing',
  InappropriateNameOrAvatar = 'inappropriateNameOrAvatar',
  /** Only given by automated bans, never offered to admins. */
  ClientIntegrity = 'clientIntegrity',
  /** The reason shown to the player is whatever text the admin wrote, if any. */
  Other = 'other',
}

export const ALL_BAN_REASON_KINDS: ReadonlyArray<BanReasonKind> = Object.values(BanReasonKind)

/**
 * The preset reasons an admin can pick when banning a player, in the order they're offered. This is
 * the source of truth for both the admin UI's options and the server's validation.
 */
export const ADMIN_BAN_REASON_KINDS: ReadonlyArray<BanReasonKind> = [
  BanReasonKind.Cheating,
  BanReasonKind.BanEvasion,
  BanReasonKind.AbusiveBehavior,
  BanReasonKind.Griefing,
  BanReasonKind.InappropriateNameOrAvatar,
  BanReasonKind.Other,
]

export function isBanReasonKind(value: unknown): value is BanReasonKind {
  return ALL_BAN_REASON_KINDS.includes(value as BanReasonKind)
}

export function banReasonKindToLabel(kind: BanReasonKind, t: TFunction): string {
  switch (kind) {
    case BanReasonKind.Cheating:
      return restrictionReasonToLabel(RestrictionReason.Cheating, t)
    case BanReasonKind.BanEvasion:
      return t('users.bans.reason.banEvasion', 'Ban evasion')
    case BanReasonKind.AbusiveBehavior:
      return t('users.bans.reason.abusiveBehavior', 'Abusive behavior')
    case BanReasonKind.Griefing:
      return restrictionReasonToLabel(RestrictionReason.Griefing, t)
    case BanReasonKind.InappropriateNameOrAvatar:
      return t('users.bans.reason.inappropriateNameOrAvatar', 'Inappropriate name or avatar')
    case BanReasonKind.ClientIntegrity:
      return t('users.bans.reason.clientIntegrity', 'Client integrity violation')
    case BanReasonKind.Other:
      return restrictionReasonToLabel(RestrictionReason.Other, t)
    default:
      return kind satisfies never
  }
}

/**
 * The English label of each preset, stored as a ban's `reason` so that clients which don't know
 * about preset reasons still show the player something readable. These must match the defaults in
 * `banReasonKindToLabel`.
 */
export const BAN_REASON_KIND_ENGLISH_LABELS: Readonly<Record<BanReasonKind, string>> = {
  [BanReasonKind.Cheating]: 'Cheating or exploiting',
  [BanReasonKind.BanEvasion]: 'Ban evasion',
  [BanReasonKind.AbusiveBehavior]: 'Abusive behavior',
  [BanReasonKind.Griefing]: 'Griefing',
  [BanReasonKind.InappropriateNameOrAvatar]: 'Inappropriate name or avatar',
  [BanReasonKind.ClientIntegrity]: 'Client integrity violation',
  [BanReasonKind.Other]: 'Other',
}

/**
 * Returns the reason to show staff for a ban. Preset bans show their translated label (or, for
 * `Other`, the text the admin wrote); bans without a preset show their stored text.
 */
export function banReasonToStaffLabel(
  {
    reasonKind,
    reason,
  }: {
    reasonKind?: string
    reason?: string
  },
  t: TFunction,
): string | undefined {
  if (reasonKind === BanReasonKind.Other) {
    return reason || banReasonKindToLabel(BanReasonKind.Other, t)
  } else if (isBanReasonKind(reasonKind)) {
    return banReasonKindToLabel(reasonKind, t)
  } else {
    return reason
  }
}

/**
 * Returns the reason to show a banned player for the data of an `AccountBanned` error, or undefined
 * if there is nothing to show. Preset reasons this client knows are translated; anything else falls
 * back to the stored text.
 */
export function banReasonForPlayer(errorData: unknown, t: TFunction): string | undefined {
  if (!errorData || typeof errorData !== 'object') {
    return undefined
  }

  const { reasonKind, reason } = errorData as { reasonKind?: unknown; reason?: unknown }
  if (reasonKind !== BanReasonKind.Other && isBanReasonKind(reasonKind)) {
    return banReasonKindToLabel(reasonKind, t)
  }
  return typeof reason === 'string' && reason.length ? reason : undefined
}
