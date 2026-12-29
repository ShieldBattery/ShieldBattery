import { describe, expect, test } from 'vitest'
import { makeSbChannelId } from '../../../common/chat'
import { makeSeasonId, MatchmakingType } from '../../../common/matchmaking'
import { DEFAULT_PERMISSIONS } from '../../../common/users/permissions'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { StaffAction, StaffActionKind } from '../../../common/users/staff-actions'
import {
  diffPermissions,
  permissionChangeLines,
  showingNewestText,
  staffActionLabel,
} from './staff-actions-format'

const BASE = { id: 'a', createdAt: 0 }
const CHANNEL = { channelId: makeSbChannelId(1), details: { channelName: 'chan' } }

const LADDER = {
  details: {
    matchmakingType: MatchmakingType.Match1v1,
    seasonId: makeSeasonId(1),
    seasonName: 'Season 1',
  },
}

const ACTIONS: Record<StaffActionKind, StaffAction> = {
  [StaffActionKind.AvatarRemoval]: { ...BASE, kind: StaffActionKind.AvatarRemoval, details: {} },
  [StaffActionKind.PermissionEdit]: {
    ...BASE,
    kind: StaffActionKind.PermissionEdit,
    details: { previous: DEFAULT_PERMISSIONS, updated: DEFAULT_PERMISSIONS },
  },
  [StaffActionKind.StaffBadgeChange]: {
    ...BASE,
    kind: StaffActionKind.StaffBadgeChange,
    details: { staffBadge: true },
  },
  [StaffActionKind.ChannelKick]: { ...BASE, ...CHANNEL, kind: StaffActionKind.ChannelKick },
  [StaffActionKind.ChannelBan]: { ...BASE, ...CHANNEL, kind: StaffActionKind.ChannelBan },
  [StaffActionKind.ChannelUnban]: { ...BASE, ...CHANNEL, kind: StaffActionKind.ChannelUnban },
  [StaffActionKind.ChatMessageDelete]: {
    ...BASE,
    kind: StaffActionKind.ChatMessageDelete,
    channelId: makeSbChannelId(1),
    messageId: 'm',
    details: { channelName: 'chan', sentAt: 0 },
  },
  [StaffActionKind.ReviewRequestDismissal]: {
    ...BASE,
    kind: StaffActionKind.ReviewRequestDismissal,
    gameId: 'g',
    details: {},
  },
  [StaffActionKind.ChannelRename]: {
    ...BASE,
    kind: StaffActionKind.ChannelRename,
    channelId: makeSbChannelId(1),
    details: { previousName: 'a', newName: 'b' },
  },
  [StaffActionKind.ChannelClose]: { ...BASE, ...CHANNEL, kind: StaffActionKind.ChannelClose },
  [StaffActionKind.ChannelReopen]: { ...BASE, ...CHANNEL, kind: StaffActionKind.ChannelReopen },
  [StaffActionKind.ChannelDelete]: { ...BASE, ...CHANNEL, kind: StaffActionKind.ChannelDelete },
  [StaffActionKind.ChannelOwnershipTransfer]: {
    ...BASE,
    ...CHANNEL,
    kind: StaffActionKind.ChannelOwnershipTransfer,
    targetUserId: makeSbUserId(1),
  },
  [StaffActionKind.LadderHide]: { ...BASE, ...LADDER, kind: StaffActionKind.LadderHide },
  [StaffActionKind.LadderUnhide]: { ...BASE, ...LADDER, kind: StaffActionKind.LadderUnhide },
}

describe('client/users/admin/staff-actions-format', () => {
  test('every kind has a label', () => {
    for (const kind of Object.values(StaffActionKind)) {
      expect(staffActionLabel(ACTIONS[kind])).not.toBe('')
    }
  })

  test('the staff badge label follows the value it was set to', () => {
    expect(
      staffActionLabel({
        ...BASE,
        kind: StaffActionKind.StaffBadgeChange,
        details: { staffBadge: true },
      }),
    ).toBe('Staff badge shown')
    expect(
      staffActionLabel({
        ...BASE,
        kind: StaffActionKind.StaffBadgeChange,
        details: { staffBadge: false },
      }),
    ).toBe('Staff badge hidden')
  })

  test('diffPermissions lists granted permissions', () => {
    const changes = diffPermissions(DEFAULT_PERMISSIONS, {
      ...DEFAULT_PERMISSIONS,
      banUsers: true,
      manageNews: true,
    })
    expect(changes).toEqual({ granted: ['Ban users', 'Manage news'], revoked: [] })
    expect(permissionChangeLines(changes)).toEqual(['Granted: Ban users, Manage news'])
  })

  test('diffPermissions lists revoked permissions', () => {
    const changes = diffPermissions(
      { ...DEFAULT_PERMISSIONS, debug: true },
      { ...DEFAULT_PERMISSIONS },
    )
    expect(changes).toEqual({ granted: [], revoked: ['Debug'] })
    expect(permissionChangeLines(changes)).toEqual(['Revoked: Debug'])
  })

  test('diffPermissions lists both granted and revoked permissions', () => {
    const changes = diffPermissions(
      { ...DEFAULT_PERMISSIONS, debug: true },
      { ...DEFAULT_PERMISSIONS, banUsers: true },
    )
    expect(permissionChangeLines(changes)).toEqual(['Granted: Ban users', 'Revoked: Debug'])
  })

  test('diffPermissions reports no change when nothing differs', () => {
    const changes = diffPermissions(DEFAULT_PERMISSIONS, { ...DEFAULT_PERMISSIONS })
    expect(changes).toEqual({ granted: [], revoked: [] })
    expect(permissionChangeLines(changes)).toEqual(['No change'])
  })

  test('showingNewestText gives the shown and total counts', () => {
    expect(showingNewestText(100, 134)).toBe('Showing the newest 100 of 134')
  })
})
