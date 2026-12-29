import { useEffect } from 'react'
import styled from 'styled-components'
import { makeSbChannelId } from '../../../common/chat'
import { makeSeasonId, MatchmakingType } from '../../../common/matchmaking'
import { DEFAULT_PERMISSIONS } from '../../../common/users/permissions'
import { SbUser } from '../../../common/users/sb-user'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { StaffAction, StaffActionKind } from '../../../common/users/staff-actions'
import { useAppDispatch, useAppSelector } from '../../redux-hooks'
import { TitleMedium } from '../../styles/typography'
import { StaffActionsList } from '../admin/staff-actions-page'

const Root = styled.div`
  max-width: 1152px;
  padding: 16px;

  display: flex;
  flex-direction: column;
  gap: 24px;
`

const Frame = styled.div`
  padding: 16px;
  border: 1px solid var(--theme-outline-variant);
  border-radius: 4px;
`

const MOD = makeSbUserId(990011)
const OTHER_MOD = makeSbUserId(990012)
const PREVIOUS_OWNER = makeSbUserId(990013)
const BANNER = makeSbUserId(990014)

const FIXTURE_USERS: SbUser[] = [
  { id: MOD, name: 'fixture-moderator', created: 0 },
  { id: OTHER_MOD, name: 'fixture-admin', created: 0 },
  { id: PREVIOUS_OWNER, name: 'FormerOwner', created: 0 },
  { id: BANNER, name: 'fixture-channel-mod', created: 0 },
]

const NOW = new Date(2026, 11, 8, 18, 30).getTime()
const HOUR = 60 * 60 * 1000
const GENERAL = makeSbChannelId(990001)
const LONG_NAME = makeSbChannelId(990002)

const LONG_MESSAGE =
  'This is a very long message that goes on for far longer than anybody should write in a chat ' +
  'channel, repeating itself so the line clamp has something to cut.\n' +
  'Second paragraph with a link-like string that cannot break: ' +
  'https://example.com/' +
  'a'.repeat(120) +
  '\nThird line.\nFourth line.\nFifth line that is hidden by the clamp.\nSixth line.'

const FULL_LIST: StaffAction[] = [
  {
    id: 'a1',
    kind: StaffActionKind.PermissionEdit,
    actorId: OTHER_MOD,
    createdAt: NOW - HOUR,
    details: {
      previous: { ...DEFAULT_PERMISSIONS, debug: true, manageNews: true },
      updated: {
        ...DEFAULT_PERMISSIONS,
        banUsers: true,
        manageGameReports: true,
        manageMaps: true,
      },
    },
  },
  {
    id: 'a2',
    kind: StaffActionKind.PermissionEdit,
    actorId: OTHER_MOD,
    createdAt: NOW - 2 * HOUR,
    details: { previous: DEFAULT_PERMISSIONS, updated: { ...DEFAULT_PERMISSIONS } },
  },
  {
    id: 'a3',
    kind: StaffActionKind.StaffBadgeChange,
    actorId: OTHER_MOD,
    createdAt: NOW - 3 * HOUR,
    details: { staffBadge: true },
  },
  {
    id: 'a4',
    kind: StaffActionKind.StaffBadgeChange,
    actorId: OTHER_MOD,
    createdAt: NOW - 4 * HOUR,
    details: { staffBadge: false },
  },
  {
    id: 'a5',
    kind: StaffActionKind.AvatarRemoval,
    actorId: MOD,
    createdAt: NOW - 5 * HOUR,
    details: {},
  },
  {
    id: 'a6',
    kind: StaffActionKind.ChannelKick,
    actorId: MOD,
    channelId: GENERAL,
    createdAt: NOW - 6 * HOUR,
    reason:
      'Repeatedly posting the same advertisement after being asked to stop by several members, ' +
      'including a very long unbroken link: ' +
      'https://example.com/' +
      'b'.repeat(100),
    details: { channelName: 'general' },
  },
  {
    id: 'a7',
    kind: StaffActionKind.ChannelBan,
    actorId: MOD,
    channelId: LONG_NAME,
    createdAt: NOW - 7 * HOUR,
    details: {
      channelName: 'a-channel-with-a-really-long-name-that-goes-on-and-on-and-on-forever',
    },
  },
  {
    id: 'a8',
    kind: StaffActionKind.ChannelUnban,
    actorId: OTHER_MOD,
    channelId: GENERAL,
    createdAt: NOW - 8 * HOUR,
    reason: 'Appealed and apologised.',
    details: {
      channelName: 'general',
      bannedBy: BANNER,
      banReason: 'Harassing another member in the channel.',
      banTime: NOW - 400 * HOUR,
    },
  },
  {
    id: 'a9',
    kind: StaffActionKind.ChannelUnban,
    actorId: OTHER_MOD,
    channelId: GENERAL,
    createdAt: NOW - 9 * HOUR,
    details: { channelName: 'general' },
  },
  {
    id: 'a10',
    kind: StaffActionKind.ChatMessageDelete,
    actorId: MOD,
    channelId: GENERAL,
    messageId: 'm1',
    createdAt: NOW - 10 * HOUR,
    reason: 'Spam',
    details: {
      channelName: 'general',
      sentAt: NOW - 10 * HOUR - 5 * 60 * 1000,
      message: { type: 'message', text: LONG_MESSAGE },
    },
  },
  {
    id: 'a11',
    kind: StaffActionKind.ChatMessageDelete,
    actorId: MOD,
    channelId: GENERAL,
    messageId: 'm2',
    createdAt: NOW - 11 * HOUR,
    details: {
      channelName: 'general',
      sentAt: NOW - 11 * HOUR - 60 * 1000,
      message: { type: 'message', text: 'Short message.' },
    },
  },
  {
    id: 'a12',
    kind: StaffActionKind.ChatMessageDelete,
    actorId: MOD,
    channelId: GENERAL,
    messageId: 'm3',
    createdAt: NOW - 24 * 100 * HOUR,
    details: { channelName: 'general', sentAt: NOW - 24 * 100 * HOUR - 60 * 1000 },
  },
  {
    id: 'a13',
    kind: StaffActionKind.ChannelOwnershipTransfer,
    actorId: OTHER_MOD,
    channelId: GENERAL,
    createdAt: NOW - 12 * HOUR,
    details: { channelName: 'general', previousOwnerId: PREVIOUS_OWNER },
  },
  {
    id: 'a14',
    kind: StaffActionKind.ChannelOwnershipTransfer,
    channelId: GENERAL,
    createdAt: NOW - 13 * HOUR,
    details: { channelName: 'general' },
  },
  {
    id: 'a15',
    kind: StaffActionKind.ReviewRequestDismissal,
    actorId: OTHER_MOD,
    gameId: 'ed0c5a8b-0000-4000-8000-000000000001',
    createdAt: NOW - 14 * HOUR,
    details: {},
  },
  {
    id: 'a16',
    kind: StaffActionKind.ChannelRename,
    actorId: OTHER_MOD,
    channelId: GENERAL,
    createdAt: NOW - 15 * HOUR,
    details: { previousName: 'old-name', newName: 'general' },
  },
  {
    id: 'a17',
    kind: StaffActionKind.ChannelClose,
    actorId: OTHER_MOD,
    channelId: GENERAL,
    createdAt: NOW - 16 * HOUR,
    details: { channelName: 'general', previousOwnerId: PREVIOUS_OWNER },
  },
  {
    id: 'a18',
    kind: StaffActionKind.ChannelReopen,
    actorId: OTHER_MOD,
    channelId: GENERAL,
    createdAt: NOW - 17 * HOUR,
    details: { channelName: 'general' },
  },
  {
    id: 'a19',
    kind: StaffActionKind.ChannelDelete,
    actorId: OTHER_MOD,
    channelId: GENERAL,
    createdAt: NOW - 18 * HOUR,
    details: { channelName: 'general' },
  },
  {
    id: 'a20',
    kind: StaffActionKind.LadderHide,
    actorId: OTHER_MOD,
    createdAt: NOW - 19 * HOUR,
    reason: 'Traded wins with their own second account.',
    details: {
      matchmakingType: MatchmakingType.Match1v1,
      seasonId: makeSeasonId(990001),
      seasonName: 'Season 4',
    },
  },
  {
    id: 'a21',
    kind: StaffActionKind.LadderUnhide,
    actorId: MOD,
    createdAt: NOW - 20 * HOUR,
    details: {
      matchmakingType: MatchmakingType.Match2v2,
      seasonId: makeSeasonId(990001),
      seasonName: 'Season 4',
    },
  },
]

const CASES: Array<{ title: string; actions: StaffAction[]; total: number }> = [
  { title: 'Every kind', actions: FULL_LIST, total: FULL_LIST.length },
  { title: 'Empty', actions: [], total: 0 },
  { title: 'Capped', actions: FULL_LIST.slice(0, 8), total: 134 },
]

export function StaffActionsTest() {
  const dispatch = useAppDispatch()
  // Waiting for the fixture users keeps the names from being requested from the server
  const usersLoaded = useAppSelector(s => s.users.byId.has(MOD))
  useEffect(() => {
    dispatch({ type: '@users/loadUsers', payload: FIXTURE_USERS })
  }, [dispatch])

  return (
    <Root>
      {!usersLoaded
        ? null
        : CASES.map(c => (
            <div key={c.title}>
              <TitleMedium>{c.title}</TitleMedium>
              <Frame>
                <StaffActionsList actions={c.actions} total={c.total} />
              </Frame>
            </div>
          ))}
    </Root>
  )
}
