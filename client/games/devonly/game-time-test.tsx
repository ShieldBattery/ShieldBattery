import { useState } from 'react'
import styled from 'styled-components'
import { RelativeTime } from '../../i18n/date-formats'
import { MaterialIcon } from '../../icons/material/material-icon'
import { bodyMedium, titleMedium } from '../../styles/typography'
import { GameListEntryLayout } from '../game-list-entry'
import { formatGameLength } from '../game-time'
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

const ROW_WIDTHS_PX = [1100, 836, 760, 684, 640, 572, 420]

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

const ONE_V_ONE: PlayerTeamsDisplayPlayer[][] = [
  [{ race: 'p', isRandom: false, name: 'Bisu' }],
  [{ race: 'z', isRandom: false, name: 'Jaedong' }],
]

const LONG_NAMES: PlayerTeamsDisplayPlayer[][] = [
  [{ race: 'p', isRandom: false, name: 'Krakeder(Spain)' }],
  [{ race: 't', isRandom: true, name: 'ProximaCentauri' }],
]

const LONG_NAMES_WITH_RESULTS: PlayerTeamsDisplayPlayer[][] = [
  [{ ...LONG_NAMES[0][0], result: 'win' }],
  [{ ...LONG_NAMES[1][0], result: 'loss' }],
]

const LONGEST_NAMES_WITH_RESULTS: PlayerTeamsDisplayPlayer[][] = [
  [{ race: 'p', isRandom: false, name: 'WWWWWWWWWWWWWWWW', result: 'win' }],
  [{ race: 'z', isRandom: false, name: 'MMMMMMMMMMMMMMMM', result: 'loss' }],
]

const THREE_V_THREE_WITH_RESULTS: PlayerTeamsDisplayPlayer[][] = [
  [
    { race: 'p', isRandom: false, name: 'NightWalker7', result: 'win' },
    { race: 'z', isRandom: false, name: 'Bisu', result: 'win' },
    { race: 't', isRandom: false, name: 'Krakeder(Spain)', result: 'win' },
  ],
  [
    { race: 'p', isRandom: false, name: 'protoss_king', result: 'loss' },
    { race: 't', isRandom: false, name: 'Sharp1004', result: 'loss' },
    { race: 'z', isRandom: false, name: 'ProximaCentauri', result: 'loss' },
  ],
]

interface SampleRow {
  label: string
  gameTypeLabel?: string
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
    {
      label: 'Long names with results',
      teams: LONG_NAMES_WITH_RESULTS,
      mapName: 'Fighting Spirit (Neo Sylphid Remastered Edition)',
      timestampMs: nowMs - 2 * HOUR_MS,
      lengthMs: 1_845_000,
    },
    {
      label: 'Longest names with results',
      teams: LONGEST_NAMES_WITH_RESULTS,
      timestampMs: nowMs - 3 * HOUR_MS,
      lengthMs: 962_000,
    },
    {
      label: '3v3 with results',
      teams: THREE_V_THREE_WITH_RESULTS,
      gameTypeLabel: 'Top vs bottom',
      timestampMs: nowMs - 4 * HOUR_MS,
      lengthMs: 1_530_000,
    },
  ]

  return (
    <Root>
      <WidthSections title='List rows at several widths' rows={listRows} withBookmark={false} />
      <WidthSections
        title='Rows with a bookmark column at several widths'
        rows={listRows}
        withBookmark={true}
      />
    </Root>
  )
}

function WidthSections({
  title,
  rows,
  withBookmark,
}: {
  title: string
  rows: SampleRow[]
  withBookmark: boolean
}) {
  return (
    <div>
      <SectionTitle>{title}</SectionTitle>
      <Widths>
        {ROW_WIDTHS_PX.map(width => (
          <div key={width}>
            <WidthLabel>{width}px</WidthLabel>
            <Rows style={{ width }}>
              {rows.map(row => (
                <GameListEntryLayout
                  key={row.label}
                  bookmark={withBookmark ? <MaterialIcon icon='bookmark' /> : undefined}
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
                  gameTypeLabel={row.gameTypeLabel ?? 'Ranked 1v1'}
                />
              ))}
            </Rows>
          </div>
        ))}
      </Widths>
    </div>
  )
}
