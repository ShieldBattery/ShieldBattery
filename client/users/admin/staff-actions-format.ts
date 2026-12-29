import { PermissionName, SbPermissions } from '../../../common/users/permissions'
import { StaffAction, StaffActionKind } from '../../../common/users/staff-actions'
import { PERMISSION_LABELS } from './permission-labels'

/** The short name of what a staff action did. */
export function staffActionLabel(action: StaffAction): string {
  switch (action.kind) {
    case StaffActionKind.AvatarRemoval:
      return 'Avatar removed'
    case StaffActionKind.PermissionEdit:
      return 'Permissions edited'
    case StaffActionKind.StaffBadgeChange:
      return action.details.staffBadge ? 'Staff badge shown' : 'Staff badge hidden'
    case StaffActionKind.ChannelKick:
      return 'Kicked from channel'
    case StaffActionKind.ChannelBan:
      return 'Banned from channel'
    case StaffActionKind.ChannelUnban:
      return 'Unbanned from channel'
    case StaffActionKind.ChatMessageDelete:
      return 'Message deleted'
    case StaffActionKind.ChannelOwnershipTransfer:
      return 'Made channel owner'
    case StaffActionKind.ReviewRequestDismissal:
      return 'Review request dismissed'
    case StaffActionKind.ChannelRename:
      return 'Channel renamed'
    case StaffActionKind.ChannelClose:
      return 'Channel closed'
    case StaffActionKind.ChannelReopen:
      return 'Channel reopened'
    case StaffActionKind.ChannelDelete:
      return 'Channel deleted'
    case StaffActionKind.LadderHide:
      return 'Hidden from ladder'
    case StaffActionKind.LadderUnhide:
      return 'Shown on ladder again'
    default:
      return action satisfies never
  }
}

export interface PermissionChanges {
  /** The labels of the permissions that were off and are now on. */
  granted: string[]
  /** The labels of the permissions that were on and are now off. */
  revoked: string[]
}

/** Compares two permission sets and returns what the second one grants and revokes. */
export function diffPermissions(
  previous: Readonly<SbPermissions>,
  updated: Readonly<SbPermissions>,
): PermissionChanges {
  const granted: string[] = []
  const revoked: string[] = []
  for (const name of Object.keys(PERMISSION_LABELS) as PermissionName[]) {
    if (!previous[name] && updated[name]) {
      granted.push(PERMISSION_LABELS[name])
    } else if (previous[name] && !updated[name]) {
      revoked.push(PERMISSION_LABELS[name])
    }
  }
  return { granted, revoked }
}

/** The lines that describe a permission edit, e.g. `Granted: Ban users`. */
export function permissionChangeLines(changes: PermissionChanges): string[] {
  const lines: string[] = []
  if (changes.granted.length) {
    lines.push(`Granted: ${changes.granted.join(', ')}`)
  }
  if (changes.revoked.length) {
    lines.push(`Revoked: ${changes.revoked.join(', ')}`)
  }
  return lines.length ? lines : ['No change']
}

/** The footer shown when the list holds only the newest of a user's staff actions. */
export function showingNewestText(shown: number, total: number): string {
  return `Showing the newest ${shown} of ${total}`
}
