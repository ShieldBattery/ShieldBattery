import { ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { UserGamesRefundSummary } from '../../../common/games/games'
import { urlPath } from '../../../common/urls'
import {
  ADMIN_BAN_REASON_KINDS,
  BanReasonKind,
  banReasonKindToLabel,
  banReasonToStaffLabel,
} from '../../../common/users/ban-reasons'
import {
  ALL_RESTRICTION_KINDS,
  RESTRICTION_REASONS_BY_KIND,
  RestrictionKind,
  RestrictionReason,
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
import { dateTimeFormat, useFormat } from '../../i18n/locale-formats'
import { FilledButton, OutlinedButton, TextButton } from '../../material/button'
import { CheckBox } from '../../material/check-box'
import { DateTimeTextField } from '../../material/datetime-text-field'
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
import {
  ALL_PUNISHMENT_DURATIONS,
  presetEndTime,
  PunishmentDuration,
  punishmentDurationToLabel,
} from './punishment-durations'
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

const BanRow = styled.tr<{ $expired?: boolean }>`
  color: ${props =>
    !props.$expired
      ? 'var(--theme-on-surface)'
      : 'rgb(from var(--theme-on-surface) r g b / var(--theme-disabled-opacity))'};
`

const RefundGamesHint = styled.div`
  ${bodyMedium};
  padding-left: 32px;
  margin-bottom: 16px;
  color: var(--theme-on-surface-variant);
`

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

export const banDateFormat = dateTimeFormat({
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: 'numeric',
  minute: '2-digit',
})

interface DurationFormModel {
  duration: PunishmentDuration
  /** Only used when `duration` is `Custom`. */
  endTime: string
}

interface BanFormModel extends DurationFormModel {
  /** The preset reason, or an empty string for a ban given no reason. */
  reasonKind: BanReasonKind | ''
  /** Only used when `reasonKind` is `Other`. */
  reason?: string
  adminNotes?: string
  refundGames: boolean
}

interface UnbanFormModel {
  reason?: string
}

interface RestrictionFormModel extends DurationFormModel {
  kind: RestrictionKind
  reason?: RestrictionReason
  adminNotes?: string
}

const BAN_FORM_DEFAULTS: BanFormModel = {
  duration: PunishmentDuration.OneDay,
  endTime: '',
  reasonKind: '',
  reason: '',
  adminNotes: '',
  refundGames: false,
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

/**
 * Returns the end time (in ms) to submit for a form's chosen duration. Presets are measured from
 * the moment this is called, so it should be called at submit time.
 */
function resolveEndTime({ duration, endTime }: ReadonlyDeep<DurationFormModel>): number {
  return duration === PunishmentDuration.Custom
    ? Date.parse(endTime)
    : presetEndTime(duration, Date.now())
}

function validateCustomEndTime(
  value: string,
  model: ReadonlyDeep<DurationFormModel>,
): string | undefined {
  if (model.duration !== PunishmentDuration.Custom) {
    return undefined
  }
  if (!value || Date.parse(value) <= Date.now()) {
    return 'End time must be in the future'
  }
  return undefined
}

const DurationRow = styled.div`
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 16px;
`

const DurationSelect = styled(Select)`
  width: 200px;
  flex-shrink: 0;
`

const DurationEndPreview = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

function DurationPicker({
  duration,
  onDurationChange,
  endTimeInput,
}: {
  duration: PunishmentDuration
  onDurationChange: (duration: PunishmentDuration) => void
  endTimeInput: ReactNode
}) {
  const now = useNow(15_000)
  const banDateFormatter = useFormat(banDateFormat)

  return (
    <>
      <DurationRow>
        <DurationSelect
          value={duration}
          onChange={onDurationChange}
          label='Length'
          allowErrors={false}
          tabIndex={0}>
          {ALL_PUNISHMENT_DURATIONS.map(d => (
            <SelectOption key={d} value={d} text={punishmentDurationToLabel(d)} />
          ))}
        </DurationSelect>
        {duration !== PunishmentDuration.Custom ? (
          <DurationEndPreview>
            Ends {banDateFormatter.format(presetEndTime(duration, now))}
          </DurationEndPreview>
        ) : null}
      </DurationRow>
      {duration === PunishmentDuration.Custom ? endTimeInput : null}
    </>
  )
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
              const reasonKind = model.reasonKind || undefined
              const reason = model.reason?.trim()
              const adminNotes = model.adminNotes?.trim()
              dispatch(
                adminBanUser(
                  {
                    userId,
                    endTime: resolveEndTime(model),
                    reasonKind,
                    // Only `Other` takes free text: the other presets are shown as their own label
                    reason:
                      reasonKind === BanReasonKind.Other && reason?.length
                        ? reason.slice(0, 500)
                        : undefined,
                    adminNotes: adminNotes?.length ? adminNotes.slice(0, 500) : undefined,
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
          {`Refunded points in ${summary.refundedGames} game(s)`}
          {summary.skippedGames ? `, skipped ${summary.skippedGames} with nothing to refund` : ''}
          {'.'}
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
        </tr>
      </thead>
      <tbody>
        {banHistory.length ? (
          banHistory.map((b, i) => (
            <BanRow key={i} $expired={b.startTime <= now && b.endTime <= now}>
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
            </BanRow>
          ))
        ) : (
          <BanRow>
            <EmptyState colSpan={7}>No bans found</EmptyState>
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
  const { t } = useTranslation()
  const { submit, bindCheckable, bindInput, bindCustom, getInputValue, form } =
    useForm<BanFormModel>(model, {
      endTime: validateCustomEndTime,
    })

  useFormCallbacks(form, {
    onSubmit,
  })

  return (
    <form noValidate={true} onSubmit={submit}>
      <TitleLarge>Ban user</TitleLarge>
      <DurationPicker
        duration={getInputValue('duration')}
        onDurationChange={bindCustom('duration').onChange}
        endTimeInput={
          <DateTimeTextField
            {...bindInput('endTime')}
            label='End time'
            floatingLabel={true}
            inputProps={{ tabIndex: 0 }}
          />
        }
      />
      <BodyMedium>The reason will be visible to the banned player!</BodyMedium>
      <Select {...bindCustom('reasonKind')} label='Reason' tabIndex={0}>
        <SelectOption value='' text='No reason given' />
        {ADMIN_BAN_REASON_KINDS.map(kind => (
          <SelectOption key={kind} value={kind} text={banReasonKindToLabel(kind, t)} />
        ))}
      </Select>
      {getInputValue('reasonKind') === BanReasonKind.Other ? (
        <TextField
          {...bindInput('reason')}
          label='Reason shown to the player (optional)'
          floatingLabel={true}
          maxLength={500}
          inputProps={{
            tabIndex: 0,
            autoCapitalize: 'off',
            autoComplete: 'off',
            autoCorrect: 'off',
            spellCheck: false,
          }}
        />
      ) : null}
      <TextField
        {...bindInput('adminNotes')}
        label='Admin notes (optional)'
        floatingLabel={true}
        maxLength={500}
        inputProps={{
          tabIndex: 0,
          autoCapitalize: 'off',
          autoComplete: 'off',
          autoCorrect: 'off',
          spellCheck: false,
        }}
      />
      {canRefundGames ? (
        <div>
          <CheckBox
            {...bindCheckable('refundGames')}
            label="Also refund points lost in this player's games"
            inputProps={{ tabIndex: 0 }}
          />
          <RefundGamesHint>
            Runs Refund games (below) once the ban goes through: their opponents and teammates get
            back the ranked and league points they lost this season.
          </RefundGamesHint>
        </div>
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
                  kind: model.kind,
                  endTime: resolveEndTime(model),
                  reason: model.reason,
                  adminNotes: model.adminNotes?.length ? model.adminNotes.slice(0, 500) : undefined,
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
        </tr>
      </thead>
      <tbody>
        {restrictionHistory.length ? (
          restrictionHistory.map(r => (
            <BanRow key={r.id} $expired={r.startTime <= now && r.endTime <= now}>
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
            </BanRow>
          ))
        ) : (
          <BanRow>
            <EmptyState colSpan={8}>No restrictions found</EmptyState>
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
  const { t } = useTranslation()
  const { submit, bindInput, bindCustom, getInputValue, setInputValue, form } =
    useForm<RestrictionFormModel>(model, {
      endTime: validateCustomEndTime,
    })

  useFormCallbacks(form, {
    onSubmit,
  })

  const kind = getInputValue('kind')
  const reasonOptions = RESTRICTION_REASONS_BY_KIND[kind]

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
      <DurationPicker
        duration={getInputValue('duration')}
        onDurationChange={bindCustom('duration').onChange}
        endTimeInput={
          <DateTimeTextField
            {...bindInput('endTime')}
            label='End time'
            floatingLabel={true}
            inputProps={{ tabIndex: 0 }}
          />
        }
      />
      {reasonOptions.length ? (
        <Select {...bindCustom('reason')} label='Reason' tabIndex={0}>
          {reasonOptions.map(reason => (
            <SelectOption key={reason} value={reason} text={restrictionReasonToLabel(reason, t)} />
          ))}
        </Select>
      ) : null}
      <TextField
        {...bindInput('adminNotes')}
        label='Admin notes (optional)'
        floatingLabel={true}
        inputProps={{
          tabIndex: 0,
          autoCapitalize: 'off',
          autoComplete: 'off',
          autoCorrect: 'off',
          spellCheck: false,
        }}
      />
      <PunishmentOriginChip />
      <FilledButton label='Apply restriction' tabIndex={0} onClick={submit} />
    </form>
  )
}
