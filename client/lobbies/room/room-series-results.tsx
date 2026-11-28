import { useEffect, useEffectEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { getRunningBestOf } from '../../../common/lobbies/lobby-best-of'
import { SbUserId } from '../../../common/users/sb-user-id'
import { OutlinedButton } from '../../material/button'
import { useAppSelector } from '../../redux-hooks'
import { SetupPage } from '../setup-page'
import { useLobbyBestOf } from './best-of-parts'
import { useLobbyLifecycle } from './room-parts'
import { SeriesResults } from './series-results'

export interface RoomSeriesResultsProps {
  /** The lobby's best-of series to show, one of those it has played or is playing. */
  bestOfId: string
  /** The member whose point of view the page is rendered from. */
  viewerId: SbUserId
  onClose: () => void
  /** Opens the host's page that edits the running series. */
  onEditSeries: () => void
  onWatchReplay: (gameId: string) => void
  onViewGameSummary: (gameId: string) => void
}

/**
 * The full results of one of the lobby's best-of series, as a page that takes over the room. It
 * follows the series as it stands in the lobby, so games that settle and results the host corrects
 * show up while it's open, and it closes itself if the lobby no longer has the series.
 *
 * While the lobby is gathering, its host can go on from here to edit the series while it runs. The
 * server takes changes to no other series, and to none once it has ended.
 */
export function RoomSeriesResults({
  bestOfId,
  viewerId,
  onClose,
  onEditSeries,
  onWatchReplay,
  onViewGameSummary,
}: RoomSeriesResultsProps) {
  const { t } = useTranslation()
  const bestOf = useLobbyBestOf(bestOfId)
  const games = useAppSelector(s => s.lobby.series)
  const playingGameId = useAppSelector(s => s.lobby.runState?.gameId)
  const isHost = useAppSelector(s => s.lobby.info.host.userId === viewerId)
  const isRunning = useAppSelector(s => getRunningBestOf(s.lobby.bestOfs)?.id === bestOfId)
  const lifecycle = useLobbyLifecycle()

  const closeForMissingSeries = useEffectEvent(() => onClose())
  const isMissing = !bestOf
  useEffect(() => {
    if (isMissing) {
      closeForMissingSeries()
    }
  }, [isMissing])

  if (!bestOf) {
    return null
  }

  return (
    <SetupPage
      title={t('lobbies.room.results.title', 'Results')}
      onBack={onClose}
      footerActions={
        isHost && lifecycle === 'gathering' && isRunning ? (
          <OutlinedButton
            label={t('lobbies.room.results.editSeries', 'Edit series')}
            onClick={onEditSeries}
            testName='series-results-edit-button'
          />
        ) : undefined
      }>
      <SeriesResults
        bestOf={bestOf}
        games={games}
        playingGameId={playingGameId}
        onWatchReplay={onWatchReplay}
        onViewGameSummary={onViewGameSummary}
      />
    </SetupPage>
  )
}
