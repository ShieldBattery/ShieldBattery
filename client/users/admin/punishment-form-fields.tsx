import * as React from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import {
  ADMIN_BAN_REASON_KINDS,
  BanReasonKind,
  banReasonKindToLabel,
} from '../../../common/users/ban-reasons'
import {
  RESTRICTION_REASONS_BY_KIND,
  RestrictionKind,
  RestrictionReason,
  restrictionReasonToLabel,
} from '../../../common/users/restrictions'
import { dateTimeFormat, useFormat } from '../../i18n/locale-formats'
import { CheckBox } from '../../material/check-box'
import { DateTimeTextField } from '../../material/datetime-text-field'
import { SelectOption } from '../../material/select/option'
import { Select } from '../../material/select/select'
import { TextField } from '../../material/text-field'
import { useNow } from '../../react/date-hooks'
import { BodyMedium, bodyMedium } from '../../styles/typography'
import {
  ALL_PUNISHMENT_DURATIONS,
  presetEndTime,
  PunishmentDuration,
  punishmentDurationToLabel,
} from './punishment-durations'

export const banDateFormat = dateTimeFormat({
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: 'numeric',
  minute: '2-digit',
})

/** Props binding a select-like input to a form value (e.g. from `bindCustom`). */
interface ValueBinding<T> {
  value: T
  onChange: (value: T) => void
  errorText?: string
}

/** Props binding a text input to a form value (e.g. from `bindInput`). */
interface InputBinding {
  name?: string
  value: string
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void
  errorText?: string
}

/** Props binding a checkbox to a form value (e.g. from `bindCheckable`). */
interface CheckableBinding {
  name?: string
  checked: boolean
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void
  errorText?: string
}

const TEXT_INPUT_PROPS = {
  tabIndex: 0,
  autoCapitalize: 'off',
  autoComplete: 'off',
  autoCorrect: 'off',
  spellCheck: false,
} as const

const DurationRow = styled.div<{ $spacing: number }>`
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: ${props => props.$spacing}px;
`

const DurationSelect = styled(Select)`
  width: 200px;
  flex-shrink: 0;
`

const DurationEndPreview = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

/**
 * The length of a ban or restriction: a preset (with a preview of when it would end) or a custom
 * end time.
 */
export function DurationFields({
  duration,
  endTime,
  disabled,
  rowSpacing = 16,
}: {
  duration: ValueBinding<PunishmentDuration>
  endTime: InputBinding
  disabled?: boolean
  /** Space below the length row, for forms that don't space their fields with a gap. */
  rowSpacing?: number
}) {
  const now = useNow(15_000)
  const banDateFormatter = useFormat(banDateFormat)

  return (
    <>
      <DurationRow $spacing={rowSpacing}>
        <DurationSelect
          value={duration.value}
          onChange={duration.onChange}
          label='Length'
          allowErrors={false}
          disabled={disabled}
          tabIndex={0}>
          {ALL_PUNISHMENT_DURATIONS.map(d => (
            <SelectOption key={d} value={d} text={punishmentDurationToLabel(d)} />
          ))}
        </DurationSelect>
        {duration.value !== PunishmentDuration.Custom ? (
          <DurationEndPreview>
            Ends {banDateFormatter.format(presetEndTime(duration.value, now))}
          </DurationEndPreview>
        ) : null}
      </DurationRow>
      {duration.value === PunishmentDuration.Custom ? (
        <DateTimeTextField
          {...endTime}
          label='End time'
          floatingLabel={true}
          disabled={disabled}
          inputProps={{ tabIndex: 0 }}
        />
      ) : null}
    </>
  )
}

/**
 * The reason fields of a ban: a notice that the player sees it, the preset picker, and the free-text
 * reason for `Other`.
 */
export function BanReasonFields({
  reasonKind,
  reason,
  disabled,
  allowErrors,
}: {
  reasonKind: ValueBinding<BanReasonKind | ''>
  reason: InputBinding
  disabled?: boolean
  allowErrors?: boolean
}) {
  const { t } = useTranslation()

  return (
    <>
      <BodyMedium>The reason will be visible to the banned player!</BodyMedium>
      <Select
        {...reasonKind}
        label='Reason'
        allowErrors={allowErrors}
        disabled={disabled}
        tabIndex={0}>
        <SelectOption value='' text='No reason given' />
        {ADMIN_BAN_REASON_KINDS.map(kind => (
          <SelectOption key={kind} value={kind} text={banReasonKindToLabel(kind, t)} />
        ))}
      </Select>
      {reasonKind.value === BanReasonKind.Other ? (
        <TextField
          {...reason}
          label='Reason shown to the player (optional)'
          floatingLabel={true}
          maxLength={500}
          allowErrors={allowErrors}
          disabled={disabled}
          inputProps={TEXT_INPUT_PROPS}
        />
      ) : null}
    </>
  )
}

/** The preset reason picker for a restriction. Renders nothing for kinds that take no reason. */
export function RestrictionReasonSelect({
  kind,
  reason,
  disabled,
  allowErrors,
}: {
  kind: RestrictionKind
  reason: ValueBinding<RestrictionReason | undefined>
  disabled?: boolean
  allowErrors?: boolean
}) {
  const { t } = useTranslation()
  const reasonOptions = RESTRICTION_REASONS_BY_KIND[kind]

  return reasonOptions.length ? (
    <Select {...reason} label='Reason' allowErrors={allowErrors} disabled={disabled} tabIndex={0}>
      {reasonOptions.map(r => (
        <SelectOption key={r} value={r} text={restrictionReasonToLabel(r, t)} />
      ))}
    </Select>
  ) : null
}

export function AdminNotesField({
  notes,
  maxLength,
  disabled,
  allowErrors,
}: {
  notes: InputBinding
  maxLength?: number
  disabled?: boolean
  allowErrors?: boolean
}) {
  return (
    <TextField
      {...notes}
      label='Admin notes (optional)'
      floatingLabel={true}
      maxLength={maxLength}
      allowErrors={allowErrors}
      disabled={disabled}
      inputProps={TEXT_INPUT_PROPS}
    />
  )
}

const RefundGamesHint = styled.div<{ $spaced: boolean }>`
  ${bodyMedium};
  padding-left: 32px;
  margin-bottom: ${props => (props.$spaced ? '16px' : '0')};
  color: var(--theme-on-surface-variant);
`

/** The checkbox asking to also refund the points players lost in a banned player's games. */
export function RefundGamesCheckBox({
  refundGames,
  hint,
  disabled,
  hintSpacing = true,
}: {
  refundGames: CheckableBinding
  hint: string
  disabled?: boolean
  /** Whether to leave space below the hint, for forms that don't space their fields with a gap. */
  hintSpacing?: boolean
}) {
  return (
    <div>
      <CheckBox
        {...refundGames}
        label="Also refund points lost in this player's games"
        disabled={disabled}
        inputProps={{ tabIndex: 0 }}
      />
      <RefundGamesHint $spaced={hintSpacing}>{hint}</RefundGamesHint>
    </div>
  )
}
