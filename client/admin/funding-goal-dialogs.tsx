import { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { getErrorStack } from '../../common/errors'
import {
  AdminFundingGoalJson,
  ENDED_FUNDING_GOAL_SHOWN_DAYS,
  FUNDING_GOAL_DESCRIPTION_MAX_LENGTH,
  FUNDING_GOAL_TARGET_MAX_CENTS,
  FUNDING_GOAL_TITLE_MAX_LENGTH,
  FundingGoalErrorCode,
  FundingGoalKind,
} from '../../common/support/funding-goals'
import { CommonDialogProps } from '../dialogs/common-dialog-props'
import { useForm, useFormCallbacks, ValidatorMap } from '../forms/form-hook'
import logger from '../logging/logger'
import { FilledButton, TextButton } from '../material/button'
import { DateTimeTextField, toDateTimeLocalString } from '../material/datetime-text-field'
import { Dialog } from '../material/dialog'
import { RadioButton, RadioGroup } from '../material/radio'
import { TextField } from '../material/text-field'
import { isFetchError } from '../network/fetch-errors'
import { useAppDispatch } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { BodyLarge, bodyMedium, bodySmall } from '../styles/typography'
import { parseDollarsToCents } from '../support/support-amounts'
import {
  adminCreateFundingGoal,
  adminDeleteFundingGoal,
  adminEndFundingGoal,
  adminUpdateFundingGoal,
} from './funding-goal-action-creators'

const DestructiveTextButton = styled(TextButton)`
  color: var(--theme-negative);
`

const StyledDialog = styled(Dialog)`
  max-width: 560px;
`

const ConfirmDialog = styled(Dialog)`
  max-width: 480px;
`

const FormGrid = styled.form`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 16px;
`

const FullWidth = styled.div`
  grid-column: 1 / -1;
`

const KindField = styled(FullWidth)`
  padding-bottom: 12px;
`

/**
 * The line under a field that shows its validation error, or a note about the field when there is
 * no error. Takes the place of the field's own error line, at the same height.
 */
const FieldNote = styled.div<{ $error?: boolean }>`
  ${bodySmall};
  min-height: 20px;
  padding: 2px 12px;
  color: ${props => (props.$error ? 'var(--theme-error)' : 'var(--theme-on-surface-variant)')};
`

const DollarSign = styled.span`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

const ErrorText = styled.div`
  ${bodyMedium};
  grid-column: 1 / -1;
  color: var(--theme-error);
`

const ConfirmError = styled.div`
  ${bodyMedium};
  margin-top: 16px;
  color: var(--theme-error);
`

/** Formats cents as the dollars an admin would type, e.g. `1000` or `12.50`. */
function centsToDollarText(cents: number): string {
  return (cents / 100).toFixed(cents % 100 ? 2 : 0)
}

function errorMessage(err: unknown, t: TFunction): string {
  switch (isFetchError(err) ? err.code : undefined) {
    case FundingGoalErrorCode.Overlap:
      return t(
        'admin.fundingGoals.error.overlap',
        'Another goal of this kind runs during that time. End it first, or pick other times.',
      )
    case FundingGoalErrorCode.Ended:
      return t('admin.fundingGoals.error.ended', 'This goal has ended and can’t be changed.')
    case FundingGoalErrorCode.AlreadyStarted:
      return t(
        'admin.fundingGoals.error.alreadyStarted',
        'This goal has started, so its start time can’t change.',
      )
    case FundingGoalErrorCode.InvalidEndTime:
      return t(
        'admin.fundingGoals.error.invalidEndTime',
        'The end has to be in the future and after the start.',
      )
    case FundingGoalErrorCode.HasPayments:
      return t(
        'admin.fundingGoals.error.hasPayments',
        'Payments were made toward this goal, so it can’t be deleted.',
      )
    case FundingGoalErrorCode.NotFound:
      return t('admin.fundingGoals.error.notFound', 'This goal no longer exists.')
    default:
      return t('admin.fundingGoals.error.generic', 'Something went wrong. Try again.')
  }
}

interface FundingGoalFormModel {
  kind: FundingGoalKind
  title: string
  description: string
  target: string
  startsAt: string
  endsAt: string
}

export interface FundingGoalDialogProps extends CommonDialogProps {
  /** The goal to edit. Leave unset to create a new one. */
  goal?: AdminFundingGoalJson
  /** Called once the goal was created or saved. */
  onSaved: (goal: AdminFundingGoalJson) => void
}

/** Creates a funding goal, or edits one that hasn't ended. */
export function FundingGoalDialog({ goal, onSaved, onCancel, close }: FundingGoalDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string>()
  // Fixed for the dialog's lifetime, so whether the start can change doesn't flip while it's open
  const [openedAt] = useState(() => Date.now())

  const editing = goal !== undefined
  const started = goal !== undefined && goal.startsAt <= openedAt

  const validations: ValidatorMap<FundingGoalFormModel> = {
    title: value => {
      if (!value.trim()) {
        return t('admin.fundingGoals.form.titleRequired', 'Enter a title')
      }
      return value.length > FUNDING_GOAL_TITLE_MAX_LENGTH
        ? t('admin.fundingGoals.form.titleTooLong', 'Use at most {{count}} characters', {
            count: FUNDING_GOAL_TITLE_MAX_LENGTH,
          })
        : undefined
    },
    description: value =>
      value.length > FUNDING_GOAL_DESCRIPTION_MAX_LENGTH
        ? t('admin.fundingGoals.form.descriptionTooLong', 'Use at most {{count}} characters', {
            count: FUNDING_GOAL_DESCRIPTION_MAX_LENGTH,
          })
        : undefined,
    target: (value, model) => {
      if (!value.trim()) {
        return model.kind === 'monthly'
          ? t('admin.fundingGoals.form.targetRequired', 'Enter an amount per month')
          : undefined
      }
      const cents = parseDollarsToCents(value)
      return cents === undefined || cents <= 0 || cents > FUNDING_GOAL_TARGET_MAX_CENTS
        ? t('admin.fundingGoals.form.targetInvalid', 'Enter an amount in dollars')
        : undefined
    },
    startsAt: value =>
      started || !Number.isNaN(Date.parse(value))
        ? undefined
        : t('admin.fundingGoals.form.startRequired', 'Choose a start'),
    endsAt: (value, model) => {
      if (!value) {
        return undefined
      }
      const endsAt = Date.parse(value)
      const startsAt = started ? goal!.startsAt : Date.parse(model.startsAt)
      if (Number.isNaN(endsAt) || endsAt <= Math.max(startsAt, Date.now())) {
        return t(
          'admin.fundingGoals.form.endInvalid',
          'Choose an end in the future, after the start',
        )
      }
      return undefined
    },
  }

  const { submit, bindInput, form, getInputValue } = useForm<FundingGoalFormModel>(
    {
      kind: goal?.kind ?? 'dated',
      title: goal?.title ?? '',
      description: goal?.description ?? '',
      target: goal?.targetCents !== undefined ? centsToDollarText(goal.targetCents) : '',
      startsAt: toDateTimeLocalString(new Date(goal?.startsAt ?? openedAt)),
      endsAt: goal?.endsAt !== undefined ? toDateTimeLocalString(new Date(goal.endsAt)) : '',
    },
    validations,
  )

  useFormCallbacks(form, {
    onChange: () => {
      // A server error is about the values that were sent, so it goes once any of them change
      setFailure(undefined)
    },
    onSubmit: model => {
      const targetCents = model.target.trim() ? parseDollarsToCents(model.target) : undefined
      const startsAt = started ? goal!.startsAt : Date.parse(model.startsAt)
      const endsAt = model.endsAt ? Date.parse(model.endsAt) : undefined
      const details = {
        title: model.title.trim(),
        description: model.description.trim(),
        targetCents,
        startsAt,
        endsAt,
      }

      const spec = {
        onSuccess: ({ goal: saved }: { goal: AdminFundingGoalJson }) => {
          onSaved(saved)
          close()
        },
        onError: (err: unknown) => {
          logger.error(`Error saving a funding goal: ${getErrorStack(err)}`)
          setSaving(false)
          setFailure(errorMessage(err, t))
        },
      }

      setSaving(true)
      setFailure(undefined)
      dispatch(
        goal
          ? adminUpdateFundingGoal(goal.id, details, spec)
          : adminCreateFundingGoal({ kind: model.kind, ...details }, spec),
      )
    },
  })

  const kind = getInputValue('kind')
  const targetInput = bindInput('target')
  const startsInFuture = !started && Date.parse(getInputValue('startsAt')) > openedAt
  let submitLabel: string
  if (editing) {
    submitLabel = t('common.actions.save', 'Save')
  } else if (startsInFuture) {
    submitLabel = t('admin.fundingGoals.form.schedule', 'Schedule goal')
  } else {
    submitLabel = t('admin.fundingGoals.form.start', 'Start goal')
  }

  const buttons = [
    <TextButton
      key='cancel'
      label={t('common.actions.cancel', 'Cancel')}
      disabled={saving}
      onClick={onCancel}
    />,
    <FilledButton
      key='save'
      label={submitLabel}
      disabled={saving}
      onClick={submit}
      testName='funding-goal-save-button'
    />,
  ]

  return (
    <StyledDialog
      title={
        editing
          ? t('admin.fundingGoals.form.editTitle', 'Edit goal')
          : t('admin.fundingGoals.form.newTitle', 'New goal')
      }
      buttons={buttons}
      onCancel={onCancel}>
      <FormGrid noValidate={true} onSubmit={submit}>
        <KindField>
          <RadioGroup
            {...bindInput('kind')}
            label={t('admin.fundingGoals.form.kind', 'Kind')}
            dense={true}>
            <RadioButton
              value='dated'
              disabled={editing}
              label={t(
                'admin.fundingGoals.form.kindDated',
                'Dated: raised from one-time payments while it runs',
              )}
            />
            <RadioButton
              value='monthly'
              disabled={editing}
              label={t(
                'admin.fundingGoals.form.kindMonthly',
                'Monthly: what monthly support adds up to each month',
              )}
            />
          </RadioGroup>
        </KindField>
        <FullWidth>
          <TextField
            {...bindInput('title')}
            label={t('admin.fundingGoals.form.title', 'Title')}
            floatingLabel={true}
            maxLength={FUNDING_GOAL_TITLE_MAX_LENGTH}
            disabled={saving}
            testName='funding-goal-title'
          />
        </FullWidth>
        <FullWidth>
          <TextField
            {...bindInput('description')}
            label={t('admin.fundingGoals.form.description', 'Description')}
            floatingLabel={true}
            multiline={true}
            rows={3}
            maxRows={8}
            maxLength={FUNDING_GOAL_DESCRIPTION_MAX_LENGTH}
            disabled={saving}
          />
        </FullWidth>
        <FullWidth>
          <TextField
            {...targetInput}
            allowErrors={false}
            label={
              kind === 'monthly'
                ? t('admin.fundingGoals.form.targetMonthly', 'Target per month')
                : t('admin.fundingGoals.form.targetDated', 'Target (optional)')
            }
            floatingLabel={true}
            leadingContent={<DollarSign aria-hidden={true}>$</DollarSign>}
            inputProps={{ inputMode: 'decimal', autoComplete: 'off' }}
            disabled={saving}
            testName='funding-goal-target'
          />
          <FieldNote $error={!!targetInput.errorText}>
            {targetInput.errorText ??
              (kind === 'monthly'
                ? t(
                    'admin.fundingGoals.form.targetMonthlyHelper',
                    'Counts the monthly support that is paid up right now.',
                  )
                : t(
                    'admin.fundingGoals.form.targetDatedHelper',
                    'Leave empty to show only the amount raised.',
                  ))}
          </FieldNote>
        </FullWidth>
        <div>
          <DateTimeTextField
            {...bindInput('startsAt')}
            label={t('admin.fundingGoals.form.starts', 'Starts')}
            floatingLabel={true}
            disabled={saving || started}
            allowErrors={!started}
          />
          {started ? (
            <FieldNote>
              {t('admin.fundingGoals.form.startLocked', 'Can’t change after the goal starts.')}
            </FieldNote>
          ) : null}
        </div>
        <div>
          <DateTimeTextField
            {...bindInput('endsAt')}
            label={t('admin.fundingGoals.form.ends', 'Ends (optional)')}
            floatingLabel={true}
            disabled={saving}
          />
        </div>
        {failure ? <ErrorText role='alert'>{failure}</ErrorText> : null}
      </FormGrid>
    </StyledDialog>
  )
}

export interface EndFundingGoalDialogProps extends CommonDialogProps {
  goal: AdminFundingGoalJson
  onEnded: (goal: AdminFundingGoalJson) => void
}

/** Asks to confirm ending a running goal, then ends it. */
export function EndFundingGoalDialog({
  goal,
  onEnded,
  onCancel,
  close,
}: EndFundingGoalDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const [ending, setEnding] = useState(false)
  const [failure, setFailure] = useState<string>()

  const onConfirm = () => {
    setEnding(true)
    setFailure(undefined)
    dispatch(
      adminEndFundingGoal(goal.id, {
        onSuccess: ({ goal: ended }) => {
          snackbarController.showSnackbar(t('admin.fundingGoals.end.done', 'Goal ended'))
          onEnded(ended)
          close()
        },
        onError: err => {
          logger.error(`Error ending a funding goal: ${getErrorStack(err)}`)
          setEnding(false)
          setFailure(errorMessage(err, t))
        },
      }),
    )
  }

  const buttons = [
    <TextButton
      key='cancel'
      label={t('common.actions.cancel', 'Cancel')}
      disabled={ending}
      onClick={onCancel}
    />,
    <DestructiveTextButton
      key='end'
      label={t('admin.fundingGoals.list.end', 'End goal')}
      disabled={ending}
      onClick={onConfirm}
      testName='funding-goal-end-confirm'
    />,
  ]

  return (
    <ConfirmDialog
      title={t('admin.fundingGoals.end.title', 'End “{{title}}”?', { title: goal.title })}
      buttons={buttons}
      onCancel={onCancel}>
      <BodyLarge>
        {goal.kind === 'dated'
          ? t('admin.fundingGoals.end.datedBody', {
              defaultValue:
                'The goal stops now and nothing is refunded. The Support page shows its final ' +
                'total for {{count}} days.',
              count: ENDED_FUNDING_GOAL_SHOWN_DAYS,
            })
          : t(
              'admin.fundingGoals.end.monthlyBody',
              'The goal stops now and leaves the Support page. Nothing is refunded, and monthly ' +
                'support keeps renewing.',
            )}
      </BodyLarge>
      {failure ? <ConfirmError role='alert'>{failure}</ConfirmError> : null}
    </ConfirmDialog>
  )
}

export interface DeleteFundingGoalDialogProps extends CommonDialogProps {
  goal: AdminFundingGoalJson
  onDeleted: () => void
}

/** Asks to confirm deleting a goal that no payment was made toward, then deletes it. */
export function DeleteFundingGoalDialog({
  goal,
  onDeleted,
  onCancel,
  close,
}: DeleteFundingGoalDialogProps) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [deleting, setDeleting] = useState(false)
  const [failure, setFailure] = useState<string>()
  // Fixed for the dialog's lifetime, so the text doesn't change if the goal starts while it's open
  const [openedAt] = useState(() => Date.now())
  const started = goal.startsAt <= openedAt

  const onConfirm = () => {
    setDeleting(true)
    setFailure(undefined)
    dispatch(
      adminDeleteFundingGoal(goal.id, {
        onSuccess: () => {
          onDeleted()
          close()
        },
        onError: err => {
          logger.error(`Error deleting a funding goal: ${getErrorStack(err)}`)
          setDeleting(false)
          setFailure(errorMessage(err, t))
        },
      }),
    )
  }

  const buttons = [
    <TextButton
      key='cancel'
      label={t('common.actions.cancel', 'Cancel')}
      disabled={deleting}
      onClick={onCancel}
    />,
    <DestructiveTextButton
      key='delete'
      label={t('common.actions.delete', 'Delete')}
      disabled={deleting}
      onClick={onConfirm}
    />,
  ]

  return (
    <ConfirmDialog
      title={t('admin.fundingGoals.delete.title', 'Delete “{{title}}”?', { title: goal.title })}
      buttons={buttons}
      onCancel={onCancel}>
      <BodyLarge>
        {started
          ? t(
              'admin.fundingGoals.delete.startedBody',
              'The goal is removed from the Support page right away. This can’t be undone.',
            )
          : t(
              'admin.fundingGoals.delete.body',
              'The goal hasn’t started, so nobody has seen it yet. This can’t be undone.',
            )}
      </BodyLarge>
      {failure ? <ConfirmError role='alert'>{failure}</ConfirmError> : null}
    </ConfirmDialog>
  )
}
