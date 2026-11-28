import { ReactNode, useEffect, useEffectEvent } from 'react'
import { useTranslation } from 'react-i18next'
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
  /** Opens the host's page that corrects the results of the lobby's latest series, which ended. */
  onCorrectResults: () => void
  onWatchReplay: (gameId: string) => void
  onViewGameSummary: (gameId: string) => void
}

/**
 * The full results of one of the lobby's best-of series, as a page that takes over the room. It
 * follows the series as it stands in the lobby, so games that settle and results the host corrects
 * show up while it's open, and it closes itself if the lobby no longer has the series.
 *
 * While the lobby is gathering, its host can go on from here to the lobby's latest series: to edit
 * it while it runs, or to correct its results once it has ended. The server takes changes to no
 * other series.
 */
export function RoomSeriesResults({
  bestOfId,
  viewerId,
  onClose,
  onEditSeries,
  onCorrectResults,
  onWatchReplay,
  onViewGameSummary,
}: RoomSeriesResultsProps) {
  const { t } = useTranslation()
  const bestOf = useLobbyBestOf(bestOfId)
  const games = useAppSelector(s => s.lobby.series)
  const playingGameId = useAppSelector(s => s.lobby.runState?.gameId)
  const isHost = useAppSelector(s => s.lobby.info.host.userId === viewerId)
  const isLatest = useAppSelector(s => s.lobby.bestOfs.at(-1)?.id === bestOfId)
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

  let hostAction: ReactNode
  if (isHost && lifecycle === 'gathering' && isLatest) {
    hostAction = bestOf.outcome ? (
      <OutlinedButton
        label={t('lobbies.room.results.correctResults', 'Correct results')}
        onClick={onCorrectResults}
        testName='series-results-correct-button'
      />
    ) : (
      <OutlinedButton
        label={t('lobbies.room.results.editSeries', 'Edit series')}
        onClick={onEditSeries}
        testName='series-results-edit-button'
      />
    )
  }

  return (
    <SetupPage
      title={t('lobbies.room.results.title', 'Results')}
      onBack={onClose}
      footerActions={hostAction}>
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
