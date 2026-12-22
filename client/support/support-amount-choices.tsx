import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SUPPORT_AMOUNT_BOUNDS, SupportKind } from '../../common/support/support'
import { useFormatLocale } from '../i18n/locale-formats'
import { TextField } from '../material/text-field'
import { formatUsd, pickedAmountCents } from './support-amounts'
import {
  DollarSign,
  FieldNote,
  PresetAmount,
  PresetPeriod,
  Presets,
  PresetTile,
} from './support-card-parts'

/** An amount chosen with `SupportAmountChoices`. */
export interface SupportAmountChoice {
  /** Which of the kind's preset amounts is selected (used while `otherText` is empty). */
  presetIndex: number
  /** What's typed in the "Other amount" field. */
  otherText: string
}

/**
 * Returns the amount `choice` picks for `kind` in cents, or `undefined` if it can't be paid. A
 * preset index past the kind's presets picks its last one.
 */
export function choiceAmountCents(
  kind: SupportKind,
  choice: SupportAmountChoice,
): number | undefined {
  const presets = SUPPORT_AMOUNT_BOUNDS[kind].presetsCents
  const presetIndex = Math.min(choice.presetIndex, presets.length - 1)
  return pickedAmountCents(kind, presets[presetIndex], choice.otherText)
}

/** The preset amount tiles and the "Other amount" field for picking an amount of `kind`. */
export function SupportAmountChoices({
  kind,
  choice,
  onChange,
  onSubmit,
}: {
  kind: SupportKind
  choice: SupportAmountChoice
  onChange: (choice: SupportAmountChoice) => void
  /** Called when Enter is pressed in the "Other amount" field. */
  onSubmit?: () => void
}) {
  const { t } = useTranslation()
  const locale = useFormatLocale()
  const [otherFocused, setOtherFocused] = useState(false)

  const bounds = SUPPORT_AMOUNT_BOUNDS[kind]
  const presetIndex = Math.min(choice.presetIndex, bounds.presetsCents.length - 1)
  const hasOtherAmount = !!choice.otherText.trim()
  const amountCents = choiceAmountCents(kind, choice)

  const min = formatUsd(bounds.minCents, locale, { trimWholeDollars: true })
  const max = formatUsd(bounds.maxCents, locale, { trimWholeDollars: true })
  const otherError =
    hasOtherAmount && amountCents === undefined
      ? t('support.pick.otherAmountError', {
          defaultValue: 'Enter an amount between {{min}} and {{max}}',
          min,
          max,
        })
      : undefined
  const otherHelper =
    kind === 'monthly'
      ? t('support.pick.otherAmountHelperMonthly', {
          defaultValue: 'Between {{min}} and {{max}} a month',
          min,
          max,
        })
      : t('support.pick.otherAmountHelper', {
          defaultValue: 'Between {{min}} and {{max}}',
          min,
          max,
        })

  return (
    <>
      <Presets role='radiogroup'>
        {bounds.presetsCents.map((cents, i) => {
          const selected = !hasOtherAmount && i === presetIndex
          return (
            <PresetTile
              key={cents}
              type='button'
              role='radio'
              aria-checked={selected}
              $selected={selected}
              onClick={() => onChange({ presetIndex: i, otherText: '' })}>
              <PresetAmount>{formatUsd(cents, locale, { trimWholeDollars: true })}</PresetAmount>
              {kind === 'monthly' ? (
                <PresetPeriod>{t('support.pick.presetPerMonth', 'a month')}</PresetPeriod>
              ) : null}
            </PresetTile>
          )
        })}
      </Presets>
      <div>
        <TextField
          label={t('support.pick.otherAmount', 'Other amount')}
          floatingLabel={true}
          value={choice.otherText}
          errorText={otherError}
          allowErrors={false}
          leadingContent={
            otherFocused || hasOtherAmount ? <DollarSign aria-hidden={true}>$</DollarSign> : null
          }
          inputProps={{ inputMode: 'decimal', autoComplete: 'off' }}
          onFocus={() => setOtherFocused(true)}
          onBlur={() => setOtherFocused(false)}
          onChange={event => onChange({ ...choice, otherText: event.target.value })}
          onEnterKeyDown={onSubmit}
        />
        <FieldNote $error={!!otherError} aria-live='polite'>
          {otherError ?? otherHelper}
        </FieldNote>
      </div>
    </>
  )
}
