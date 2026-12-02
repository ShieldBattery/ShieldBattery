import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { GameElapsedTime } from '../../games/game-time'
import { RoomChip } from '../room/room-parts'

const ChipRoot = styled(RoomChip)`
  flex-shrink: 0;

  border-color: rgb(from var(--theme-amber) r g b / 0.32);
  background-color: rgb(from var(--theme-amber) r g b / 0.12);
  color: var(--theme-amber);
  font-variant-numeric: tabular-nums;
`

/**
 * Marks a lobby whose game is already running, and how far into it that game is. Amber for activity
 * rather than for any outcome — nobody has won anything yet.
 */
export function InGameChip({ elapsedMs }: { elapsedMs: number | undefined }) {
  const { t } = useTranslation()

  return (
    <ChipRoot>
      {t('lobbies.browser.inGame', 'In game')}
      {elapsedMs !== undefined ? (
        <>
          {' · '}
          <GameElapsedTime elapsedMs={elapsedMs} />
        </>
      ) : null}
    </ChipRoot>
  )
}
