import { useState } from 'react'
import styled from 'styled-components'
import { bodyMedium, titleMedium } from '../../styles/typography'
import { DayHeader } from '../day-header'
import { GameListEntryLayout } from '../game-list-entry'
import { GameSidePanelTimeAndLength } from '../game-side-panel'
import { formatGameLength, GameElapsedTime, GamePlayedTime, GameTimeAndLength } from '../game-time'
import { PlayerTeamsDisplay, PlayerTeamsDisplayPlayer } from '../player-teams-display'

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

const Root = styled.div`
  max-width: 1040px;
  padding: 24px;

  display: flex;
  flex-direction: column;
  gap: 32px;
`

const SectionTitle = styled.div`
  ${titleMedium};
  margin-bottom: 8px;
`

const Rows = styled.div`
  container: game-list-rows / inline-size;
`

const Samples = styled.div`
  ${bodyMedium};

  display: grid;
  grid-template-columns: 240px 1fr;
  gap: 8px 16px;
  align-items: baseline;
`

const SampleLabel = styled.div`
  color: var(--theme-on-surface-variant);
`

const PanelMetaSample = styled.div`
  width: 292px;
  display: flex;
  justify-content: flex-end;
`

const ONE_V_ONE: PlayerTeamsDisplayPlayer[][] = [
  [{ race: 'p', isRandom: false, name: 'Bisu' }],
  [{ race: 'z', isRandom: false, name: 'Jaedong' }],
]

interface SampleRow {
  label: string
  timestampMs: number
  lengthMs: number | undefined
  masked?: boolean
}

export function GameTimeTest() {
  // Captured once so the samples stay put while the page is open.
  const [nowMs] = useState(() => Date.now())

  const rows: SampleRow[] = [
    { label: 'Just finished', timestampMs: nowMs - 20 * 1000, lengthMs: 754_000 },
    { label: 'Hours ago', timestampMs: nowMs - 5 * HOUR_MS, lengthMs: 1_265_000 },
    { label: 'Unknown length', timestampMs: nowMs - 7 * HOUR_MS, lengthMs: undefined },
    { label: 'Masked length', timestampMs: nowMs - 9 * HOUR_MS, lengthMs: 432_000, masked: true },
    { label: 'Over an hour long', timestampMs: nowMs - 11 * HOUR_MS, lengthMs: 3_723_000 },
  ]
  const oldTimestampMs = nowMs - 45 * DAY_MS

  return (
    <Root>
      <div>
        <SectionTitle>List rows under a day header (time of day)</SectionTitle>
        <Rows>
          <DayHeader label='Today' />
          {rows.map(row => (
            <GameListEntryLayout
              key={row.label}
              players={<PlayerTeamsDisplay teams={ONE_V_ONE} />}
              playedTime={<GamePlayedTime timestampMs={row.timestampMs} format='timeOfDay' />}
              duration={formatGameLength(row.lengthMs, row.masked)}
              mapName={row.label}
              gameTypeLabel='Ranked 1v1'
            />
          ))}
        </Rows>
      </div>

      <div>
        <SectionTitle>List rows without a day header (relative)</SectionTitle>
        <Rows>
          {[...rows, { label: 'Old game', timestampMs: oldTimestampMs, lengthMs: 901_000 }].map(
            row => (
              <GameListEntryLayout
                key={row.label}
                players={<PlayerTeamsDisplay teams={ONE_V_ONE} />}
                playedTime={<GamePlayedTime timestampMs={row.timestampMs} format='relative' />}
                duration={formatGameLength(row.lengthMs, row.masked)}
                mapName={row.label}
                gameTypeLabel='Ranked 1v1'
              />
            ),
          )}
        </Rows>
      </div>

      <div>
        <SectionTitle>Compact time and length</SectionTitle>
        <Samples>
          <SampleLabel>Under a minute old</SampleLabel>
          <GameTimeAndLength timestampMs={nowMs - 20 * 1000} lengthMs={754_000} />
          <SampleLabel>Hours ago</SampleLabel>
          <GameTimeAndLength timestampMs={nowMs - 5 * HOUR_MS} lengthMs={1_265_000} />
          <SampleLabel>Old</SampleLabel>
          <GameTimeAndLength timestampMs={oldTimestampMs} lengthMs={901_000} />
          <SampleLabel>Unknown length</SampleLabel>
          <GameTimeAndLength timestampMs={nowMs - 7 * HOUR_MS} lengthMs={undefined} />
          <SampleLabel>Masked length</SampleLabel>
          <GameTimeAndLength
            timestampMs={nowMs - 9 * HOUR_MS}
            lengthMs={432_000}
            lengthMasked={true}
          />
          <SampleLabel>Side panel meta</SampleLabel>
          <PanelMetaSample>
            <GameSidePanelTimeAndLength timestampMs={nowMs - 5 * HOUR_MS} lengthMs={1_265_000} />
          </PanelMetaSample>
        </Samples>
      </div>

      <div>
        <SectionTitle>Live game elapsed time</SectionTitle>
        <Samples>
          <SampleLabel>From a start time (12m ago)</SampleLabel>
          <GameElapsedTime startTime={nowMs - 12 * MINUTE_MS} />
          <SampleLabel>From a start time (1h 2m ago)</SampleLabel>
          <GameElapsedTime startTime={nowMs - 62 * MINUTE_MS} />
          <SampleLabel>From an elapsed snapshot (3:05)</SampleLabel>
          <GameElapsedTime elapsedMs={185_000} />
        </Samples>
      </div>
    </Root>
  )
}
