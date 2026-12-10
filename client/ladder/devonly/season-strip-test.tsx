import styled from 'styled-components'
import { useCurrentMinuteMs } from '../../react/date-hooks'
import { titleSmall } from '../../styles/typography'
import { SeasonStrip } from '../season-strip'

const DAY_MS = 24 * 60 * 60 * 1000

const Root = styled.div`
  padding: 24px;

  display: flex;
  flex-direction: column;
  gap: 24px;
`

const Section = styled.div`
  display: flex;
  flex-direction: column;
  gap: 12px;
`

const SectionTitle = styled.div`
  ${titleSmall};
`

/** The strip's width on the ladder page at a 400px viewport, after the header's side padding. */
const Narrow = styled.div`
  width: 368px;
`

const SEASON_LENGTH_MS = 87 * DAY_MS

const STATES: Array<{ title: string; endsInMs: number; lengthMs?: number }> = [
  { title: 'Mid-season', endsInMs: 44 * DAY_MS },
  { title: 'Long season (early weeks merged)', endsInMs: 60 * DAY_MS, lengthMs: 30 * 7 * DAY_MS },
  { title: 'Final two weeks', endsInMs: 10 * DAY_MS + 5 * 60 * 60 * 1000 },
  { title: 'Final week', endsInMs: 3 * DAY_MS + 2 * 60 * 60 * 1000 },
  { title: 'Last 24 hours', endsInMs: 5 * 60 * 60 * 1000 },
]

export function SeasonStripTest() {
  const nowMs = useCurrentMinuteMs()

  return (
    <Root>
      {STATES.map(({ title, endsInMs, lengthMs = SEASON_LENGTH_MS }) => {
        const endDate = nowMs + endsInMs
        const startDate = endDate - lengthMs
        return (
          <Section key={title}>
            <SectionTitle>{title}</SectionTitle>
            <SeasonStrip name='Season 12' startDate={startDate} endDate={endDate} />
            <Narrow>
              <SeasonStrip name='Season 12' startDate={startDate} endDate={endDate} />
            </Narrow>
          </Section>
        )
      })}
    </Root>
  )
}
