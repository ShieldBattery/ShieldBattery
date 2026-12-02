import { useState } from 'react'
import styled from 'styled-components'
import { RelativeTime } from '../../i18n/date-formats'
import { MaterialIcon } from '../../icons/material/material-icon'
import { bodyMedium, titleMedium } from '../../styles/typography'
import { GameListEntryLayout } from '../game-list-entry'
import { formatGameLength, GameTimeAndLength } from '../game-time'
import { PlayerTeamsDisplay, PlayerTeamsDisplayPlayer } from '../player-teams-display'

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

const Root = styled.div`
  max-width: 1160px;
  padding: 24px;

  display: flex;
  flex-direction: column;
  gap: 32px;
`

const SectionTitle = styled.div`
  ${titleMedium};
  margin-bottom: 8px;
`

const ROW_WIDTHS_PX = [1100, 836, 684, 572, 420]
/** The replay library's row width, which renders rows with the bookmark column. */
const BOOKMARK_ROW_WIDTH_PX = 572

const Widths = styled.div`
  display: flex;
  flex-direction: column;
  gap: 24px;
`

const WidthLabel = styled.div`
  ${bodyMedium};
  color: var(--theme-on-surface-variant);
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

const ONE_V_ONE: PlayerTeamsDisplayPlayer[][] = [
  [{ race: 'p', isRandom: false, name: 'Bisu' }],
  [{ race: 'z', isRandom: false, name: 'Jaedong' }],
]

const LONG_NAMES: PlayerTeamsDisplayPlayer[][] = [
  [{ race: 'p', isRandom: false, name: 'Krakeder(Spain)' }],
  [{ race: 't', isRandom: true, name: 'ProximaCentauri' }],
]

interface SampleRow {
  label: string
  /** Replaces the default short-named 1v1 players. */
  teams?: PlayerTeamsDisplayPlayer[][]
  mapName?: string
  /** Unix ms the game started; when undefined the row gets an empty played-time node. */
  timestampMs: number | undefined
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
  const listRows: SampleRow[] = [
    ...rows,
    { label: 'Old game', timestampMs: oldTimestampMs, lengthMs: 901_000 },
    { label: 'No played time', timestampMs: undefined, lengthMs: 901_000 },
    {
      label: 'Long names',
      teams: LONG_NAMES,
      mapName: 'Fighting Spirit (Neo Sylphid Remastered Edition)',
      timestampMs: nowMs - 59 * MINUTE_MS,
      lengthMs: 3_723_000,
    },
  ]

  return (
    <Root>
      <div>
        <SectionTitle>List rows at several widths</SectionTitle>
        <Widths>
          {ROW_WIDTHS_PX.map(width => (
            <div key={width}>
              <WidthLabel>{width}px</WidthLabel>
              <Rows style={{ width }}>
                {listRows.map(row => (
                  <GameListEntryLayout
                    key={row.label}
                    bookmark={
                      width === BOOKMARK_ROW_WIDTH_PX ? <MaterialIcon icon='bookmark' /> : undefined
                    }
                    players={<PlayerTeamsDisplay teams={row.teams ?? ONE_V_ONE} />}
                    playedTime={
                      row.timestampMs !== undefined ? (
                        <RelativeTime timestampMs={row.timestampMs} />
                      ) : (
                        <></>
                      )
                    }
                    duration={formatGameLength(row.lengthMs, row.masked)}
                    mapName={row.mapName ?? row.label}
                    gameTypeLabel='Ranked 1v1'
                  />
                ))}
              </Rows>
            </div>
          ))}
        </Widths>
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
        </Samples>
      </div>
    </Root>
  )
}
