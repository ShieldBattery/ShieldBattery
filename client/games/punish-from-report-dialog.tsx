import { useState } from 'react'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { UserGamesRefundSummary } from '../../common/games/games'
import { BanReasonKind } from '../../common/users/ban-reasons'
import { RestrictionKind, RestrictionReason } from '../../common/users/restrictions'
import { SbUserId } from '../../common/users/sb-user-id'
import { useSelfPermissions } from '../auth/auth-utils'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { useForm, useFormCallbacks } from '../forms/form-hook'
import { GameReportReason } from '../gql/graphql'
import { TextButton } from '../material/button'
import { CheckBox } from '../material/check-box'
import { Dialog } from '../material/dialog'
import { Divider } from '../material/menu/divider'
import { SelectOption } from '../material/select/option'
import { Select } from '../material/select/select'
import { useAppDispatch } from '../redux-hooks'
import { DURATION_LONG } from '../snackbars/snackbar-durations'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { bodyLarge } from '../styles/typography'
import { adminApplyRestriction, adminBanUser, adminRefundUserGames } from '../users/action-creators'
import { PunishmentDuration } from '../users/admin/punishment-durations'
import {
  describeGamesRefund,
  DurationFormModel,
  toBanRequest,
  toRestrictionRequest,
  validateCustomEndTime,
} from '../users/admin/punishment-form'
import {
  AdminNotesField,
  BanReasonFields,
  DurationFields,
  RefundGamesCheckBox,
  RestrictionReasonSelect,
} from '../users/admin/punishment-form-fields'
import { restrictionKindToLabel } from '../users/admin/punishment-labels'
import { StaticPunishmentOriginChip } from '../users/admin/punishment-origin'
import {
  initialPunishment,
  PunishFromReportOutcome,
  reasonForPickedKind,
  ReportRole,
  resolutionForPunishedRole,
  resolvesReportByDefault,
} from './report-punishments'

const BAN = 'ban'
type PunishmentChoice = RestrictionKind | typeof BAN

/** Restriction kinds in the order they're offered, roughly most to least commonly used. */
const RESTRICTION_CHOICES: ReadonlyArray<RestrictionKind> = [
  RestrictionKind.Chat,
  RestrictionKind.Matchmaking,
  RestrictionKind.Reporting,
  RestrictionKind.AvatarUpload,
]

interface PunishFormModel extends DurationFormModel {
  punishment: PunishmentChoice
  /** Only used for restrictions. */
  restrictionReason?: RestrictionReason
  /** Only used for bans. The preset reason, or an empty string for a ban given no reason. */
  banReasonKind: BanReasonKind | ''
  /** Only used for bans whose `banReasonKind` is `Other`. */
  banReason?: string
  adminNotes?: string
  /** Only used for bans. */
  refundGames: boolean
  /** Only used while the report is pending. */
  resolveReport: boolean
}

const StyledDialog = styled(Dialog)`
  max-width: 480px;
`

const Fields = styled.form`
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const ErrorText = styled.div`
  ${bodyLarge};
  color: var(--theme-error);
`

function refundSummaryMessage(summary: ReadonlyDeep<UserGamesRefundSummary>): string {
  const failed = summary.failedGames
    ? ` ${summary.failedGames} game(s) failed to refund; refund them again from the player's ` +
      'punishments page.'
    : ''
  return describeGamesRefund(summary) + failed
}

export interface PunishFromReportDialogProps extends CommonDialogProps {
  user: { id: SbUserId; name: string }
  role: ReportRole
  gameReportId: string
  reportReason: GameReportReason
  /** Whether the report is still pending, in which case the punishment can also resolve it. */
  reportPending: boolean
  /** Called once the punishment has been applied, after the dialog closes. */
  onPunished: (outcome: PunishFromReportOutcome) => void
}

/**
 * Bans or restricts one of a game report's players, recording the punishment against the report.
 * Resolving the report is left to `onPunished`, so a failed resolve can be retried without the
 * punishment being applied again.
 */
export function PunishFromReportDialog({
  user,
  role,
  gameReportId,
  reportReason,
  reportPending,
  onPunished,
  onCancel,
  close,
}: PunishFromReportDialogProps) {
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const canRefundGames = !!useSelfPermissions()?.manageGameReports
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string>()
  const [resolveTouched, setResolveTouched] = useState(false)

  const initial = initialPunishment(role, reportReason)
  const { submit, bindCheckable, bindCustom, bindInput, getInputValue, setInputValue, form } =
    useForm<PunishFormModel>(
      {
        punishment: initial.kind,
        duration: PunishmentDuration.OneDay,
        endTime: '',
        restrictionReason: initial.reason,
        banReasonKind: '',
        banReason: '',
        adminNotes: '',
        refundGames: false,
        resolveReport: resolvesReportByDefault(role, initial.kind),
      },
      { endTime: validateCustomEndTime },
    )

  const refundGames = () => {
    dispatch(
      adminRefundUserGames(user.id, {
        onSuccess: summary =>
          snackbarController.showSnackbar(refundSummaryMessage(summary), DURATION_LONG),
        onError: err =>
          snackbarController.showSnackbar(
            `${user.name} was banned, but refunding points failed: ${err.message}`,
            DURATION_LONG,
          ),
      }),
    )
  }

  useFormCallbacks(form, {
    onSubmit: model => {
      if (submitting) {
        return
      }
      setSubmitting(true)
      setErrorMessage(undefined)

      const resolveAs =
        reportPending && model.resolveReport ? resolutionForPunishedRole(role) : undefined
      const onError = (verb: string) => (err: Error) => {
        setSubmitting(false)
        setErrorMessage(`Couldn't ${verb} ${user.name}: ${err.message}`)
      }

      if (model.punishment === BAN) {
        dispatch(
          adminBanUser(
            {
              userId: user.id,
              ...toBanRequest({
                duration: model.duration,
                endTime: model.endTime,
                reasonKind: model.banReasonKind,
                reason: model.banReason,
                adminNotes: model.adminNotes,
              }),
              gameReportId,
            },
            {
              onSuccess: () => {
                close()
                onPunished({ punishment: 'ban', resolveAs })
                // A separate request, so a slow or failed refund can't make the ban look like it
                // failed.
                if (model.refundGames && canRefundGames) {
                  refundGames()
                }
              },
              onError: onError('ban'),
            },
          ),
        )
      } else {
        dispatch(
          adminApplyRestriction(
            {
              userId: user.id,
              ...toRestrictionRequest({
                kind: model.punishment,
                duration: model.duration,
                endTime: model.endTime,
                reason: model.restrictionReason,
                adminNotes: model.adminNotes,
              }),
              gameReportId,
            },
            {
              onSuccess: () => {
                close()
                onPunished({ punishment: 'restriction', resolveAs })
              },
              onError: onError('restrict'),
            },
          ),
        )
      }
    },
  })

  const punishment = getInputValue('punishment')
  const isBan = punishment === BAN
  const resolveReportProps = bindCheckable('resolveReport')

  const buttons = [
    <TextButton label='Cancel' key='cancel' onClick={onCancel} disabled={submitting} />,
    <TextButton
      label={isBan ? 'Ban' : 'Apply restriction'}
      key='submit'
      onClick={submit}
      disabled={submitting}
    />,
  ]

  return (
    <StyledDialog title={`Punish ${user.name}`} buttons={buttons} onCancel={onCancel}>
      <Fields noValidate={true} onSubmit={submit}>
        <Select
          value={punishment}
          label='Punishment'
          allowErrors={false}
          disabled={submitting}
          tabIndex={0}
          onChange={(value: PunishmentChoice) => {
            if (value !== BAN) {
              setInputValue(
                'restrictionReason',
                reasonForPickedKind({
                  kind: value,
                  currentKind: punishment,
                  currentReason: getInputValue('restrictionReason'),
                  initial,
                }),
              )
            }
            setInputValue('punishment', value)
            if (!resolveTouched) {
              setInputValue('resolveReport', resolvesReportByDefault(role, value))
            }
          }}>
          {RESTRICTION_CHOICES.map(kind => (
            <SelectOption
              key={kind}
              value={kind}
              text={`${restrictionKindToLabel(kind)} restriction`}
            />
          ))}
          <Divider key='divider' />
          <SelectOption key={BAN} value={BAN} text='Account ban' />
        </Select>
        <DurationFields
          duration={bindCustom('duration')}
          endTime={bindInput('endTime')}
          disabled={submitting}
          rowSpacing={0}
        />
        {isBan ? (
          <>
            <BanReasonFields
              reasonKind={bindCustom('banReasonKind')}
              reason={bindInput('banReason')}
              disabled={submitting}
              allowErrors={false}
            />
            <AdminNotesField
              notes={bindInput('adminNotes')}
              maxLength={500}
              disabled={submitting}
              allowErrors={false}
            />
            {canRefundGames ? (
              <RefundGamesCheckBox
                refundGames={bindCheckable('refundGames')}
                hint={
                  'Runs once the ban goes through: their opponents and teammates get back the ' +
                  'ranked and league points they lost this season.'
                }
                disabled={submitting}
                hintSpacing={false}
              />
            ) : null}
          </>
        ) : (
          <>
            <RestrictionReasonSelect
              kind={punishment}
              reason={bindCustom('restrictionReason')}
              disabled={submitting}
              allowErrors={false}
            />
            <AdminNotesField
              notes={bindInput('adminNotes')}
              maxLength={500}
              disabled={submitting}
              allowErrors={false}
            />
          </>
        )}
        {reportPending ? (
          <CheckBox
            {...resolveReportProps}
            onChange={event => {
              setResolveTouched(true)
              resolveReportProps.onChange(event)
            }}
            label={
              role === 'reported'
                ? 'Resolve this report as Actioned'
                : 'Resolve this report as Abusive report'
            }
            disabled={submitting}
            inputProps={{ tabIndex: 0 }}
          />
        ) : null}
        <StaticPunishmentOriginChip />
        {errorMessage ? <ErrorText>{errorMessage}</ErrorText> : null}
      </Fields>
    </StyledDialog>
  )
}
