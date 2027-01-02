import styled from 'styled-components'
import { useCurrentMinuteMs } from '../../react/date-hooks'
import { titleSmall } from '../../styles/typography'
import { FinalRanksPending } from '../final-ranks-pending'

const MINUTE_MS = 60 * 1000

const Root = styled.div`
  padding: 24px;

  display: flex;
  flex-direction: column;
  gap: 24px;
`

const SectionTitle = styled.div`
  ${titleSmall};
`

const STATES: Array<{ title: string; dueInMs: number }> = [
  { title: 'Season just ended', dueInMs: 370 * MINUTE_MS },
  { title: 'Under an hour left', dueInMs: 42 * MINUTE_MS },
  { title: 'Due', dueInMs: 0 },
]

export function FinalRanksPendingTest() {
  const nowMs = useCurrentMinuteMs()

  return (
    <Root>
      {STATES.map(({ title, dueInMs }) => (
        <div key={title}>
          <SectionTitle>{title}</SectionTitle>
          <FinalRanksPending seasonName='2026 - Season 2' dueAt={nowMs + dueInMs} />
        </div>
      ))}
    </Root>
  )
}
