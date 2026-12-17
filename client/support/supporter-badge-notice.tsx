import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { dateTimeFormat, useFormat } from '../i18n/locale-formats'
import { bodyMedium } from '../styles/typography'
import { SupporterBadge } from '../users/supporter-badge'

const longDateFormat = dateTimeFormat({ year: 'numeric', month: 'long', day: 'numeric' })

const Root = styled.div`
  ${bodyMedium};
  padding: 12px 16px;

  display: flex;
  align-items: center;
  gap: 12px;

  border: 1px solid rgb(from var(--theme-amber) r g b / 0.24);
  border-radius: 8px;
  background-color: rgb(from var(--theme-amber) r g b / 0.06);
  color: var(--theme-on-surface);
`

/**
 * Tells a supporter who has no monthly subscription (their badge comes from a one-time payment)
 * that they have the Supporter badge, and until when. Monthly supporters see theirs on their
 * subscription's card instead.
 */
export function SupporterBadgeNotice({
  supporterUntil,
  className,
}: {
  /** When the badge runs out, in epoch milliseconds. */
  supporterUntil: number
  className?: string
}) {
  const { t } = useTranslation()
  const dateFormat = useFormat(longDateFormat)

  return (
    <Root className={className}>
      <SupporterBadge />
      <span>
        {t('support.supporterBadge.until', {
          defaultValue: 'Your Supporter badge shows on your profile until {{date}}.',
          date: dateFormat.format(supporterUntil),
        })}
      </span>
    </Root>
  )
}
