import { Fragment, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { UserGamesRefundSummary } from '../../../common/games/games'
import { urlPath } from '../../../common/urls'
import { banReasonToStaffLabel } from '../../../common/users/ban-reasons'
import {
  ALL_RESTRICTION_KINDS,
  RESTRICTION_REASONS_BY_KIND,
  RestrictionKind,
  restrictionReasonToLabel,
} from '../../../common/users/restrictions'
import { SbUser, SelfUserJson } from '../../../common/users/sb-user'
import { SbUserId } from '../../../common/users/sb-user-id'
import {
  AdminUnbanUserResponse,
  BanHistoryEntryJson,
  banSourceToLabel,
  UserRestrictionHistoryJson,
} from '../../../common/users/user-network'
import { useSelfPermissions, useSelfUser } from '../../auth/auth-utils'
import { openDialog } from '../../dialogs/action-creators'
import { DialogType } from '../../dialogs/dialog-type'
import { useForm, useFormCallbacks } from '../../forms/form-hook'
import { useFormat } from '../../i18n/locale-formats'
import { FilledButton, OutlinedButton, TextButton } from '../../material/button'
import { SelectOption } from '../../material/select/option'
import { Select } from '../../material/select/select'
import { TextField } from '../../material/text-field'
import { push } from '../../navigation/routing'
import { LoadingDotsArea } from '../../progress/dots'
import { useNow } from '../../react/date-hooks'
import { useAppDispatch } from '../../redux-hooks'
import { bodyLarge, BodyMedium, bodyMedium, labelMedium, TitleLarge } from '../../styles/typography'
import {
  adminApplyRestriction,
  adminBanUser,
  adminGetUserBanHistory,
  adminGetUserRestrictions,
  adminLiftRestriction,
  adminRefundUserGames,
  adminUnbanUser,
} from '../action-creators'
import { ConnectedUsername } from '../connected-username'
import { LadderVisibility } from './ladder-visibility'
import {
  openPunishmentRowBackground,
  PunishmentContextPanel,
  punishmentContextSurface,
  PunishmentContextToggle,
} from './punishment-context'
import { PunishmentDuration } from './punishment-durations'
import {
  BanFormModel,
  describeGamesRefund,
  RestrictionFormModel,
  toBanRequest,
  toRestrictionRequest,
  validateCustomEndTime,
} from './punishment-form'
import {
  AdminNotesField,
  banDateFormat,
  BanReasonFields,
  DurationFields,
  RefundGamesCheckBox,
  RestrictionReasonSelect,
} from './punishment-form-fields'
import {
  PunishmentOriginChip,
  PunishmentOriginLinks,
  usePunishmentOrigin,
} from './punishment-origin'

const AdminSection = styled.div`
  block-size: min-content;
  padding: 16px 16px 0;
  margin-bottom: 32px;

  border: 1px solid var(--theme-outline-variant);
  border-radius: 4px;
`

const PageActions = styled.div`
  margin-bottom: 16px;

  display: flex;
  justify-content: flex-end;
  gap: 8px;
`

const LoadingError = styled.div`
  ${bodyLarge};
  width: 100%;
  margin-top: 40px;
  margin-bottom: 48px;
`

const BanTable = styled.table`
  width: 100%;
  table-layout: fixed;

  text-align: left;
  margin: 16px 0 32px;

  th,
  td {
    ${bodyMedium};

    padding: 4px;

    border: 1px solid var(--theme-outline-variant);
    overflow: hidden;
    text-overflow: ellipsis;
    vertical-align: top;
  }

  th {
    ${labelMedium};
    color: var(--theme-on-surface-variant);
  }
`

const BanRow = styled.tr<{ $expired?: boolean; $open?: boolean }>`
  color: ${props =>
    !props.$expired
      ? 'var(--theme-on-surface)'
      : 'rgb(from var(--theme-on-surface) r g b / var(--theme-disabled-opacity))'};

  ${props =>
    props.$open
      ? css`
          && > td {
            background-color: ${openPunishmentRowBackground};
            border-bottom-style: hidden;
          }
        `
      : ''}
`

const ToggleHeaderCell = styled.th`
  width: 56px;
`

const ToggleCell = styled.td`
  && {
    padding: 4px;
    text-align: center;
    overflow: visible;
  }
`

/** Holds a row's context panel, spanning every column of the table under the row. */
const ContextPanelCell = styled.td`
  && {
    ${punishmentContextSurface};
    border-top-style: hidden;
    white-space: normal;
    text-overflow: clip;
  }
`

/** Tracks which of a table's rows have their context panel open, by the row's punishment ID. */
function useOpenRows(): [isOpen: (id: string) => boolean, toggle: (id: string) => void] {
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set())
  return [
    id => openIds.has(id),
    id =>
      setOpenIds(prev => {
        const next = new Set(prev)
        if (next.has(id)) {
          next.delete(id)
        } else {
          next.add(id)
        }
        return next
      }),
  ]
}

const RefundGamesSection = styled.div`
  margin: 24px 0;
`

const RefundGamesText = styled.div`
  ${bodyMedium};
  margin: 8px 0 16px;
  color: var(--theme-on-surface-variant);
`

const GamesRefundText = styled.div`
  ${bodyMedium};
  margin-top: 8px;
`

const GamesRefundFailure = styled.span`
  color: var(--theme-error);
`

const EmptyState = styled.td`
  ${bodyLarge};
  color: var(--theme-on-surface-variant);
`

const BAN_FORM_DEFAULTS: BanFormModel = {
  duration: PunishmentDuration.OneDay,
  endTime: '',
  reasonKind: '',
  reason: '',
  adminNotes: '',
  refundGames: false,
}

interface UnbanFormModel {
  reason?: string
}

const UNBAN_FORM_DEFAULTS: UnbanFormModel = {
  reason: '',
}

const RESTRICTION_FORM_DEFAULTS: RestrictionFormModel = {
  kind: RestrictionKind.Chat,
  duration: PunishmentDuration.OneDay,
  endTime: '',
  reason: RESTRICTION_REASONS_BY_KIND[RestrictionKind.Chat][0],
  adminNotes: '',
}

export interface AdminPunishmentsPageProps {
  user: SbUser
}

export function AdminPunishmentsPage({ user }: AdminPunishmentsPageProps) {
  const selfUser = useSelfUser()!

  return (
    <>
      <PageActions>
        <OutlinedButton
          label='View in moderation feed'
          onClick={() => push(urlPath`/admin/moderation-actions/bans?userId=${user.id}`)}
        />
      </PageActions>
      <AdminAvatarSection user={user} />
      <BanHistory user={user} selfUser={selfUser} />
      <RestrictionHistory user={user} selfUser={selfUser} />
      <AdminSection data-testid='ladder-visibility-section'>
        <TitleLarge>Ladder visibility</TitleLarge>
        <LadderVisibility key={user.id} userId={user.id} isSelf={user.id === selfUser.id} />
      </AdminSection>
    </>
  )
}

function AdminAvatarSection({ user }: { user: SbUser }) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()

  const onRemoveAvatarClick = () => {
    dispatch(openDialog({ type: DialogType.RemoveUserAvatar, initData: { userId: user.id } }))
  }

  return (
    <AdminSection data-testid='avatar-section'>
      <TitleLarge>{t('users.admin.avatar.title', 'Avatar')}</TitleLarge>
      {user.avatarUrl ? (
        <>
          <BodyMedium>
            {t(
              'users.admin.avatar.description',
              "Permanently remove this user's avatar. This can't be undone.",
            )}
          </BodyMedium>
          <FilledButton
            label={t('users.profile.admin.removeAvatarAction', 'Remove avatar')}
            onClick={onRemoveAvatarClick}
          />
        </>
      ) : (
        <BodyMedium>
          {t('users.admin.avatar.none', 'This user does not have an avatar set.')}
        </BodyMedium>
      )}
    </AdminSection>
  )
}

function BanHistory({ user, selfUser }: { user: SbUser; selfUser: SelfUserJson }) {
  const dispatch = useAppDispatch()
  const selfPermissions = useSelfPermissions()
  const { gameId, gameReportId } = usePunishmentOrigin()
  const [banHistory, setBanHistory] = useState<ReadonlyDeep<BanHistoryEntryJson[]>>()
  const [unbanResult, setUnbanResult] = useState<ReadonlyDeep<AdminUnbanUserResponse>>()
  const [gamesRefund, setGamesRefund] = useState<GamesRefundState>()

  const [requestError, setRequestError] = useState<Error>()
  const cancelLoadRef = useRef(new AbortController())

  const userId = user.id
  const isSelf = userId === selfUser.id
  const canRefundGames = !!selfPermissions?.manageGameReports

  const refundGames = () => {
    setGamesRefund({ status: 'running' })
    dispatch(
      adminRefundUserGames(userId, {
        onSuccess: summary => setGamesRefund({ status: 'done', summary }),
        onError: error => setGamesRefund({ status: 'failed', error }),
      }),
    )
  }

  const now = useNow(60_000)

  useEffect(() => {
    cancelLoadRef.current.abort()
    const abortController = new AbortController()
    cancelLoadRef.current = abortController

    dispatch(
      adminGetUserBanHistory(userId, {
        signal: abortController.signal,
        onStart: () => {
          setBanHistory(undefined)
          setUnbanResult(undefined)
          setGamesRefund(undefined)
        },
        onSuccess: response => {
          setRequestError(undefined)
          setBanHistory(response.bans)
        },
        onError: err => setRequestError(err),
      }),
    )

    return () => {
      abortController.abort()
    }
  }, [userId, dispatch])

  return (
    <AdminSection data-testid='ban-history-section'>
      <TitleLarge>Ban history</TitleLarge>
      {requestError ? <LoadingError>{requestError.message}</LoadingError> : null}
      {banHistory === undefined ? (
        <LoadingDotsArea />
      ) : (
        <BanHistoryList banHistory={banHistory} now={now} />
      )}
      {!isSelf ? (
        <>
          <BanUserForm
            key={`form-${userId}`}
            model={BAN_FORM_DEFAULTS}
            canRefundGames={canRefundGames}
            onSubmit={model => {
              dispatch(
                adminBanUser(
                  {
                    userId,
                    ...toBanRequest(model),
                    gameId,
                    gameReportId,
                  },
                  {
                    onSuccess: response => {
                      setBanHistory(history => {
                        if (!history?.some(b => b.id === response.ban.id)) {
                          return [response.ban].concat(history || [])
                        }

                        return history
                      })
                      setRequestError(undefined)
                      // A separate request, so a slow or failed refund can't make the ban look
                      // like it failed, and the refund can be retried on its own.
                      if (model.refundGames && canRefundGames) {
                        refundGames()
                      }
                    },
                    onError: err => setRequestError(err),
                  },
                ),
              )
            }}
          />
          {canRefundGames ? <RefundGamesForm state={gamesRefund} onRefund={refundGames} /> : null}
          <UnbanUserForm
            key={`unban-form-${userId}`}
            model={UNBAN_FORM_DEFAULTS}
            onSubmit={model => {
              dispatch(
                adminUnbanUser(
                  {
                    userId,
                    reason: model.reason?.length ? model.reason : undefined,
                  },
                  {
                    onSuccess: response => {
                      const lifted = new Map(response.bans.map(b => [b.id, b]))
                      setBanHistory(history => history?.map(b => lifted.get(b.id) ?? b))
                      setRequestError(undefined)
                      setUnbanResult(response)
                    },
                    onError: err => setRequestError(err),
                  },
                ),
              )
            }}
          />
          {unbanResult ? <UnbanResult result={unbanResult} userId={userId} /> : null}
        </>
      ) : null}
    </AdminSection>
  )
}

type GamesRefundState =
  | { status: 'running' }
  | { status: 'done'; summary: UserGamesRefundSummary }
  | { status: 'failed'; error: Error }

function RefundGamesForm({
  state,
  onRefund,
}: {
  state: GamesRefundState | undefined
  onRefund: () => void
}) {
  return (
    <RefundGamesSection>
      <TitleLarge>Refund games</TitleLarge>
      <RefundGamesText>
        Refunds the points other players lost in every current-season ranked game this player
        played, e.g. for a player who was banned without refunding. Games already refunded are
        skipped. This can't be undone.
      </RefundGamesText>
      <FilledButton
        label='Refund points'
        tabIndex={0}
        disabled={state?.status === 'running'}
        onClick={onRefund}
      />
      {state ? <GamesRefundResult state={state} /> : null}
    </RefundGamesSection>
  )
}

function GamesRefundResult({ state }: { state: GamesRefundState }) {
  switch (state.status) {
    case 'running':
      return <GamesRefundText>Refunding points…</GamesRefundText>
    case 'failed':
      return (
        <GamesRefundText>
          <GamesRefundFailure>
            {`Refunding points failed: ${state.error.message}. Games refunded so far stay ` +
              'refunded, so refunding again finishes the rest.'}
          </GamesRefundFailure>
        </GamesRefundText>
      )
    case 'done': {
      const { summary } = state
      return (
        <GamesRefundText>
          {describeGamesRefund(summary)}
          {summary.failedGames ? (
            <GamesRefundFailure>
              {` ${summary.failedGames} game(s) failed to refund; refunding again retries them.`}
            </GamesRefundFailure>
          ) : null}
        </GamesRefundText>
      )
    }
    default:
      return state satisfies never
  }
}

function UnbanResult({
  result,
  userId,
}: {
  result: ReadonlyDeep<AdminUnbanUserResponse>
  userId: SbUserId
}) {
  const otherUsers = result.unbannedUsers.filter(id => id !== userId)

  return (
    <BodyMedium>
      {result.bans.length
        ? `Lifted ${result.bans.length} ban(s) on this account`
        : 'This account had no active ban'}
      {` and expired ${result.liftedIdentifierBans} identifier ban(s).`}
      {otherUsers.length ? (
        <>
          {' Connected accounts also unbanned: '}
          {otherUsers.map((id, i) => (
            <span key={id}>
              {i > 0 ? ', ' : ''}
              <ConnectedUsername userId={id} />
            </span>
          ))}
        </>
      ) : null}
    </BodyMedium>
  )
}

const TimeCell = styled.td`
  width: 192px;
`

const UsernameCell = styled.td`
  width: 96px;
`

const OriginCell = styled.td`
  width: 112px;
`

function BanHistoryList({
  banHistory,
  now,
}: {
  banHistory: ReadonlyDeep<BanHistoryEntryJson[]>
  now: number
}) {
  const { t } = useTranslation()
  const banDateFormatter = useFormat(banDateFormat)
  const [isOpen, toggleOpen] = useOpenRows()
  return (
    <BanTable>
      <thead>
        <tr>
          <TimeCell as='th'>Start time</TimeCell>
          <TimeCell as='th'>End time</TimeCell>
          <UsernameCell as='th'>Banned by</UsernameCell>
          <th>Reason</th>
          <th>Admin notes</th>
          <th>Unbanned</th>
          <OriginCell as='th'>Started from</OriginCell>
          <ToggleHeaderCell aria-hidden='true' />
        </tr>
      </thead>
      <tbody>
        {banHistory.length ? (
          banHistory.map(b => (
            <Fragment key={b.id}>
              <BanRow $expired={b.startTime <= now && b.endTime <= now} $open={isOpen(b.id)}>
                <TimeCell>{banDateFormatter.format(b.startTime)}</TimeCell>
                <TimeCell>{banDateFormatter.format(b.endTime)}</TimeCell>
                <UsernameCell>
                  {b.bannedBy !== undefined ? (
                    <ConnectedUsername userId={b.bannedBy} />
                  ) : (
                    <span>- {banSourceToLabel(b.source).toLowerCase()} -</span>
                  )}
                  {b.cascadedFrom !== undefined ? (
                    <div>
                      Linked to <ConnectedUsername userId={b.cascadedFrom} />
                    </div>
                  ) : null}
                </UsernameCell>
                <td>{banReasonToStaffLabel(b, t) ?? ''}</td>
                <td>{b.adminNotes ?? ''}</td>
                <td>
                  {b.unbannedBy !== undefined || b.unbannedAt !== undefined ? (
                    <>
                      <div>
                        {b.unbannedBy !== undefined ? (
                          <ConnectedUsername userId={b.unbannedBy} />
                        ) : (
                          <span>- system -</span>
                        )}
                        {b.unbannedAt !== undefined
                          ? ` ${banDateFormatter.format(b.unbannedAt)}`
                          : ''}
                      </div>
                      {b.unbanReason !== undefined ? <div>{b.unbanReason}</div> : null}
                    </>
                  ) : null}
                </td>
                <OriginCell>
                  <PunishmentOriginLinks gameId={b.gameId} gameReportId={b.gameReportId} />
                </OriginCell>
                <ToggleCell>
                  <PunishmentContextToggle
                    expanded={isOpen(b.id)}
                    onToggle={() => toggleOpen(b.id)}
                  />
                </ToggleCell>
              </BanRow>
              {isOpen(b.id) ? (
                <tr>
                  <ContextPanelCell colSpan={8}>
                    <PunishmentContextPanel kind='ban' id={b.id} />
                  </ContextPanelCell>
                </tr>
              ) : null}
            </Fragment>
          ))
        ) : (
          <BanRow>
            <EmptyState colSpan={8}>No bans found</EmptyState>
          </BanRow>
        )}
      </tbody>
    </BanTable>
  )
}

export function BanUserForm({
  model,
  canRefundGames,
  onSubmit,
}: {
  model: BanFormModel
  /** Whether the admin may also refund the points players lost in the banned player's games. */
  canRefundGames: boolean
  onSubmit: (model: ReadonlyDeep<BanFormModel>) => void
}) {
  const { submit, bindCheckable, bindInput, bindCustom, form } = useForm<BanFormModel>(model, {
    endTime: validateCustomEndTime,
  })

  useFormCallbacks(form, {
    onSubmit,
  })

  return (
    <form noValidate={true} onSubmit={submit}>
      <TitleLarge>Ban user</TitleLarge>
      <DurationFields duration={bindCustom('duration')} endTime={bindInput('endTime')} />
      <BanReasonFields reasonKind={bindCustom('reasonKind')} reason={bindInput('reason')} />
      <AdminNotesField notes={bindInput('adminNotes')} maxLength={500} />
      {canRefundGames ? (
        <RefundGamesCheckBox
          refundGames={bindCheckable('refundGames')}
          hint={
            'Runs Refund games (below) once the ban goes through: their opponents and teammates ' +
            'get back the ranked and league points they lost this season.'
          }
        />
      ) : null}
      <PunishmentOriginChip />
      <FilledButton label='Ban' tabIndex={0} onClick={submit} />
    </form>
  )
}

function UnbanUserForm({
  model,
  onSubmit,
}: {
  model: UnbanFormModel
  onSubmit: (model: ReadonlyDeep<UnbanFormModel>) => void
}) {
  const { submit, bindInput, form } = useForm<UnbanFormModel>(model, {})

  useFormCallbacks(form, {
    onSubmit,
  })

  return (
    <form noValidate={true} onSubmit={submit}>
      <TitleLarge>Unban user</TitleLarge>
      <BodyMedium>
        Lifts every active ban on this account and on any accounts connected to it by shared
        identifiers, and clears the machine bans on their identifiers so they won't be flagged for
        ban evasion.
      </BodyMedium>
      <TextField
        {...bindInput('reason')}
        label='Notes (optional, admin-only)'
        floatingLabel={true}
        inputProps={{
          tabIndex: 0,
          autoCapitalize: 'off',
          autoComplete: 'off',
          autoCorrect: 'off',
          spellCheck: false,
        }}
      />
      <FilledButton label='Unban' tabIndex={0} onClick={submit} />
    </form>
  )
}

function RestrictionHistory({ user, selfUser }: { user: SbUser; selfUser: SelfUserJson }) {
  const dispatch = useAppDispatch()
  const { gameId, gameReportId } = usePunishmentOrigin()
  const [restrictionHistory, setRestrictionHistory] =
    useState<ReadonlyDeep<UserRestrictionHistoryJson[]>>()

  const [requestError, setRequestError] = useState<Error>()
  const cancelLoadRef = useRef(new AbortController())

  const userId = user.id
  const isSelf = userId === selfUser.id

  const now = useNow(60_000)

  useEffect(() => {
    cancelLoadRef.current.abort()
    const abortController = new AbortController()
    cancelLoadRef.current = abortController

    dispatch(
      adminGetUserRestrictions(userId, {
        signal: abortController.signal,
        onStart: () => {
          setRestrictionHistory(undefined)
        },
        onSuccess: response => {
          setRequestError(undefined)
          setRestrictionHistory(response.restrictions)
        },
        onError: err => setRequestError(err),
      }),
    )

    return () => {
      abortController.abort()
    }
  }, [userId, dispatch])

  return (
    <AdminSection data-testid='restriction-history-section'>
      <TitleLarge>Restriction history</TitleLarge>
      {requestError ? <LoadingError>{requestError.message}</LoadingError> : null}
      {restrictionHistory === undefined ? (
        <LoadingDotsArea />
      ) : (
        <RestrictionHistoryList
          restrictionHistory={restrictionHistory}
          now={now}
          onLift={
            isSelf
              ? undefined
              : (kind, reason, onDone) => {
                  dispatch(
                    adminLiftRestriction(
                      { userId, kind, reason },
                      {
                        onSuccess: response => {
                          const lifted = new Map(response.restrictions.map(r => [r.id, r]))
                          setRestrictionHistory(history => history?.map(r => lifted.get(r.id) ?? r))
                          setRequestError(undefined)
                          onDone()
                        },
                        onError: err => {
                          setRequestError(err)
                          onDone()
                        },
                      },
                    ),
                  )
                }
          }
        />
      )}
      {!isSelf ? (
        <RestrictUserForm
          key={`restriction-form-${userId}`}
          model={RESTRICTION_FORM_DEFAULTS}
          onSubmit={model => {
            dispatch(
              adminApplyRestriction(
                {
                  userId,
                  ...toRestrictionRequest(model),
                  gameId,
                  gameReportId,
                },
                {
                  onSuccess: response => {
                    setRestrictionHistory(history => {
                      if (!history?.some(r => r.id === response.restriction.id)) {
                        return [response.restriction].concat(history || [])
                      }

                      return history
                    })
                    setRequestError(undefined)
                  },
                  onError: err => setRequestError(err),
                },
              ),
            )
          }}
        />
      ) : null}
    </AdminSection>
  )
}

const RestrictionKindCell = styled.td`
  width: 96px;
`

const RestrictionReasonCell = styled.td`
  width: 112px;
`

type LiftRestrictionHandler = (
  kind: RestrictionKind,
  reason: string | undefined,
  onDone: () => void,
) => void

function RestrictionHistoryList({
  restrictionHistory,
  now,
  onLift,
}: {
  restrictionHistory: ReadonlyDeep<UserRestrictionHistoryJson[]>
  now: number
  /** Called to lift a restriction kind. Lift actions are hidden when this is undefined. */
  onLift?: LiftRestrictionHandler
}) {
  const { t } = useTranslation()
  const banDateFormatter = useFormat(banDateFormat)
  const [isOpen, toggleOpen] = useOpenRows()
  return (
    <BanTable>
      <thead>
        <tr>
          <RestrictionKindCell as='th'>Kind</RestrictionKindCell>
          <TimeCell as='th'>Start time</TimeCell>
          <TimeCell as='th'>End time</TimeCell>
          <UsernameCell as='th'>Restricted by</UsernameCell>
          <RestrictionReasonCell as='th'>Reason</RestrictionReasonCell>
          <th>Admin notes</th>
          <th>Lifted</th>
          <OriginCell as='th'>Started from</OriginCell>
          <ToggleHeaderCell aria-hidden='true' />
        </tr>
      </thead>
      <tbody>
        {restrictionHistory.length ? (
          restrictionHistory.map(r => (
            <Fragment key={r.id}>
              <BanRow $expired={r.startTime <= now && r.endTime <= now} $open={isOpen(r.id)}>
                <RestrictionKindCell>{r.kind}</RestrictionKindCell>
                <TimeCell>{banDateFormatter.format(r.startTime)}</TimeCell>
                <TimeCell>{banDateFormatter.format(r.endTime)}</TimeCell>
                <UsernameCell>
                  {r.restrictedBy !== undefined ? (
                    <ConnectedUsername userId={r.restrictedBy} />
                  ) : (
                    <span>- system -</span>
                  )}
                </UsernameCell>
                <RestrictionReasonCell>
                  {r.reason !== undefined ? restrictionReasonToLabel(r.reason, t) : ''}
                </RestrictionReasonCell>
                <td>{r.adminNotes ?? ''}</td>
                <td>
                  <RestrictionLiftCell restriction={r} now={now} onLift={onLift} />
                </td>
                <OriginCell>
                  <PunishmentOriginLinks gameId={r.gameId} gameReportId={r.gameReportId} />
                </OriginCell>
                <ToggleCell>
                  <PunishmentContextToggle
                    expanded={isOpen(r.id)}
                    onToggle={() => toggleOpen(r.id)}
                  />
                </ToggleCell>
              </BanRow>
              {isOpen(r.id) ? (
                <tr>
                  <ContextPanelCell colSpan={9}>
                    <PunishmentContextPanel kind='restriction' id={r.id} />
                  </ContextPanelCell>
                </tr>
              ) : null}
            </Fragment>
          ))
        ) : (
          <BanRow>
            <EmptyState colSpan={9}>No restrictions found</EmptyState>
          </BanRow>
        )}
      </tbody>
    </BanTable>
  )
}

function RestrictionLiftCell({
  restriction: r,
  now,
  onLift,
}: {
  restriction: ReadonlyDeep<UserRestrictionHistoryJson>
  now: number
  onLift?: LiftRestrictionHandler
}) {
  const banDateFormatter = useFormat(banDateFormat)
  if (r.liftedAt !== undefined) {
    return (
      <>
        <div>
          {r.liftedBy !== undefined ? (
            <ConnectedUsername userId={r.liftedBy} />
          ) : (
            <span>- system -</span>
          )}
          {` ${banDateFormatter.format(r.liftedAt)}`}
        </div>
        {r.liftReason !== undefined ? <div>{r.liftReason}</div> : null}
      </>
    )
  }

  return onLift && r.endTime > now ? <LiftRestrictionAction kind={r.kind} onLift={onLift} /> : null
}

const LiftForm = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
`

const LiftButtons = styled.div`
  display: flex;
  gap: 4px;
`

function LiftRestrictionAction({
  kind,
  onLift,
}: {
  kind: RestrictionKind
  onLift: LiftRestrictionHandler
}) {
  const [expanded, setExpanded] = useState(false)
  const [note, setNote] = useState('')
  const [lifting, setLifting] = useState(false)

  if (!expanded) {
    return <TextButton label='Lift' onClick={() => setExpanded(true)} />
  }

  return (
    <LiftForm>
      <div>
        Ends every active {kind} restriction on this account and on accounts connected to it.
      </div>
      <TextField
        value={note}
        onChange={event => setNote(event.target.value)}
        label='Notes (optional, admin-only)'
        dense={true}
        allowErrors={false}
        maxLength={500}
        disabled={lifting}
        inputProps={{
          autoCapitalize: 'off',
          autoComplete: 'off',
          autoCorrect: 'off',
          spellCheck: false,
        }}
      />
      <LiftButtons>
        <TextButton
          label='Lift'
          disabled={lifting}
          onClick={() => {
            setLifting(true)
            onLift(kind, note.trim().length ? note.trim() : undefined, () => setLifting(false))
          }}
        />
        <TextButton label='Cancel' disabled={lifting} onClick={() => setExpanded(false)} />
      </LiftButtons>
    </LiftForm>
  )
}

function RestrictUserForm({
  model,
  onSubmit,
}: {
  model: RestrictionFormModel
  onSubmit: (model: ReadonlyDeep<RestrictionFormModel>) => void
}) {
  const { submit, bindInput, bindCustom, getInputValue, setInputValue, form } =
    useForm<RestrictionFormModel>(model, {
      endTime: validateCustomEndTime,
    })

  useFormCallbacks(form, {
    onSubmit,
  })

  const kind = getInputValue('kind')

  return (
    <form noValidate={true} onSubmit={submit}>
      <TitleLarge>Restrict user</TitleLarge>
      <Select
        {...bindCustom('kind')}
        label='Restriction type'
        tabIndex={0}
        onChange={(value: RestrictionKind) => {
          bindCustom('kind').onChange(value)
          // Reasons are per-kind: reset to the new kind's first preset, or clear it entirely for
          // kinds that don't use a reason (e.g. reporting).
          const newReasons = RESTRICTION_REASONS_BY_KIND[value]
          setInputValue('reason', newReasons.length ? newReasons[0] : undefined)
        }}>
        {ALL_RESTRICTION_KINDS.map(kind => (
          <SelectOption key={kind} value={kind} text={kind} />
        ))}
      </Select>
      <DurationFields duration={bindCustom('duration')} endTime={bindInput('endTime')} />
      <RestrictionReasonSelect kind={kind} reason={bindCustom('reason')} />
      <AdminNotesField notes={bindInput('adminNotes')} />
      <PunishmentOriginChip />
      <FilledButton label='Apply restriction' tabIndex={0} onClick={submit} />
    </form>
  )
}
