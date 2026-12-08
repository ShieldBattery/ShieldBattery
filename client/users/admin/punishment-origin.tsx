import styled from 'styled-components'
import { Link } from 'wouter'
import { urlPath } from '../../../common/urls'
import { useSelfPermissions } from '../../auth/auth-utils'
import { getGameResultsUrl } from '../../games/action-creators'
import { MaterialIcon } from '../../icons/material/material-icon'
import { buttonReset } from '../../material/button-reset'
import { Tooltip } from '../../material/tooltip'
import { useLocationSearchParam } from '../../navigation/router-hooks'
import { replace } from '../../navigation/routing'
import { labelMedium } from '../../styles/typography'

const GAME_ID_PARAM = 'gameId'
const GAME_REPORT_ID_PARAM = 'gameReportId'

/** The game and/or game report a moderator was looking at when they opened a punishments page. */
export interface PunishmentOrigin {
  gameId?: string
  gameReportId?: string
}

/**
 * Returns the origin carried by the current URL's search params, and a function that drops it from
 * the URL. The URL is the only place the origin lives, so every form on the page sees it vanish
 * together.
 */
export function usePunishmentOrigin(): PunishmentOrigin & { clear: () => void } {
  const [gameId] = useLocationSearchParam(GAME_ID_PARAM)
  const [gameReportId] = useLocationSearchParam(GAME_REPORT_ID_PARAM)

  return {
    gameId: gameId || undefined,
    gameReportId: gameReportId || undefined,
    clear: () => {
      const searchParams = new URLSearchParams(window.location.search)
      searchParams.delete(GAME_ID_PARAM)
      searchParams.delete(GAME_REPORT_ID_PARAM)
      const searchString = searchParams.toString()
      replace(window.location.pathname + (searchString ? `?${searchString}` : ''))
    },
  }
}

function getReportUrl(gameReportId: string) {
  return urlPath`/admin/game-reports/${gameReportId}`
}

/**
 * Links to the game and/or game report a punishment was started from. Game reports are only
 * viewable by moderators who can manage them, so everyone else gets plain text for those.
 */
export function PunishmentOriginLinks({ gameId, gameReportId }: PunishmentOrigin) {
  const canViewReports = !!useSelfPermissions()?.manageGameReports

  return (
    <>
      {gameId ? (
        <div>
          <Link href={getGameResultsUrl(gameId)}>View game</Link>
        </div>
      ) : null}
      {gameReportId ? (
        <div>
          {canViewReports ? (
            <Link href={getReportUrl(gameReportId)}>View report</Link>
          ) : (
            'From a report'
          )}
        </div>
      ) : null}
    </>
  )
}

const ChipRoot = styled.div<{ $removable: boolean }>`
  ${labelMedium};

  height: 24px;
  margin: ${props => (props.$removable ? '0 0 16px' : '0')};
  padding: ${props => (props.$removable ? '0 4px 0 8px' : '0 8px')};
  display: inline-flex;
  align-items: center;
  gap: 4px;

  border: 1px solid var(--theme-outline);
  border-radius: 8px;
`

const RemoveButton = styled.button`
  ${buttonReset};

  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;

  border-radius: 50%;
  color: var(--theme-on-surface);

  &:hover {
    background-color: rgb(from var(--theme-on-surface) r g b / 0.12);
  }
`

/**
 * A removable chip telling the moderator which report or game the punishment being filled in will
 * be recorded against. Renders nothing when the URL carries neither. Removing it drops the origin
 * from the URL, so no form on the page sends it afterwards.
 */
export function PunishmentOriginChip() {
  const { gameId, gameReportId, clear } = usePunishmentOrigin()
  const canViewReports = !!useSelfPermissions()?.manageGameReports

  if (!gameId && !gameReportId) {
    return null
  }

  let label: React.ReactNode
  if (gameReportId) {
    label = canViewReports ? (
      <Link href={getReportUrl(gameReportId)}>Started from report</Link>
    ) : (
      'Started from report'
    )
  } else {
    label = <Link href={getGameResultsUrl(gameId!)}>Started from game</Link>
  }

  return (
    <div>
      <ChipRoot $removable={true} data-testid='punishment-origin-chip'>
        {label}
        <Tooltip text='Remove' position='top' tabIndex={-1}>
          <RemoveButton type='button' aria-label='Remove origin reference' onClick={clear}>
            <MaterialIcon icon='close' size={14} />
          </RemoveButton>
        </Tooltip>
      </ChipRoot>
    </div>
  )
}

/**
 * A chip telling the moderator that the punishment being filled in will be recorded against a
 * report, for forms where the report is fixed rather than carried by the URL.
 */
export function StaticPunishmentOriginChip() {
  return (
    <div>
      <ChipRoot $removable={false}>Started from report</ChipRoot>
    </div>
  )
}
