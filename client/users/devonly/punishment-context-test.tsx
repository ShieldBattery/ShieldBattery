import { useEffect } from 'react'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import {
  PunishmentContext,
  PunishmentContextKind,
  PunishmentContextReport,
  StoredGameReportReason,
  StoredGameReportResolution,
} from '../../../common/punishment-context'
import { RestrictionKind } from '../../../common/users/restrictions'
import { SbUser } from '../../../common/users/sb-user'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { useAppDispatch, useAppSelector } from '../../redux-hooks'
import { TitleMedium } from '../../styles/typography'
import {
  punishmentContextSurface,
  PunishmentContextView,
  PunishmentContextViewState,
} from '../admin/punishment-context'

const Root = styled.div`
  max-width: 1152px;
  padding: 16px;

  display: flex;
  flex-direction: column;
  gap: 16px;
`

const Surface = styled.div`
  ${punishmentContextSurface};
  border-radius: 4px;
`

const ADMIN = makeSbUserId(990001)
const SUBJECT = makeSbUserId(990002)
const LINKED = makeSbUserId(990003)
const REPORTERS = [990004, 990005, 990006, 990007].map(makeSbUserId)

const FIXTURE_USERS: SbUser[] = [
  { id: ADMIN, name: 'fixture-admin', created: 0 },
  { id: SUBJECT, name: 'fixture-subject', created: 0 },
  { id: LINKED, name: 'Stardust', created: 0 },
  ...REPORTERS.map((id, i) => ({ id, name: `fixture-reporter-${i + 1}`, created: 0 })),
]

const START = new Date(2026, 11, 2, 15, 0).getTime()
const PERIOD_START = new Date(2026, 10, 29, 13, 0).getTime()
const HOUR = 60 * 60 * 1000

const REASONS: StoredGameReportReason[] = ['cheating', 'abusive_chat', 'griefing', 'cheating']
const RESOLUTIONS: Array<StoredGameReportResolution | undefined> = [
  'actioned',
  'duplicate',
  'dismissed',
  'actioned',
  undefined,
]
const NOTES = [
  'Maphack confirmed from the replay: scouted hidden expansions with nothing nearby.',
  "Same game as another player's report.",
  'Ordinary loss, no sign of throwing.',
  'Attacked cloaked units through fog with no detection.',
]
const LONG_NOTE =
  'Long tirade in all-chat from about 12:40 into the game, including threats against the ' +
  "reporter's account and more insults after being asked to stop."

function notesFor(index: number) {
  return index === 10 ? LONG_NOTE : NOTES[index % NOTES.length]
}

function makeReports(count: number, firstId = 1): PunishmentContextReport[] {
  return Array.from({ length: count }, (_, i) => {
    const resolution = RESOLUTIONS[i % RESOLUTIONS.length]
    return {
      id: `report-${firstId + i}`,
      reason: REASONS[i % REASONS.length],
      createdAt: START - (i + 1) * 5 * HOUR,
      otherUserId: REPORTERS[i % REPORTERS.length],
      resolution,
      resolverId: resolution ? ADMIN : undefined,
      resolutionNotes: resolution ? notesFor(i) : undefined,
    }
  })
}

const FULL_BAN: ReadonlyDeep<PunishmentContext> = {
  kind: 'ban',
  id: 'ban-1',
  userId: SUBJECT,
  subjectId: SUBJECT,
  startTime: START,
  periodStart: PERIOD_START,
  periodEnd: START,
  nextPunishmentStart: START + 24 * HOUR,
  gameReportId: 'report-1',
  earlier: { total: 1, latest: [new Date(2026, 10, 27, 9, 0).getTime()] },
  linkedAccounts: [LINKED],
  reports: {
    total: 14,
    byReason: [
      { reason: 'cheating', count: 6 },
      { reason: 'abusive_chat', count: 5 },
      { reason: 'griefing', count: 3 },
    ],
    byResolution: [
      { resolution: 'actioned', count: 7 },
      { resolution: 'dismissed', count: 4 },
      { resolution: 'duplicate', count: 2 },
      { resolution: undefined, count: 1 },
    ],
    rows: makeReports(14),
  },
  refunds: {
    total: 2,
    rows: [
      { gameId: 'game-1', refundedBy: ADMIN, refundedAt: START + 60_000, playersRefunded: 3 },
      { gameId: 'game-2', refundedAt: START + 60_000, playersRefunded: 1 },
    ],
  },
  manualResolutions: {
    total: 1,
    rows: [{ gameId: 'game-3', resolvedBy: ADMIN, resolvedAt: START - 52 * HOUR }],
  },
}

const MANY_REPORTS: ReadonlyDeep<PunishmentContext> = {
  ...FULL_BAN,
  reports: {
    ...FULL_BAN.reports,
    total: 34,
    byReason: [
      { reason: 'cheating', count: 15 },
      { reason: 'abusive_chat', count: 12 },
      { reason: 'griefing', count: 7 },
    ],
    rows: makeReports(20),
  },
}

const NO_REPORT_ACCESS: ReadonlyDeep<PunishmentContext> = {
  ...FULL_BAN,
  reports: { ...FULL_BAN.reports, rows: undefined },
}

const LINKED_ROW: ReadonlyDeep<PunishmentContext> = {
  ...FULL_BAN,
  id: 'ban-2',
  userId: LINKED,
  earlier: { total: 0, latest: [] },
  linkedAccounts: [SUBJECT],
}

const CARRIED_OVER_ROW: ReadonlyDeep<PunishmentContext> = {
  ...LINKED_ROW,
  id: 'ban-4',
  periodEnd: START - 30 * HOUR,
}

const REPORTING_RESTRICTION: ReadonlyDeep<PunishmentContext> = {
  kind: 'restriction',
  id: 'restriction-1',
  restrictionKind: RestrictionKind.Reporting,
  userId: SUBJECT,
  subjectId: SUBJECT,
  startTime: PERIOD_START,
  periodStart: new Date(2026, 10, 28, 11, 0).getTime(),
  periodEnd: PERIOD_START,
  earlier: {
    total: 3,
    latest: [new Date(2026, 9, 3).getTime(), new Date(2025, 11, 30).getTime()],
  },
  linkedAccounts: [],
  reports: {
    total: 9,
    byReason: [
      { reason: 'abusive_chat', count: 4 },
      { reason: 'griefing', count: 3 },
      { reason: 'cheating', count: 2 },
    ],
    byResolution: [
      { resolution: 'actioned', count: 6 },
      { resolution: 'dismissed', count: 2 },
      { resolution: undefined, count: 1 },
    ],
    rows: makeReports(9, 100),
  },
  filedAbusiveReports: {
    total: 6,
    rows: Array.from({ length: 6 }, (_, i) => ({
      id: `filed-${i}`,
      reason: 'cheating',
      createdAt: PERIOD_START - (i + 1) * 3 * HOUR,
      otherUserId: REPORTERS[0],
      resolution: 'abusive',
      resolverId: ADMIN,
      resolutionNotes: 'Retaliation for being reported in the same game.',
    })),
  },
  refunds: { total: 0, rows: [] },
  manualResolutions: { total: 0, rows: [] },
}

const EMPTY_PERIOD: ReadonlyDeep<PunishmentContext> = {
  kind: 'ban',
  id: 'ban-3',
  userId: SUBJECT,
  subjectId: SUBJECT,
  startTime: new Date(2026, 11, 3, 10, 0).getTime(),
  periodEnd: new Date(2026, 11, 3, 10, 0).getTime(),
  earlier: { total: 0, latest: [] },
  linkedAccounts: [],
  reports: { total: 0, byReason: [], byResolution: [], rows: [] },
  refunds: { total: 0, rows: [] },
  manualResolutions: { total: 0, rows: [] },
}

const CASES: Array<{
  title: string
  kind: PunishmentContextKind
  state: PunishmentContextViewState
}> = [
  { title: 'Full ban', kind: 'ban', state: { status: 'loaded', context: FULL_BAN } },
  { title: 'Many reports', kind: 'ban', state: { status: 'loaded', context: MANY_REPORTS } },
  {
    title: 'No report access',
    kind: 'ban',
    state: { status: 'loaded', context: NO_REPORT_ACCESS },
  },
  { title: 'Linked row', kind: 'ban', state: { status: 'loaded', context: LINKED_ROW } },
  {
    title: 'Carried over to a linked account later',
    kind: 'ban',
    state: { status: 'loaded', context: CARRIED_OVER_ROW },
  },
  {
    title: 'Reporting restriction',
    kind: 'restriction',
    state: { status: 'loaded', context: REPORTING_RESTRICTION },
  },
  { title: 'Empty period', kind: 'ban', state: { status: 'loaded', context: EMPTY_PERIOD } },
  { title: 'Loading', kind: 'ban', state: { status: 'loading' } },
  { title: 'Error', kind: 'restriction', state: { status: 'error', onRetry: () => {} } },
]

export function PunishmentContextTest() {
  const dispatch = useAppDispatch()
  // Waiting for the fixture users keeps the names from being requested from the server
  const usersLoaded = useAppSelector(s => s.users.byId.has(SUBJECT))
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
              <Surface>
                <PunishmentContextView kind={c.kind} state={c.state} />
              </Surface>
            </div>
          ))}
    </Root>
  )
}
