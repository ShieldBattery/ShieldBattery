import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { getResultLabel, getResultShortLabel, ReconciledResult } from '../../common/games/results'
import { MatchmakingDivision } from '../../common/matchmaking'
import { RaceChar } from '../../common/races'
import { SbUserId } from '../../common/users/sb-user-id'
import { RaceIcon } from '../lobbies/race-icon'
import { PlayerDivisionIcon } from '../matchmaking/rank-icon'
import { EllipsizedText } from '../material/ellipsized-text'
import { labelMedium, singleLine, titleSmall } from '../styles/typography'
import { ConnectedUsername } from '../users/connected-username'
import { PlayerResultChip } from './result-chip'

const PlayerTeamsRoot = styled.div`
  display: flex;
  /*
    A team column with fewer rows (e.g. a lone player against a duo) centers against its taller
    neighbor instead of hanging from the first line.
  */
  align-items: center;
  gap: 16px;
`

const PlayerTeamColumn = styled.div`
  min-width: 0;
  flex: 1 1 0;

  display: flex;
  flex-direction: column;
  gap: 8px;
`

const PlayerTeamOverline = styled.div`
  ${labelMedium};
  ${singleLine};

  color: var(--theme-on-surface-variant);
`

const PlayerRowContainer = styled.div`
  height: 20px;

  display: flex;
  align-items: center;
`

/*
  The styles land on `EllipsizedText`'s tooltip wrapper, which inherits the row's flex layout and
  already has `min-width: 0`, so the name still shrinks and ellipsizes inside the 20px row. The
  typography and color inherit down to the text element.
*/
const PlayerRowName = styled(EllipsizedText)<{ $dimmed?: boolean }>`
  ${titleSmall};

  ${props => (props.$dimmed ? 'color: var(--theme-on-surface-variant);' : '')}
`

const PlayerRowConnectedName = styled(ConnectedUsername)`
  ${titleSmall};
  ${singleLine};
`

const PLAYER_DIVISION_ICON_SIZE = 20

const StyledPlayerDivisionIcon = styled(PlayerDivisionIcon)`
  margin-right: 4px;
`

const PlayerRaceRoot = styled.div`
  position: relative;
  width: auto;
  height: 20px;
  margin-right: 4px;
`

const PlayerAssignedRace = styled(RaceIcon)`
  width: auto;
  height: 100%;
  aspect-ratio: 1;
`

const PlayerRandomIcon = styled(RaceIcon)`
  position: absolute;
  /*
    NOTE(tec27): For reasons I don't fully understand, 0 positions this at a place where it is
    clipped by the parent element.
  */
  bottom: 2px;
  right: 0;

  && {
    width: 12px;
    height: 12px;
  }

  & > * {
    text-shadow: 0 0 2px rgba(0, 0, 0, 0.7);
  }
`

interface PlayerRaceProps {
  race: RaceChar
  isRandom: boolean
}

function PlayerRace({ race, isRandom }: PlayerRaceProps) {
  return (
    <PlayerRaceRoot>
      <PlayerAssignedRace race={race} />
      {isRandom && race !== 'r' ? <PlayerRandomIcon race={'r'} /> : null}
    </PlayerRaceRoot>
  )
}

/** A single player entry to be rendered by `PlayerTeamsDisplay`. */
export interface PlayerTeamsDisplayPlayer {
  /** The race the player played/is playing as, after any Random assignment has been resolved. */
  race: RaceChar
  /** Whether the player had originally selected Random as their race. */
  isRandom: boolean
  name: string
  /** The color treatment for the player's name. Defaults to `'normal'`. */
  nameColor?: 'normal' | 'dimmed'
  /**
   * The ShieldBattery user id for this player, if known. When set, the player's name renders as a
   * connected, interactive username resolved from the store instead of the provided `name`. The
   * connected name shows a loading placeholder until the store has the user — and forever, if the
   * id can never be resolved — so callers whose ids come from untrusted sources (e.g. replay
   * files) should only set this for users known to exist.
   */
  userId?: SbUserId
  /**
   * The player's own reconciled result. Anything other than `'unknown'` renders as a compact
   * win/loss/draw marker ahead of the race icon.
   */
  result?: ReconciledResult
  /**
   * The player's matchmaking division, rendered with a tooltip naming it between the result marker
   * and the race icon. Players without one get an empty space of the same size whenever another
   * player in the display has one, so races and names stay aligned.
   */
  division?: MatchmakingDivision
}

/**
 * Renders a list of teams (each a list of players) as side-by-side columns, showing each player's
 * race and name (and division, when known). Names render as plain strings by default, or as
 * store-connected, interactive usernames for entries that carry a `userId`.
 */
export function PlayerTeamsDisplay({
  teams,
  teamLabels,
  className,
}: {
  teams: ReadonlyArray<ReadonlyArray<PlayerTeamsDisplayPlayer>>
  teamLabels?: ReadonlyArray<string>
  className?: string
}) {
  const { t } = useTranslation()
  const reserveDivisionSpace = teams.some(team => team.some(p => p.division !== undefined))

  return (
    <PlayerTeamsRoot className={className}>
      {teams.map((team, teamIndex) => {
        const label = teamLabels?.[teamIndex]

        return (
          <PlayerTeamColumn key={`team-${teamIndex}`}>
            {label ? <PlayerTeamOverline>{label}</PlayerTeamOverline> : null}
            {team.map((player, playerIndex) => (
              <PlayerRowContainer key={`player-${playerIndex}`}>
                {player.result && player.result !== 'unknown' ? (
                  <PlayerResultChip
                    $result={player.result}
                    role='img'
                    aria-label={getResultLabel(player.result, t)}
                    title={getResultLabel(player.result, t)}>
                    {getResultShortLabel(player.result, t)}
                  </PlayerResultChip>
                ) : null}
                <StyledPlayerDivisionIcon
                  division={player.division}
                  size={PLAYER_DIVISION_ICON_SIZE}
                  reserveSpace={reserveDivisionSpace}
                />
                <PlayerRace race={player.race} isRandom={player.isRandom} />
                {player.userId !== undefined ? (
                  <PlayerRowConnectedName userId={player.userId} showTooltipForOverflow='top' />
                ) : (
                  <PlayerRowName text={player.name} $dimmed={player.nameColor === 'dimmed'} />
                )}
              </PlayerRowContainer>
            ))}
          </PlayerTeamColumn>
        )
      })}
    </PlayerTeamsRoot>
  )
}
