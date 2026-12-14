import { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { GameRecordJson } from '../../common/games/games'
import { MapInfoJson } from '../../common/maps'
import { SbUserId } from '../../common/users/sb-user-id'
import { useOverflowingElement } from '../dom/overflowing-element'
import { RaceIcon } from '../lobbies/race-icon'
import { elevationPlus1 } from '../material/shadows'
import { Tooltip } from '../material/tooltip'
import { useAppSelector } from '../redux-hooks'
import { labelMedium, singleLine, titleSmall } from '../styles/typography'
import { getGameStatLabel } from './game-stats'
import { getRosterTeamNames, getRosterTeams } from './results-roster-model'
import {
  getResultsStatBars,
  ResultsStatBars as ResultsStatBarsModel,
  ResultsStatRow,
  StatBarsPlayer,
} from './results-stat-bars-model'
import { StatBarRow, StatBars } from './stat-bars'

const Card = styled.div`
  ${elevationPlus1};
  padding: 16px;

  display: flex;
  flex-direction: column;
  gap: 16px;

  border-radius: 4px;
  background-color: var(--theme-container-low);

  --sb-stat-bar-height: 36px;
  --sb-stat-bars-gap: 10px;
`

const SidesHeader = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  align-items: start;
  gap: 24px;
`

const SideHeader = styled.div<{ $end: boolean }>`
  min-width: 0;

  display: flex;
  flex-direction: column;
  align-items: ${props => (props.$end ? 'flex-end' : 'flex-start')};
  gap: 6px;
`

const TeamTitle = styled.div`
  ${titleSmall};
  ${singleLine};
  max-width: 100%;

  color: var(--theme-on-surface);
`

const ChipList = styled.div<{ $end?: boolean }>`
  min-width: 0;
  max-width: calc(100% + 12px);
  /* Lines the chips' contents up with the card's edges, leaving their padding for the highlight */
  margin: 0 -6px;

  display: flex;
  flex-wrap: wrap;
  justify-content: ${props => (props.$end ? 'flex-end' : 'flex-start')};
  gap: 4px 8px;
`

const ChipRoot = styled.div<{ $highlighted: boolean }>`
  ${labelMedium};
  position: relative;
  min-width: 0;
  padding: 2px 6px;

  display: inline-flex;
  align-items: center;
  gap: 4px;

  border-radius: 4px;
  color: var(--theme-on-surface-variant);
  cursor: default;

  &::after {
    content: '';
    position: absolute;
    inset: 0;

    border-radius: inherit;
    background-color: var(--theme-on-surface);
    opacity: ${props => (props.$highlighted ? 0.08 : 0)};
    pointer-events: none;
    transition: opacity 150ms;
  }

  &:focus-visible {
    outline: 2px solid var(--theme-primary);
    outline-offset: -2px;
  }
`

const ChipRace = styled(RaceIcon)`
  width: 16px;
  height: 16px;
  flex-shrink: 0;
`

const ChipNameTooltip = styled(Tooltip)`
  min-width: 0;
`

const ChipName = styled.span`
  ${singleLine};
  display: block;
  min-width: 0;
`

interface ChipHighlighting {
  highlighted: boolean
  onHoverChange: (hovered: boolean) => void
  onFocusChange: (focused: boolean) => void
}

/** A player in the header: their race and name, which light up their numbers when interacted with. */
function PlayerChip({
  player,
  highlighting,
}: {
  player: StatBarsPlayer
  /** Omitted for a chip that doesn't single out its player's numbers. */
  highlighting?: ChipHighlighting
}) {
  const [nameRef, isNameOverflowing] = useOverflowingElement<HTMLSpanElement>()
  return (
    <ChipRoot
      $highlighted={!!highlighting?.highlighted}
      tabIndex={highlighting ? 0 : undefined}
      onPointerEnter={highlighting ? () => highlighting.onHoverChange(true) : undefined}
      onPointerLeave={highlighting ? () => highlighting.onHoverChange(false) : undefined}
      onFocus={highlighting ? () => highlighting.onFocusChange(true) : undefined}
      onBlur={highlighting ? () => highlighting.onFocusChange(false) : undefined}>
      <ChipRace race={player.race} />
      <ChipNameTooltip
        text={player.name}
        position='top'
        disabled={!isNameOverflowing}
        tabIndex={-1}>
        <ChipName ref={nameRef}>{player.name}</ChipName>
      </ChipNameTooltip>
    </ChipRoot>
  )
}

/**
 * Returns which player is singled out once `id`'s chip gains (`on`) or loses a hover or focus,
 * given that `current` was singled out by it before.
 */
function updateHighlight(current: SbUserId | undefined, id: SbUserId, on: boolean) {
  if (on) {
    return id
  }
  return current === id ? undefined : current
}

function toBarRows(rows: ReadonlyArray<ResultsStatRow>, t: TFunction): StatBarRow[] {
  return rows.map(row => ({
    key: row.stat,
    label: getGameStatLabel(row.stat, t, row.average),
    combine: row.average ? 'average' : 'sum',
    values: row.values,
  }))
}

export interface ResultsStatBarsProps {
  stats: ResultsStatBarsModel
  /** The names of the game's teams, by their index in its config. */
  teamNames: ReadonlyArray<string>
  className?: string
}

/**
 * The stat bars card of a game's results page: the sides of the game, or its players, compared on
 * their numbers from it. Hovering or focusing a player in the header singles out their numbers.
 */
export function ResultsStatBars({ stats, teamNames, className }: ResultsStatBarsProps) {
  const { t } = useTranslation()
  const [hoveredId, setHoveredId] = useState<SbUserId>()
  const [focusedId, setFocusedId] = useState<SbUserId>()
  const highlightedId = hoveredId ?? focusedId

  const highlightingFor = (id: SbUserId): ChipHighlighting => ({
    highlighted: id === highlightedId,
    onHoverChange: on => setHoveredId(current => updateHighlight(current, id, on)),
    onFocusChange: on => setFocusedId(current => updateHighlight(current, id, on)),
  })

  const rows = toBarRows(stats.rows, t)

  if (stats.layout === 'perPlayer') {
    return (
      <Card className={className}>
        <ChipList>
          {stats.players.map(p => (
            <PlayerChip key={p.id} player={p} highlighting={highlightingFor(p.id)} />
          ))}
        </ChipList>
        <StatBars
          variant='freeForAll'
          rows={rows}
          players={stats.players.map(p => ({ id: p.id, name: p.name }))}
          viewer={stats.viewer}
          highlightedPlayer={highlightedId}
          revealPlayed={true}
          onRevealPlayed={noop}
        />
      </Card>
    )
  }

  const [sideA, sideB] = stats.sides
  return (
    <Card className={className}>
      <SidesHeader>
        {stats.sides.map((side, i) => (
          <SideHeader key={i} $end={i === 1}>
            {stats.hasTeams && side.teamIndex !== undefined ? (
              <TeamTitle>{teamNames[side.teamIndex]}</TeamTitle>
            ) : null}
            <ChipList $end={i === 1}>
              {side.players.map(p => (
                <PlayerChip
                  key={p.id}
                  player={p}
                  highlighting={stats.hasTeams ? highlightingFor(p.id) : undefined}
                />
              ))}
            </ChipList>
          </SideHeader>
        ))}
      </SidesHeader>
      <StatBars
        variant='twoSided'
        rows={rows}
        sides={[sideA.players.map(p => p.id), sideB.players.map(p => p.id)]}
        highlightedPlayer={stats.hasTeams ? highlightedId : undefined}
        revealPlayed={true}
        onRevealPlayed={noop}
      />
    </Card>
  )
}

function noop() {}

/**
 * The {@link ResultsStatBars} for a game, from the store. Shows nothing unless every player's
 * numbers from the game are stored (see {@link getResultsStatBars}).
 */
export function ConnectedResultsStatBars({
  gameId,
  game,
  map,
  masked,
  selfId,
}: {
  gameId: string
  game: ReadonlyDeep<GameRecordJson>
  map: ReadonlyDeep<MapInfoJson> | undefined
  /** Hides the outcome and everything derived from it. */
  masked: boolean
  selfId: SbUserId | undefined
}) {
  const { t } = useTranslation()
  const usersById = useAppSelector(s => s.users.byId)
  const playerStats = useAppSelector(s => s.games.playerStatsById.get(gameId))

  const stats = getResultsStatBars({
    game,
    masked,
    rosterTeams: getRosterTeams(game, {
      getUser: userId => {
        const user = usersById.get(userId)
        return user ? { name: user.name, avatarUrl: user.avatarUrl } : undefined
      },
    }),
    stats: playerStats,
    selfId,
  })
  if (!stats) {
    return null
  }
  return <ResultsStatBars stats={stats} teamNames={getRosterTeamNames(game, map, t)} />
}
