import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { longTimestamp } from '../i18n/date-formats'
import { durationFormat, useFormat } from '../i18n/locale-formats'
import { useCurrentMinuteMs } from '../react/date-hooks'
import { bodyLarge, bodyMedium, sofiaSansCondensed, titleLarge } from '../styles/typography'

const MINUTE_MS = 60 * 1000

const countdownFormat = durationFormat({ style: 'narrow' })

/**
 * Returns the time left until `dueAt` in hours and minutes, rounded up to a whole minute so that it
 * never reads as zero early. Returns `undefined` once `dueAt` has been reached.
 */
export function getTimeUntilDue(
  dueAt: number,
  nowMs: number,
): { hours?: number; minutes?: number } | undefined {
  const totalMinutes = Math.ceil((dueAt - nowMs) / MINUTE_MS)
  if (totalMinutes <= 0) {
    return undefined
  }

  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  // Zero units are left out, since a formatter prints every unit it's given
  return { ...(hours > 0 ? { hours } : {}), ...(minutes > 0 ? { minutes } : {}) }
}

const Root = styled.div`
  max-width: 560px;
  margin: 0 auto;
  padding: 48px 16px;

  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;

  text-align: center;
`

const Title = styled.div`
  ${titleLarge};
`

const Description = styled.div`
  ${bodyLarge};
  color: var(--theme-on-surface-variant);
  text-wrap: balance;
`

const Countdown = styled.div`
  ${sofiaSansCondensed};
  margin-top: 16px;

  /* Shrinks on phones, where a Chinese duration is too wide for one line at full size. */
  font-size: clamp(44px, 12vw, 64px);
  line-height: 1;
`

const DueDate = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
`

export interface FinalRanksPendingProps {
  seasonName: string
  /** When the final ranks are due to be posted, as a unix timestamp. */
  dueAt: number
}

/**
 * Shown in place of an ended season's rankings until its final ranks have been saved, with a
 * countdown to when that's due.
 */
export function FinalRanksPending({ seasonName, dueAt }: FinalRanksPendingProps) {
  const { t } = useTranslation()
  const countdownFormatter = useFormat(countdownFormat)
  const longTimestampFormat = useFormat(longTimestamp)
  const timeLeft = getTimeUntilDue(dueAt, useCurrentMinuteMs())

  return (
    <Root data-testid='final-ranks-pending'>
      <Title>
        {t('ladder.finalRanksPending.title', '{{season}} has ended', { season: seasonName })}
      </Title>
      {timeLeft ? (
        <>
          <Description>
            {t(
              'ladder.finalRanksPending.description',
              "Results from the season's last games are still being counted. The final rankings will be posted here in:",
            )}
          </Description>
          <Countdown role='timer'>{countdownFormatter.format(timeLeft)}</Countdown>
          <DueDate>{longTimestampFormat.format(dueAt)}</DueDate>
        </>
      ) : (
        <Description>
          {t(
            'ladder.finalRanksPending.due',
            'The final rankings will be posted here any minute now.',
          )}
        </Description>
      )}
    </Root>
  )
}
