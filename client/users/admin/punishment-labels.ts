import { RestrictionKind } from '../../../common/users/restrictions'

/** Punishments ending after this are effectively permanent (the year 9001 is used for those). */
const PERMANENT_THRESHOLD = Date.UTC(9000, 0, 1)

export function isPermanentEndTime(endTime: number): boolean {
  return endTime >= PERMANENT_THRESHOLD
}

/** The staff-facing name of a restriction kind, e.g. `Chat` or `Avatar upload`. */
export function restrictionKindToLabel(kind: RestrictionKind): string {
  switch (kind) {
    case RestrictionKind.Chat:
      return 'Chat'
    case RestrictionKind.Reporting:
      return 'Reporting'
    case RestrictionKind.Matchmaking:
      return 'Matchmaking'
    case RestrictionKind.AvatarUpload:
      return 'Avatar upload'
    case RestrictionKind.MapPublishing:
      return 'Map publishing'
    default:
      return kind satisfies never
  }
}

/** A compact length for a punishment, e.g. `30m`, `12h`, `3d` or `Permanent`. */
export function formatPunishmentLength(startTime: number, endTime: number): string {
  if (isPermanentEndTime(endTime)) {
    return 'Permanent'
  }

  const minutes = Math.round((endTime - startTime) / (60 * 1000))
  if (minutes < 60) {
    return `${minutes}m`
  }
  const hours = Math.round(minutes / 60)
  if (hours < 48) {
    return `${hours}h`
  }
  return `${Math.round(hours / 24)}d`
}
