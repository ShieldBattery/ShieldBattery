import type { TFunction } from 'i18next'
import { Transition } from 'motion/react'
import * as m from 'motion/react-m'
import prettyBytes from 'pretty-bytes'
import * as React from 'react'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { ReadonlyDeep } from 'type-fest'
import { useHistoryState, useSearch } from 'wouter/use-browser-location'
import { assertUnreachable } from '../../common/assert-unreachable'
import { getErrorStack } from '../../common/errors'
import { GameConfigPlayer, GameSource } from '../../common/games/configuration'
import { isTeamType } from '../../common/games/game-type'
import {
  GameDebugInfoJson,
  GameRecordJson,
  GameReplayDebugInfo,
  getGameDurationString,
} from '../../common/games/games'
import {
  NetcodeV2FlightBlobInfo,
  NetcodeV2FlightBlobsResponse,
  NetcodeV2HomeRelayEvent,
  NetcodeV2RelayEvent,
  NetcodeV2RequestedRegion,
} from '../../common/games/netcode-v2'
import {
  parseReplayTimestamp,
  REPLAY_TIMESTAMP_PARAM,
  replayFrameForSeconds,
} from '../../common/games/replay-timestamp'
import {
  GameClientResult,
  getResultLabel,
  ReconciledPlayerResult,
  ReconciledResult,
} from '../../common/games/results'
import { getTeamNames } from '../../common/maps'
import { NUM_PLACEMENT_MATCHES, PublicMatchmakingRatingChangeJson } from '../../common/matchmaking'
import { apiUrl } from '../../common/urls'
import { SbUserId } from '../../common/users/sb-user-id'
import { useSelfPermissions, useSelfUser } from '../auth/auth-utils'
import { Avatar } from '../avatars/avatar'
import ComputerAvatar from '../avatars/computer-avatar'
import { openDialog, openSimpleDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { useContextMenu } from '../dom/use-context-menu'
import { longTimestamp, longTimestampWithSeconds, shortTimestamp } from '../i18n/date-formats'
import { useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { RaceIcon } from '../lobbies/race-icon'
import logger from '../logging/logger'
import { batchGetMapInfo } from '../maps/action-creators'
import { ReduxMapThumbnail } from '../maps/map-thumbnail'
import { IconButton, OutlinedButton, useButtonState } from '../material/button'
import { buttonReset } from '../material/button-reset'
import { Card } from '../material/card'
import { Ripple } from '../material/ripple'
import { elevationPlus1 } from '../material/shadows'
import { Tooltip, TooltipContent, TooltipPosition } from '../material/tooltip'
import { replace } from '../navigation/routing'
import { fetchJson } from '../network/fetch'
import { isFetchError } from '../network/fetch-errors'
import { LoadingDotsArea } from '../progress/dots'
import { useStableCallback } from '../react/state-hooks'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { watchReplayFromUrl } from '../replays/action-creators'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { CenteredContentContainer } from '../styles/centered-container'
import { ContainerLevel, containerStyles } from '../styles/colors'
import { styledWithAttrs } from '../styles/styled-with-attrs'
import {
  bodyLarge,
  bodyMedium,
  labelMedium,
  singleLine,
  titleLarge,
  titleMedium,
  titleSmall,
} from '../styles/typography'
import { navigateToUserProfile } from '../users/action-creators'
import { ConnectedUsername } from '../users/connected-username'
import { ConnectedUserContextMenu } from '../users/user-context-menu'
import {
  dismissGameReviewRequest,
  getGameDeepLink,
  navigateToGameResults,
  recordReplayView,
  subscribeToGame,
  unsubscribeFromGame,
  viewGame,
} from './action-creators'
import { getChatSides } from './chat-transcript'
import { ChatTranscriptSection } from './chat-transcript-display'
import { CommendIcon } from './commend-icon'
import { getDisputeNotice, requestGameReviewWithFeedback } from './game-disputes'
import { commendBlockedText, GameFeedbackState, useGameRecordFeedback } from './game-feedback'
import { GameFeedbackMenuProvider } from './game-feedback-menu'
import {
  linkedTimeOfferKey,
  wasLinkedTimeOffered,
  withLinkedTimeOffered,
} from './linked-time-offer'
import { PunishForGameMenuProvider } from './punish-for-game-menu'
import { isReplayKnownMissing } from './replay-absence'
import { ResultsActionBar, ResultsActionBarProps } from './results-action-bar'
import { GameResultsBanner, HeadlineTone } from './results-banner'
import { getResultsMenuGroups, ResultsMenuItemKind } from './results-menu'
import { useSpoilerFree } from './spoiler-free'

const Container = styled(CenteredContentContainer)`
  padding-block: 16px;
`

const DisputeNotice = styled.div`
  ${bodyMedium};
  margin: 24px 24px 0;
  padding: 12px 16px;

  display: flex;
  align-items: center;
  gap: 12px;

  border-radius: 8px;
  background-color: var(--theme-container-low);
  color: var(--theme-on-surface-variant);
`

const DisputeNoticeIcon = styled(MaterialIcon)`
  flex-shrink: 0;
  color: var(--theme-amber);
`

/**
 * How long after a game's results reach its open page to fetch the game again, giving the replay
 * upload that follows the results a moment to land.
 */
const RESULTS_REFETCH_DELAY_MS = 5000

export interface ConnectedGameResultsPageProps {
  gameId: string
}

export function ConnectedGameResultsPage({ gameId }: ConnectedGameResultsPageProps) {
  const dispatch = useAppDispatch()
  const { t } = useTranslation()

  const search = useSearch()
  const isPostGame = search === '?post-game'
  const linkedTimestamp = parseReplayTimestamp(
    new URLSearchParams(search).get(REPLAY_TIMESTAMP_PARAM),
  )

  const selfUser = useSelfUser()
  const selfPermissions = useSelfPermissions()
  const hasDebugPermission = !!selfPermissions?.debug
  const canManageGameReports = !!selfPermissions?.manageGameReports
  const game = useAppSelector(s => s.games.byId.get(gameId))
  const usersById = useAppSelector(s => s.users.byId)
  const canRequestReview = useAppSelector(s => s.games.reviewRequestableIds.has(gameId))
  const snackbarController = useSnackbarController()
  const replayInfo = useAppSelector(s => s.games.replayInfoById.get(gameId))
  const replayViewerCount = useAppSelector(s => s.games.replayViewerCountById.get(gameId))
  const mapId = game?.mapId
  const map = useAppSelector(s => (mapId ? s.maps.byId.get(mapId) : undefined))
  const [loadingError, setLoadingError] = useState<Error>()
  const [isLoading, setIsLoading] = useState(!game)
  const cancelLoadRef = useRef(new AbortController())
  const [isDownloadingReplay, setIsDownloadingReplay] = useState(false)
  const [isUpdatingReviewRequest, setIsUpdatingReviewRequest] = useState(false)
  // The page instance is reused across game navigations, so the time is kept with its game.
  const [lastFetch, setLastFetch] = useState<{ gameId: string; time: number }>()
  const lastFetchedAt = lastFetch?.gameId === gameId ? lastFetch.time : undefined

  const results = game?.results
  const resultsExempt = !!game?.config.resultsExempt

  const [spoilerFree, setSpoilerFree] = useSpoilerFree()
  const selfIsParticipant =
    !!selfUser &&
    !!game &&
    game.config.teams.some(team => team.some(p => !p.isComputer && p.id === selfUser.id))
  // The post-game page exists to show the viewer how their own game went.
  const showsOutcomeAlways = isPostGame && selfIsParticipant
  // Canceled and in-progress games have no outcome, so there is nothing to hide on their pages.
  const masked = spoilerFree && !showsOutcomeAlways && !!game?.results && !game.canceledAt

  useEffect(() => {
    cancelLoadRef.current.abort()
    const abortController = new AbortController()
    cancelLoadRef.current = abortController

    dispatch(
      viewGame(gameId, {
        signal: abortController.signal,
        onStart: () => {
          setIsLoading(true)
        },
        onSuccess: () => {
          setLoadingError(undefined)
          setIsLoading(false)
          setLastFetch({ gameId, time: Date.now() })
        },
        onError: err => {
          setLoadingError(err)
          setIsLoading(false)
        },
      }),
    )

    return () => {
      abortController.abort()
      setIsLoading(false)
    }
  }, [gameId, dispatch])

  // Results that reach the open page (over its subscription, or with the matchmaking results) come
  // without the replay, which is uploaded after them, so the record is fetched again a little later.
  // Only a game the page had loaded without results counts: loading a game that already has them
  // brings the replay along.
  const awaitingResults = !!game && !isLoading && !results && !resultsExempt
  const [resultsArrival, setResultsArrival] = useState({
    gameId,
    awaitingResults,
    arrived: false,
  })
  if (resultsArrival.gameId !== gameId || resultsArrival.awaitingResults !== awaitingResults) {
    setResultsArrival({
      gameId,
      awaitingResults,
      arrived:
        resultsArrival.gameId === gameId &&
        (resultsArrival.arrived || (resultsArrival.awaitingResults && !!results)),
    })
  }
  const resultsArrived = resultsArrival.gameId === gameId && resultsArrival.arrived

  useEffect(() => {
    if (!resultsArrived) {
      return undefined
    }

    // Kept off `isLoading` so the page doesn't dim for it, and separate from the main load's abort
    // controller so neither cancels the other.
    const abortController = new AbortController()
    const timeout = setTimeout(() => {
      dispatch(
        viewGame(gameId, {
          signal: abortController.signal,
          onSuccess: () => {
            setLastFetch({ gameId, time: Date.now() })
          },
          onError: err => {
            logger.error(`Error refetching a game after its results arrived: ${getErrorStack(err)}`)
          },
        }),
      )
    }, RESULTS_REFETCH_DELAY_MS)

    return () => {
      clearTimeout(timeout)
      abortController.abort()
    }
  }, [dispatch, gameId, resultsArrived])

  useEffect(() => {
    // At the moment the only time a game will really change is when it doesn't have results yet, so
    // we only subscribe in that case. A results-exempt game never gets results, so there is nothing
    // to wait for. If we start updating game records more often, we may want to subscribe all the
    // time
    if (selfUser && !isLoading && !results && !resultsExempt) {
      dispatch(subscribeToGame(gameId))
      return () => {
        // TODO(tec27): We may want to be more picky about when we do this, so we limit the number
        // of requests we send here
        dispatch(unsubscribeFromGame(gameId))
      }
    }

    return () => {}
  }, [gameId, isLoading, results, resultsExempt, dispatch, selfUser])

  useEffect(() => {
    if (
      isPostGame &&
      game &&
      (!selfUser ||
        !game.config.teams.some(t => t.some(p => !p.isComputer && p.id === selfUser.id)))
    ) {
      // If the user isn't in this game, they shouldn't be looking at the post-game screen. Mostly
      // just handles someone getting linked here somehow (or trying to be tricky :) ). Stops
      // potential local errors, nothing this really enables remotely
      navigateToGameResults(game.id, false, undefined, replace)
    }
  }, [isPostGame, game, selfUser])

  const isLive = !!game && !game.results && !game.canceledAt && !resultsExempt

  let headline = t('gameDetails.headlineDefault', 'Results')
  let headlineTone: HeadlineTone = 'neutral'
  if (game?.cancellationReason === 'gameAnomaly') {
    headline = t('game.gameAnomaly', 'Game anomalies detected')
  } else if (game?.canceledAt) {
    headline = t('gameDetails.headlineCanceled', 'Game canceled')
  } else if (isLive) {
    headline = t('gameDetails.headlineInProgress', 'In progress…')
  } else if (selfUser && selfIsParticipant && !masked) {
    const [, result] = game?.results?.find(([id]) => id === selfUser.id) ?? []
    if (result) {
      switch (result.result) {
        case 'win':
          headline = t('gameDetails.headlineVictory', 'Victory!')
          headlineTone = 'positive'
          break
        case 'loss':
          headline = t('gameDetails.headlineDefeat', 'Defeat!')
          headlineTone = 'negative'
          break
        case 'draw':
        case 'unknown':
          headline = t('gameDetails.headlineDraw', 'Draw!')
          break
        default:
          result.result satisfies never
      }
    }
  }

  // A link to a time past the end of the game has nothing to show there.
  const startTimestamp =
    linkedTimestamp !== undefined && (!game?.gameLength || linkedTimestamp * 1000 < game.gameLength)
      ? linkedTimestamp
      : undefined

  const onWatchReplay = (fromSeconds?: number) => {
    if (!replayInfo || !IS_ELECTRON) return

    recordReplayView(gameId, 'watch')
    setIsDownloadingReplay(true)

    dispatch(
      watchReplayFromUrl(
        replayInfo,
        gameId,
        {
          onSuccess: () => {
            setIsDownloadingReplay(false)
          },
          onError: err => {
            setIsDownloadingReplay(false)
            logger.error(`Error watching replay: ${getErrorStack(err)}`)
            dispatch(
              openSimpleDialog(
                t('replays.watch.errorTitle', 'Error loading replay'),
                t(
                  'replays.watch.errorBody',
                  'There was a problem downloading or loading the replay. Please try again later.',
                ),
              ),
            )
          },
        },
        fromSeconds !== undefined ? replayFrameForSeconds(fromSeconds) : undefined,
      ),
    )
  }
  const watchFromLinkedTime = useStableCallback((fromSeconds: number | undefined) => {
    onWatchReplay(fromSeconds)
  })

  const hasReplay = !!replayInfo
  const hasLoadedGame = !!game
  // Changes whenever another history entry becomes current, including a new entry for this same
  // URL, which gets the offer again.
  const historyState: unknown = useHistoryState()
  useEffect(() => {
    if (!IS_ELECTRON || !hasLoadedGame || !hasReplay || startTimestamp === undefined) {
      return
    }

    const offerKey = linkedTimeOfferKey(gameId, startTimestamp)
    if (wasLinkedTimeOffered(historyState, offerKey)) {
      return
    }
    const offeredState = withLinkedTimeOffered(historyState, offerKey)
    if (!offeredState) {
      // An overlay's entry is current, so the offer waits until the page's own entry is again.
      return
    }
    history.replaceState(offeredState, '')

    dispatch(
      openDialog({
        type: DialogType.WatchReplayFrom,
        initData: { timestampSeconds: startTimestamp, onWatch: watchFromLinkedTime },
      }),
    )
  }, [
    dispatch,
    gameId,
    hasLoadedGame,
    hasReplay,
    historyState,
    startTimestamp,
    watchFromLinkedTime,
  ])

  const feedback = useGameRecordFeedback(gameId, game)
  const canReport = feedback.candidates.length > 0
  const openReportDialog = (initialReportedUserId?: SbUserId) => {
    dispatch(
      openDialog({
        type: DialogType.ReportGame,
        initData: {
          gameId,
          reportedUserCandidates: [...feedback.candidates],
          initialReportedUserId,
        },
      }),
    )
  }

  const isDisputed = !!game?.disputable && !game.canceledAt
  const showDisputeState = isDisputed && (selfIsParticipant || canManageGameReports)
  const isReviewPending = isDisputed && game.disputeRequested && !game.disputeReviewed
  // The flag is as of the last fetch, so the game's own state (which socket updates can change) is
  // checked too.
  const showRequestReview = canRequestReview && isDisputed && !game.disputeRequested

  const disputeNotice = showDisputeState ? getDisputeNotice(game, t) : undefined

  const onRequestReview = () => {
    if (isUpdatingReviewRequest) {
      return
    }

    dispatch(
      requestGameReviewWithFeedback(gameId, {
        snackbarController,
        onStart: () => setIsUpdatingReviewRequest(true),
        onDone: () => setIsUpdatingReviewRequest(false),
      }),
    )
  }

  const onDismissReviewRequest = () => {
    if (isUpdatingReviewRequest) {
      return
    }

    dispatch(
      dismissGameReviewRequest(gameId, {
        onStart: () => setIsUpdatingReviewRequest(true),
        onSuccess: () => {
          setIsUpdatingReviewRequest(false)
          snackbarController.showSnackbar(
            t('gameDetails.reviewRequestDismissed', 'Review request dismissed.'),
          )
        },
        onError: err => {
          setIsUpdatingReviewRequest(false)
          dispatch(viewGame(gameId, { onSuccess: () => {}, onError: () => {} }))
          logger.error(`Error dismissing a game review request: ${getErrorStack(err)}`)
          snackbarController.showSnackbar(
            t(
              'gameDetails.reviewRequestDismissError',
              "Couldn't dismiss the review request. It may already have been handled.",
            ),
          )
        },
      }),
    )
  }

  const menuGroups = getResultsMenuGroups({
    hasReplay,
    isElectron: IS_ELECTRON,
    canManageGameReports,
    hasDebugPermission,
    isDisputable: !!game?.disputable,
    isMatchmaking: game?.config.gameSource === GameSource.Matchmaking,
    isReviewPending,
  })

  const onMenuItem = (kind: ResultsMenuItemKind) => {
    switch (kind) {
      case 'saveReplay':
        if (replayInfo) {
          dispatch(openDialog({ type: DialogType.SaveReplay, initData: { replayInfo } }))
        }
        break

      case 'downloadReplay':
        if (replayInfo) {
          recordReplayView(gameId, 'download')
          const a = document.createElement('a')
          a.href = replayInfo.url
          a.target = '_blank'
          a.click()
        }
        break

      case 'resolveResults':
        dispatch(openDialog({ type: DialogType.ResolveGameResults, initData: { gameId } }))
        break

      case 'refundPoints':
        if (game) {
          dispatch(
            openDialog({
              type: DialogType.RefundGamePoints,
              initData: {
                gameId,
                teams: game.config.teams.map(team =>
                  team
                    .filter(p => !p.isComputer)
                    .map(p => ({ id: p.id, name: usersById.get(p.id)?.name ?? '' })),
                ),
              },
            }),
          )
        }
        break

      case 'dismissReviewRequest':
        onDismissReviewRequest()
        break

      case 'copyGameId':
        navigator.clipboard.writeText(gameId).catch(err => {
          logger.error(`Error writing game ID to clipboard: ${getErrorStack(err)}`)
        })
        break

      default:
        kind satisfies never
    }
  }

  let primaryAction: ResultsActionBarProps['primary']
  if (hasReplay && IS_ELECTRON) {
    primaryAction = {
      label: isDownloadingReplay
        ? t('gameDetails.buttonWatchReplayLoading', 'Loading…')
        : t('gameDetails.buttonWatchReplay', 'Watch replay'),
      iconStart: 'play_circle',
      disabled: isDownloadingReplay,
      onClick: () => onWatchReplay(),
    }
  } else if (hasReplay && !IS_ELECTRON && window.SB_DEEP_LINK_SCHEME) {
    primaryAction = {
      label: t('gameDetails.buttonOpenInApp', 'Open in ShieldBattery'),
      iconStart: 'open_in_new',
      onClick: () => {
        window.location.href = getGameDeepLink(window.SB_DEEP_LINK_SCHEME!, gameId, startTimestamp)
      },
    }
  }

  return (
    <Container layoutScroll>
      {game ? (
        <GameResultsBanner
          game={game}
          map={map}
          headline={headline}
          headlineTone={headlineTone}
          isLive={isLive}
          showDisputed={showDisputeState}
          showReviewRequested={showDisputeState && isReviewPending}
          masked={masked}
        />
      ) : null}
      {disputeNotice ? (
        <DisputeNotice>
          <DisputeNoticeIcon icon='info' />
          <span>{disputeNotice}</span>
        </DisputeNotice>
      ) : null}
      <ResultsActionBar
        primary={primaryAction}
        showRequestReview={showRequestReview}
        requestReviewDisabled={isUpdatingReviewRequest}
        onRequestReview={onRequestReview}
        showReport={canReport}
        onReport={() => openReportDialog()}
        menuGroups={menuGroups}
        disabledMenuItems={isUpdatingReviewRequest ? DISABLED_WHILE_UPDATING : NO_DISABLED_ITEMS}
        onMenuItem={onMenuItem}
        viewCount={hasReplay ? (replayViewerCount ?? 0) : 0}
        spoilerFree={spoilerFree}
        setSpoilerFree={setSpoilerFree}
        hideSpoilerFree={showsOutcomeAlways}
      />
      <SummaryPage
        gameId={gameId}
        game={game}
        loadingError={loadingError}
        isLoading={isLoading}
        feedback={feedback}
        onReport={openReportDialog}
        masked={masked}
        showNoReplayNotice={
          !!game &&
          !isLoading &&
          !loadingError &&
          isReplayKnownMissing({ game, hasReplay, lastFetchedAt, viewerId: selfUser?.id })
        }
      />
    </Container>
  )
}

const NO_DISABLED_ITEMS: ReadonlySet<ResultsMenuItemKind> = new Set()
const DISABLED_WHILE_UPDATING: ReadonlySet<ResultsMenuItemKind> = new Set(['dismissReviewRequest'])

const LoadingError = styled.div`
  ${bodyLarge};
  width: 100%;
  margin-top: 32px;
  margin-bottom: 48px;
  padding: 0 24px;
`

const SummaryRoot = styled.div<{ $isLoading?: boolean }>`
  width: 100%;
  margin-top: 24px;
  padding: 0 24px;

  display: grid;
  grid-auto-flow: row;
  grid-auto-rows: max-content;
  grid-template-columns: repeat(8, 1fr);
  grid-gap: 24px 24px;

  opacity: ${props => (props.$isLoading ? 0.6 : 1)};
  transition: opacity linear 100ms;
`

const MAP_SIZE = ((960 - 48 - 24) / 8) * 3

const MapContainer = styled.div`
  grid-column: 6 / 9;
  height: auto;

  text-align: center;
`

const StyledMapThumbnail = styled(ReduxMapThumbnail)`
  ${elevationPlus1};
  height: auto;
`

const PlayerListContainer = styled.div`
  grid-column: 1 / 6;

  display: flex;
  flex-direction: column;
  gap: 16px;
`

const NoReplayNotice = styled.div`
  ${bodyMedium};

  padding: 0 8px;

  display: flex;
  align-items: center;
  gap: 8px;

  color: var(--theme-on-surface-variant);
`

const PlayerListCard = styled(Card)`
  padding: 8px;
`

const TeamLabel = styled.div`
  ${labelMedium};
  ${singleLine};

  height: 24px;
  line-height: 24px;
  margin: 0 8px;

  color: var(--theme-on-surface-variant);
`

type ConfigAndResult = [config: GameConfigPlayer, result: ReconciledPlayerResult | undefined]

function SummaryPage({
  gameId,
  game,
  loadingError,
  isLoading,
  feedback,
  onReport,
  masked,
  showNoReplayNotice,
}: {
  gameId: string
  game?: ReadonlyDeep<GameRecordJson>
  loadingError?: Error
  isLoading: boolean
  feedback: GameFeedbackState
  onReport: (userId: SbUserId) => void
  /** Hides the outcome and everything derived from it. */
  masked: boolean
  /** Says that no replay was uploaded for the game. */
  showNoReplayNotice: boolean
}) {
  const dispatch = useAppDispatch()
  const { t } = useTranslation()
  const hasDebugPermission = !!useSelfPermissions()?.debug

  const mapId = game?.mapId
  const map = useAppSelector(s => (mapId ? s.maps.byId.get(mapId) : undefined))
  const mmrChanges = useAppSelector(s => s.games.mmrChangesById.get(gameId))
  const debugInfo = useAppSelector(s => s.games.debugInfoById.get(gameId))

  const [configAndResults, teamLabels] = useMemo((): [
    Map<SbUserId | string, ConfigAndResult>,
    string[],
  ] => {
    const result = new Map<SbUserId | string, ConfigAndResult>()

    if (!game) {
      return [result, []]
    }

    const teamLabels =
      isTeamType(game.config.gameType) && map
        ? getTeamNames(
            {
              gameType: game.config.gameType,
              gameSubType: game.config.gameSubType,
              umsForces: map.mapData.umsForces,
            },
            t,
          )
        : []

    for (let i = 0; i < game.config.teams.length; i++) {
      const team = game.config.teams[i]
      for (let j = 0; j < team.length; j++) {
        const p = team[j]
        // Computers annoyingly have no unique ID, so we create one here :(
        const key = p.isComputer ? `${i}-${j}` : p.id
        result.set(key, [p, undefined])
      }
    }

    if (game.results) {
      for (const [id, r] of game.results) {
        // Results and the player config are written separately, so a result can reference a user
        // the config doesn't list (e.g. inconsistent/corrupted rows) -- drop those rather than
        // taking down the whole page.
        const entry = result.get(id)
        if (entry) {
          entry[1] = r
        }
      }
    }

    return [result, teamLabels]
  }, [game, map, t])

  useEffect(() => {
    if (mapId) {
      dispatch(batchGetMapInfo(mapId))
    }
  }, [dispatch, mapId])

  if (loadingError) {
    // TODO(tec27): Handle specific errors, e.g. not found vs server error
    return (
      <LoadingError>
        {t('gameDetails.errorLoading', 'There was a problem loading this game.')}
      </LoadingError>
    )
  }
  if (!game) {
    return <LoadingDotsArea />
  }

  const showTeams = isTeamType(game.config.gameType)
  const playerListItems = game.config.teams.flatMap((team, i) => {
    const elems = team.map((p, j) => {
      const key = p.isComputer ? `${i}-${j}` : p.id
      const [config, result] = configAndResults.get(key)!
      return (
        <PlayerResult
          key={String(key)}
          config={config}
          result={result}
          raceAssigned={!game.canceledAt}
          mmrChange={!p.isComputer ? mmrChanges?.get(p.id) : undefined}
          hideOutcome={masked}
        />
      )
    })

    if (showTeams) {
      elems.unshift(
        <TeamLabel key={`team-${i}`}>
          {teamLabels.length > i
            ? teamLabels[i]
            : t('game.teamName.number', {
                defaultValue: 'Team {{teamNumber}}',
                teamNumber: i + 1,
              })}
        </TeamLabel>,
      )
    }

    return elems
  })

  return (
    <SummaryRoot $isLoading={isLoading}>
      <PlayerListContainer>
        <ResultsFeedbackContext.Provider value={{ feedback, onReport }}>
          <GameFeedbackMenuProvider gameId={gameId} feedback={feedback}>
            <PunishForGameMenuProvider gameId={gameId}>
              <PlayerListCard>{playerListItems}</PlayerListCard>
            </PunishForGameMenuProvider>
          </GameFeedbackMenuProvider>
        </ResultsFeedbackContext.Provider>
        {showNoReplayNotice ? (
          <NoReplayNotice>
            <MaterialIcon icon='info' size={20} />
            {t('gameDetails.noReplays', 'No replays were uploaded for this game.')}
          </NoReplayNotice>
        ) : null}
      </PlayerListContainer>
      <MapContainer>
        {map ? <StyledMapThumbnail mapId={map.id} size={MAP_SIZE} showInfoLayer /> : null}
      </MapContainer>

      {/*
        Replays are read by the app's parser, which only exists in Electron. Keyed by game because
        this page instance is reused across game navigations, and a transcript must never carry
        over to (or finish loading into) another game's page.
      */}
      {IS_ELECTRON && hasDebugPermission && debugInfo ? (
        <ChatTranscriptSection
          key={gameId}
          sides={getChatSides(game.config)}
          replays={debugInfo.replays ?? []}
          draftMessages={debugInfo.draftMessages ?? []}
          gameStartTime={game.startTime}
        />
      ) : null}
      {hasDebugPermission && debugInfo ? (
        <DebugInfoDisplay gameId={gameId} debugInfo={debugInfo} />
      ) : null}
    </SummaryRoot>
  )
}

const PlayerResultRow = styled.div`
  position: relative;
  width: 100%;
  display: flex;
  align-items: center;

  & + ${TeamLabel} {
    margin-top: 16px;
  }
`

const PlayerResultContainer = styled.button`
  ${buttonReset};

  height: 56px;
  padding: 8px;
  flex: 1 1 auto;
  min-width: 0;

  display: flex;
  align-items: center;
  cursor: pointer;
  text-align: left;
`

/**
 * Commend and report buttons at the end of a row. The column is reserved on every row while any
 * player can still be commended or reported, so the other columns line up; the buttons themselves
 * appear on hover or keyboard focus.
 */
const FeedbackActions = styled.div`
  width: 92px;
  flex-shrink: 0;
  padding-left: 12px;

  display: flex;

  opacity: 0;
  transition: opacity 150ms ease-out;

  ${PlayerResultRow}:hover &, ${PlayerResultRow}:focus-within & {
    opacity: 1;
  }
`

const FeedbackButton = styled(IconButton)`
  width: 40px;
  min-height: 40px;
`

const CommendButton = styled(FeedbackButton)`
  color: var(--theme-amber);
`

const ReportButton = styled(FeedbackButton)`
  color: var(--theme-negative);
`

interface ResultsFeedbackContextValue {
  feedback: GameFeedbackState
  onReport: (userId: SbUserId) => void
}

/** The current user's commend/report state for the game whose results are shown. */
const ResultsFeedbackContext = React.createContext<ResultsFeedbackContextValue>({
  feedback: {
    candidates: [],
    commendAvailability: () => ({ kind: 'available' }),
    givenFeedback: () => undefined,
    commend: () => {},
  },
  onReport: () => {},
})

const RaceRoot = styled.div`
  position: relative;
  width: auto;
  height: 32px;
`

const StyledRaceIcon = styled(RaceIcon)`
  width: auto;
  height: 100%;
  aspect-ratio: 1;
`

const SelectedRandomIcon = styled(RaceIcon)`
  position: absolute;
  bottom: 0;
  right: 0;

  && {
    width: 20px;
    height: 20px;
  }

  & > * {
    text-shadow: 0 0 2px rgba(0, 0, 0, 0.7);
  }
`

const PlayerAvatar = styled(Avatar)`
  width: 40px;
  height: 40px;
  margin-left: 8px;
`

const StyledComputerAvatar = styled(ComputerAvatar).attrs({ size: 40 })`
  width: 40px;
  height: 40px;
  margin-left: 8px;
  color: var(--theme-on-surface-variant);
`

const PlayerName = styled.div`
  ${titleLarge};
  ${singleLine};
  margin-left: 16px;
  margin-right: 8px;
  flex-grow: 1;
`

const MmrChangeColumn = styled.div`
  width: 136px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
`

const GameResultColumn = styled.div`
  width: 72px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
`

const StyledGameResultText = styled(GameResultText)`
  ${bodyMedium};
  ${singleLine};
  width: 100%;
  text-align: right;
`

const StyledPointsChangeText = styled(MmrChangeText)`
  ${bodyMedium};
  ${singleLine};
  text-align: right;
`

export interface PlayerResultProps {
  className?: string
  config: GameConfigPlayer
  result?: ReconciledPlayerResult
  raceAssigned?: boolean
  mmrChange?: ReadonlyDeep<PublicMatchmakingRatingChangeJson>
  /** Hides the player's result and rating change. */
  hideOutcome?: boolean
}

export function PlayerResult({
  className,
  config,
  result,
  raceAssigned = true,
  mmrChange,
  hideOutcome = false,
}: PlayerResultProps) {
  const { t } = useTranslation()
  const { feedback, onReport } = useContext(ResultsFeedbackContext)
  const shortTimestampFormat = useFormat(shortTimestamp)
  // Reserved on every row while any player can still be commended or reported, so columns align
  const showFeedbackColumn = feedback.candidates.length > 0
  const user = useAppSelector(s => (config.isComputer ? undefined : s.users.byId.get(config.id)))
  const [buttonProps, rippleRef] = useButtonState({
    onClick: () => user && navigateToUserProfile(user.id, user.name),
  })
  const { onContextMenu, contextMenuPopoverProps } = useContextMenu()

  const isCandidate = !config.isComputer && feedback.candidates.includes(config.id)
  const name = user?.name ?? ''
  const commendAvailability = isCandidate ? feedback.commendAvailability(config.id) : undefined
  const commendBlocked = commendAvailability
    ? commendBlockedText(commendAvailability, name, t, shortTimestampFormat)
    : undefined
  const commendLabel = t('gameCommend.action', 'Commend')
  const reportLabel = t('gameReport.action', 'Report')

  // Hover is tracked on the whole row (and the ripple spans it) so the highlight stays lit behind
  // the feedback buttons and while hovering them
  const { onMouseEnter, onMouseLeave, ...containerProps } = buttonProps

  const row = (
    <PlayerResultRow
      onContextMenu={config.isComputer ? undefined : onContextMenu}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}>
      <Ripple ref={rippleRef} />
      <PlayerResultContainer className={className} {...containerProps}>
        <RaceRoot>
          <StyledRaceIcon race={raceAssigned ? (result?.race ?? config.race) : config.race} />
          {raceAssigned && result?.race && config.race === 'r' ? (
            <SelectedRandomIcon race='r' />
          ) : null}
        </RaceRoot>
        {config.isComputer ? (
          <StyledComputerAvatar />
        ) : (
          <PlayerAvatar user={user?.name ?? ''} image={user?.avatarUrl} />
        )}
        <PlayerName>
          {config.isComputer ? t('game.playerName.computer', 'Computer') : (user?.name ?? '')}
        </PlayerName>
        {mmrChange && !hideOutcome ? (
          <MmrChangeColumn>
            <StyledPointsChangeText change={mmrChange} />
          </MmrChangeColumn>
        ) : undefined}
        {hideOutcome ? null : (
          <GameResultColumn>
            <StyledGameResultText result={result?.result ?? 'unknown'} />
          </GameResultColumn>
        )}
      </PlayerResultContainer>
      {showFeedbackColumn ? (
        <FeedbackActions>
          {isCandidate ? (
            <>
              <Tooltip
                text={commendBlocked ?? commendLabel}
                position='top'
                tabIndex={commendBlocked ? 0 : -1}>
                <CommendButton
                  icon={<CommendIcon />}
                  ariaLabel={commendBlocked ?? commendLabel}
                  disabled={!!commendBlocked}
                  onClick={() => feedback.commend(config.id, name)}
                />
              </Tooltip>
              <Tooltip text={reportLabel} position='top' tabIndex={-1}>
                <ReportButton
                  icon={<MaterialIcon icon='flag' />}
                  ariaLabel={reportLabel}
                  onClick={() => onReport(config.id)}
                />
              </Tooltip>
            </>
          ) : null}
        </FeedbackActions>
      ) : null}
    </PlayerResultRow>
  )

  if (config.isComputer) {
    return row
  }

  return (
    <>
      <ConnectedUserContextMenu userId={config.id} popoverProps={contextMenuPopoverProps} />
      {row}
    </>
  )
}

export interface GameResultTextProps {
  className?: string
  result: ReconciledResult
}

const PositiveText = styled.span`
  color: var(--theme-positive);
`

const NegativeText = styled.span`
  color: var(--theme-negative);
`

export function GameResultText({ className, result }: GameResultTextProps) {
  const { t } = useTranslation()

  const resultLabel = getResultLabel(result, t)
  switch (result) {
    case 'win':
      return <PositiveText className={className}>{resultLabel}</PositiveText>
    case 'loss':
      return <NegativeText className={className}>{resultLabel}</NegativeText>
    case 'draw':
      return <span className={className}>{resultLabel}</span>
    case 'unknown':
      return <span className={className}>—</span>
    default:
      return assertUnreachable(result)
  }
}

function MmrChangeText({
  className,
  change,
}: {
  className?: string
  change: PublicMatchmakingRatingChangeJson
}) {
  const { t } = useTranslation()

  const roundPoints = Math.round(change.points)
  const roundChange = Math.round(change.pointsChange)
  const changeWithoutBonus = Math.round(change.pointsChange - change.bonusUsedChange)
  const bonusChange = Math.round(change.bonusUsedChange)

  const PointsOverview = useCallback(
    (props: { $position: TooltipPosition }) => (
      <TooltipContent
        $position={props.$position}
        style={
          {
            '--theme-positive': 'var(--theme-positive-invert)',
            '--theme-negative': 'var(--theme-negative-invert)',
          } as any
        }>
        <div>
          <div>
            {t('gameDetails.summary.pointsBase', 'Base')}:{' '}
            <NumberDelta delta={changeWithoutBonus} />
          </div>
          <div>
            {t('gameDetails.summary.pointsBonus', 'Bonus')}: <NumberDelta delta={bonusChange} />
          </div>
        </div>
      </TooltipContent>
    ),
    [t, changeWithoutBonus, bonusChange],
  )

  const roundRating = Math.round(change.rating)
  const ratingChange = Math.round(change.ratingChange)

  return (
    <>
      {/* Ratings (and rating changes) are zeroed by the server until placements complete, so the
          MMR portion is meaningless (and misleading) to show until then. */}
      {change.lifetimeGames >= NUM_PLACEMENT_MATCHES ? (
        <span>
          {roundRating} {t('gameDetails.summary.mmr', 'MMR')} (<NumberDelta delta={ratingChange} />)
        </span>
      ) : null}
      <Tooltip className={className} text={''} ContentComponent={PointsOverview} position={'right'}>
        <span>
          {roundPoints} {t('gameDetails.summary.rp', 'RP')} (<NumberDelta delta={roundChange} />)
        </span>
      </Tooltip>
    </>
  )
}

function NumberDelta({ className, delta }: { className?: string; delta: number }) {
  if (delta === 0) {
    return <span className={className}>+0</span>
  } else if (delta > 0) {
    return <PositiveText className={className}>+{delta}</PositiveText>
  } else {
    return <NegativeText className={className}>{delta}</NegativeText>
  }
}

const DebugInfoSection = styled(m.div)`
  grid-column: 1 / -1;
  width: 100%;
  margin-top: 24px;
`

const DebugCard = styled(m.div)`
  ${containerStyles(ContainerLevel.Normal)};
  /** NOTE(tec27): We set border radius + shadow via style to avoid issues with layout animations */
  padding: 16px;
`

const DebugSectionTitle = styled(m.div)`
  ${titleLarge};

  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;

  color: var(--theme-on-surface-variant);

  &:hover,
  &:focus-visible {
    color: var(--theme-on-surface);
    cursor: pointer;
    outline: none;
  }
`

const ExpandIconContainer = styled(m.div)`
  display: flex;
  flex-direction: column;
  justify-content: center;
`

const DebugCollapsibleContent = styled(m.div)<{ $open: boolean }>`
  height: ${props => (props.$open ? 'auto' : 0)};
  overflow: hidden;
`

const DebugSubsectionTitle = styled.div`
  ${titleMedium};
  margin-top: 32px;
  color: var(--theme-on-surface);
`

const ReportTitle = styled.div`
  ${titleSmall};
  margin-block: 24px 8px;
  color: var(--theme-on-surface);
`

const NetworkSessionLine = styled.div`
  ${bodyMedium};
  margin-bottom: 8px;
  color: var(--theme-on-surface);
  user-select: text;
`

const DebugTableContainer = styled.div`
  width: 100%;
  margin-bottom: 16px;

  border: 1px solid var(--theme-outline-variant);
  border-radius: 8px;
  contain: paint;
`

const DebugTable = styled.table`
  width: 100%;

  th,
  td {
    ${bodyMedium};
    padding: 8px;
    text-align: left;

    vertical-align: middle;
  }

  td > svg {
    vertical-align: middle;
  }

  th {
    ${containerStyles(ContainerLevel.Normal)};
    ${labelMedium};
    color: var(--theme-on-surface-variant);
  }
`

const ResultCell = styled.td<{ $result: GameClientResult }>`
  color: ${props => {
    switch (props.$result) {
      case GameClientResult.Victory:
        return 'var(--theme-positive)'
      case GameClientResult.Defeat:
        return 'var(--theme-negative)'
      case GameClientResult.Disconnected:
        return 'var(--theme-on-surface-variant)'
      case GameClientResult.Playing:
      default:
        return 'var(--theme-on-surface)'
    }
  }};
`

const HasReportCell = styled.td<{ $hasReport: boolean }>`
  color: ${props => (props.$hasReport ? 'var(--theme-positive)' : 'var(--theme-negative)')};
`

const ServedByCell = styled.td<{ $fallback: boolean }>`
  color: ${props => (props.$fallback ? 'var(--theme-amber)' : 'var(--theme-on-surface)')};
`

function getClientResultLabel(result: GameClientResult, t: TFunction): string {
  switch (result) {
    case GameClientResult.Playing:
      return t('gameDetails.debugInfo.clientResult.playing', 'Playing')
    case GameClientResult.Disconnected:
      return t('gameDetails.debugInfo.clientResult.disconnected', 'Disconnected')
    case GameClientResult.Defeat:
      return t('gameDetails.debugInfo.clientResult.defeat', 'Defeat')
    case GameClientResult.Victory:
      return t('gameDetails.debugInfo.clientResult.victory', 'Victory')
    default:
      return String(result)
  }
}

/** Formats a relay-serving-history row's relay cell, e.g. `"us-east (50)"`, falling back to the
 * bare relay id when the coordinator recorded no region for it. */
function formatRelay(relayId: number, region: string | undefined): string {
  return region ? `${region} (${relayId})` : String(relayId)
}

/**
 * Maps each slot to the relay it was homed on at session create, from the relay history's home
 * events. Events that don't name their slots (recorded before they did) are still attributable when
 * there was a single home relay, since every slot was on it; otherwise their slots map to nothing.
 */
function homeRelaysBySlot(
  relays: ReadonlyDeep<NetcodeV2RelayEvent[]>,
  slots: ReadonlyArray<number>,
): Map<number, ReadonlyDeep<NetcodeV2HomeRelayEvent>> {
  const homes = relays.filter(
    (event): event is ReadonlyDeep<NetcodeV2HomeRelayEvent> => event.kind === 'home',
  )
  const bySlot = new Map<number, ReadonlyDeep<NetcodeV2HomeRelayEvent>>()
  for (const home of homes) {
    const homedSlots = home.slots ?? (homes.length === 1 ? slots : [])
    for (const slot of homedSlots) {
      bySlot.set(slot, home)
    }
  }
  return bySlot
}

/**
 * Names how a slot's requested region was chosen. Blank when it requested none (there's no
 * selection to describe) and when the record carries a region but no `manual` flag (the client
 * didn't report how the pick was made, so neither label would be truthful).
 */
function formatRegionSource(entry: ReadonlyDeep<NetcodeV2RequestedRegion>, t: TFunction): string {
  if (entry.region === undefined || entry.manual === undefined) {
    return ''
  }
  return entry.manual
    ? t('gameDetails.debugInfo.network.selectionManual', 'Manual')
    : t('gameDetails.debugInfo.network.selectionAuto', 'Auto')
}

const DEBUG_OPEN_TRANSITION: Transition = {
  type: 'spring',
  mass: 4,
  stiffness: 550,
  damping: 48,
}

const DEBUG_CLOSE_TRANSITION: Transition = {
  type: 'spring',
  mass: 4,
  stiffness: 700,
  damping: 100,
}

const SubmittedIcon = styledWithAttrs(MaterialIcon, { icon: 'check' })`
  color: var(--theme-positive);
`

const NotSubmittedIcon = styledWithAttrs(MaterialIcon, { icon: 'close' })`
  color: var(--theme-negative);
`

const DebugReplayActions = styled.div`
  display: flex;
  gap: 4px;
`

function DebugInfoDisplay({
  gameId,
  debugInfo,
}: {
  gameId: string
  debugInfo: ReadonlyDeep<GameDebugInfoJson>
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const longTimestampFormat = useFormat(longTimestamp)
  const longTimestampWithSecondsFormat = useFormat(longTimestampWithSeconds)
  const [open, setOpen] = useState(false)
  const [isDownloadingReplay, setIsDownloadingReplay] = useState(false)

  const onWatchReplay = (replay: ReadonlyDeep<GameReplayDebugInfo>) => {
    if (!IS_ELECTRON || isDownloadingReplay) return

    setIsDownloadingReplay(true)
    dispatch(
      watchReplayFromUrl({ gameId, id: replay.id, url: replay.url, hash: replay.hash }, gameId, {
        onSuccess: () => setIsDownloadingReplay(false),
        onError: err => {
          setIsDownloadingReplay(false)
          logger.error(`Error watching replay: ${getErrorStack(err)}`)
          dispatch(
            openSimpleDialog(
              t('replays.watch.errorTitle', 'Error loading replay'),
              t(
                'replays.watch.errorBody',
                'There was a problem downloading or loading the replay. Please try again later.',
              ),
            ),
          )
        },
      }),
    )
  }

  const transition = open ? DEBUG_OPEN_TRANSITION : DEBUG_CLOSE_TRANSITION

  // Map replays by uploadedByUserId for quick lookup
  const replaysByUserId = useMemo(() => {
    const map = new Map<SbUserId, ReadonlyDeep<GameReplayDebugInfo>>()
    if (debugInfo.replays) {
      for (const replay of debugInfo.replays) {
        map.set(replay.uploadedByUserId, replay)
      }
    }
    return map
  }, [debugInfo.replays])

  const homeRelayBySlot = homeRelaysBySlot(
    debugInfo.netcodeV2.relays,
    debugInfo.netcodeV2.requestedRegions.map(entry => entry.slot),
  )

  const sortedReports = debugInfo.reportedResults.slice().sort((a, b) => {
    // Sort by reported time - earliest first, undefined/null last
    if (!a.reportedAt && !b.reportedAt) return 0
    if (!a.reportedAt) return 1
    if (!b.reportedAt) return -1
    return a.reportedAt - b.reportedAt
  })

  return (
    <DebugInfoSection layoutScroll>
      <DebugCard layout style={{ borderRadius: 4 }} transition={transition}>
        <DebugSectionTitle
          onClick={() => setOpen(open => !open)}
          onKeyPress={e => {
            console.dir(e)
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              setOpen(open => !open)
            }
          }}
          layout
          transition={transition}
          tabIndex={0}>
          <span>{t('gameDetails.debugInfo.title', 'Debug Information')}</span>
          <ExpandIconContainer
            animate={{
              rotate: open ? -180 : 0,
            }}
            transition={transition}>
            <MaterialIcon icon={'expand_circle_down'} />
          </ExpandIconContainer>
        </DebugSectionTitle>
        <DebugCollapsibleContent $open={open} layout transition={transition}>
          <div>
            <DebugSubsectionTitle>
              {t('gameDetails.debugInfo.reportedResults', 'Individual Reports Summary')}
            </DebugSubsectionTitle>
            <DebugTableContainer>
              <DebugTable>
                <thead>
                  <tr>
                    <th>{t('gameDetails.debugInfo.player', 'Player')}</th>
                    <th>{t('gameDetails.debugInfo.reportedAt', 'Reported At')}</th>
                    <th>{t('gameDetails.debugInfo.hasReport', 'Has Report')}</th>
                    <th>{t('gameDetails.debugInfo.reportedTime', 'Reported Time')}</th>
                    <th>{t('gameDetails.debugInfo.replay', 'Replay')}</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedReports.map(report => {
                    const replay = replaysByUserId.get(report.userId)
                    return (
                      <tr key={report.userId}>
                        <td>
                          <ConnectedUsername userId={report.userId} />
                        </td>
                        <td>
                          {report.reportedAt ? (
                            <Tooltip
                              text={longTimestampWithSecondsFormat.format(report.reportedAt)}
                              position='top'>
                              {longTimestampFormat.format(report.reportedAt)}
                            </Tooltip>
                          ) : (
                            '—'
                          )}
                        </td>
                        <HasReportCell $hasReport={!!report.reportedResults}>
                          {report.reportedResults ? <SubmittedIcon /> : <NotSubmittedIcon />}
                        </HasReportCell>
                        <td>
                          {report.reportedResults
                            ? getGameDurationString(report.reportedResults.time)
                            : '—'}
                          {report.endCause === 'graphicsDeviceLost' ? (
                            <div>
                              {t(
                                'gameDetails.debugInfo.endCause.graphicsDeviceLost',
                                'Lost graphics device',
                              )}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          {replay ? (
                            <DebugReplayActions>
                              {IS_ELECTRON ? (
                                <Tooltip
                                  text={t('gameDetails.buttonWatchReplay', 'Watch replay')}
                                  position='top'>
                                  <IconButton
                                    icon={<MaterialIcon icon='play_arrow' />}
                                    title={t('gameDetails.buttonWatchReplay', 'Watch replay')}
                                    disabled={isDownloadingReplay}
                                    onClick={() => onWatchReplay(replay)}
                                  />
                                </Tooltip>
                              ) : null}
                              <Tooltip
                                text={t('gameDetails.debugInfo.downloadReplay', 'Download replay')}
                                position='top'>
                                <IconButton
                                  icon={<MaterialIcon icon='download' />}
                                  title={t(
                                    'gameDetails.debugInfo.downloadReplay',
                                    'Download replay',
                                  )}
                                  onClick={() => {
                                    const a = document.createElement('a')
                                    a.href = replay.url
                                    a.target = '_blank'
                                    a.click()
                                  }}
                                />
                              </Tooltip>
                            </DebugReplayActions>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </DebugTable>
            </DebugTableContainer>
          </div>
          {sortedReports.some(r => r.reportedResults) && (
            <div>
              <DebugSubsectionTitle>
                {t('gameDetails.debugInfo.detailedResults', 'Detailed Individual Results')}
              </DebugSubsectionTitle>
              {sortedReports
                .filter(r => r.reportedResults)
                .map(report => (
                  <div key={report.userId} style={{ marginBottom: '16px' }}>
                    <ReportTitle>
                      <Trans t={t} i18nKey='gameDetails.debugInfo.reportTitle'>
                        Report from <ConnectedUsername userId={report.userId} />:
                      </Trans>
                    </ReportTitle>
                    <DebugTableContainer>
                      <DebugTable>
                        <thead>
                          <tr>
                            <th>{t('gameDetails.debugInfo.reportedPlayer', 'Player')}</th>
                            <th>{t('gameDetails.debugInfo.reportedResult', 'Result')}</th>
                            <th>{t('gameDetails.debugInfo.reportedRace', 'Race')}</th>
                            <th>{t('gameDetails.debugInfo.reportedAPM', 'APM')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {report
                            .reportedResults!.playerResults.slice(0)
                            .sort(([idA], [idB]) => idA - idB)
                            .map(([playerId, playerResult]) => (
                              <tr key={playerId}>
                                <td>
                                  <ConnectedUsername userId={playerId} />
                                </td>
                                <ResultCell $result={playerResult.result}>
                                  {getClientResultLabel(playerResult.result, t)}
                                </ResultCell>
                                <td>
                                  <StyledRaceIcon race={playerResult.race} />
                                </td>
                                <td>{playerResult.apm}</td>
                              </tr>
                            ))}
                        </tbody>
                      </DebugTable>
                    </DebugTableContainer>
                  </div>
                ))}
            </div>
          )}
          {(debugInfo.netcodeV2.session !== null ||
            debugInfo.netcodeV2.requestedRegions.length > 0) && (
            <div>
              <DebugSubsectionTitle>
                {t('gameDetails.debugInfo.network.title', 'Network')}
              </DebugSubsectionTitle>
              {debugInfo.netcodeV2.session !== null ? (
                <NetworkSessionLine>
                  {t('gameDetails.debugInfo.network.session', 'Session: {{session}}', {
                    session: debugInfo.netcodeV2.session,
                  })}
                </NetworkSessionLine>
              ) : null}
              {debugInfo.netcodeV2.requestedRegions.length > 0 ? (
                <>
                  <ReportTitle>
                    {t('gameDetails.debugInfo.network.requestedRegions', 'Requested regions')}
                  </ReportTitle>
                  <DebugTableContainer>
                    <DebugTable>
                      <thead>
                        <tr>
                          <th>{t('gameDetails.debugInfo.network.slot', 'Slot')}</th>
                          <th>{t('gameDetails.debugInfo.network.player', 'Player')}</th>
                          <th>{t('gameDetails.debugInfo.network.region', 'Region')}</th>
                          <th>{t('gameDetails.debugInfo.network.rtt', 'RTT')}</th>
                          <th>{t('gameDetails.debugInfo.network.selection', 'Selection')}</th>
                          <th>{t('gameDetails.debugInfo.network.servedBy', 'Served by')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {debugInfo.netcodeV2.requestedRegions.map(entry => {
                          const servedBy = homeRelayBySlot.get(entry.slot)
                          // A slot is on a fallback when it asked for a region and was homed on a
                          // relay known to be elsewhere (its region had no live relay at create).
                          const fallback =
                            entry.region !== undefined &&
                            servedBy?.region !== undefined &&
                            servedBy.region !== entry.region
                          return (
                            <tr key={entry.slot}>
                              <td>{entry.slot}</td>
                              <td>
                                <ConnectedUsername userId={entry.userId} />
                                {entry.observer
                                  ? ` ${t('gameDetails.debugInfo.network.observerSuffix', '(obs)')}`
                                  : ''}
                              </td>
                              <td>{entry.region ?? '—'}</td>
                              <td>
                                {entry.rttMs !== undefined
                                  ? t('gameDetails.debugInfo.network.rttValue', '{{rttMs}} ms', {
                                      rttMs: Math.round(entry.rttMs),
                                    })
                                  : ''}
                              </td>
                              <td>{formatRegionSource(entry, t)}</td>
                              <ServedByCell $fallback={fallback}>
                                {servedBy ? formatRelay(servedBy.relayId, servedBy.region) : ''}
                                {fallback
                                  ? ` ${t('gameDetails.debugInfo.network.fallbackSuffix', '(fallback)')}`
                                  : ''}
                              </ServedByCell>
                            </tr>
                          )
                        })}
                      </tbody>
                    </DebugTable>
                  </DebugTableContainer>
                </>
              ) : null}
              {debugInfo.netcodeV2.relays.length > 0 ? (
                <>
                  <ReportTitle>
                    {t('gameDetails.debugInfo.network.relayHistory', 'Relay history')}
                  </ReportTitle>
                  <DebugTableContainer>
                    <DebugTable>
                      <thead>
                        <tr>
                          <th>{t('gameDetails.debugInfo.network.event', 'Event')}</th>
                          <th>{t('gameDetails.debugInfo.network.relay', 'Relay')}</th>
                          <th>{t('gameDetails.debugInfo.network.address', 'Address')}</th>
                          <th>{t('gameDetails.debugInfo.network.at', 'At')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {debugInfo.netcodeV2.relays.map((event, i) => (
                          <tr key={i}>
                            {event.kind === 'home' ? (
                              <>
                                <td>{t('gameDetails.debugInfo.network.home', 'Home')}</td>
                                <td>{formatRelay(event.relayId, event.region)}</td>
                                <td>{event.relayAddr}</td>
                              </>
                            ) : (
                              <>
                                <td>{t('gameDetails.debugInfo.network.rehome', 'Rehome')}</td>
                                <td>
                                  {event.deadRelayId} {'->'}{' '}
                                  {formatRelay(event.newRelayId, event.newRelayRegion)}
                                </td>
                                <td>{event.newRelayAddr}</td>
                              </>
                            )}
                            <td>
                              <Tooltip
                                text={longTimestampWithSecondsFormat.format(event.at)}
                                position='top'>
                                {longTimestampFormat.format(event.at)}
                              </Tooltip>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </DebugTable>
                  </DebugTableContainer>
                </>
              ) : null}
              {debugInfo.netcodeV2.session !== null ? (
                <FlightRecordingsSection gameId={gameId} session={debugInfo.netcodeV2.session} />
              ) : null}
            </div>
          )}
        </DebugCollapsibleContent>
      </DebugCard>
    </DebugInfoSection>
  )
}

type FlightBlobListState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'loaded'; blobs: NetcodeV2FlightBlobInfo[] }
  | { status: 'error'; message: string }

/**
 * Lets an admin list and download a game's stored rally-point2 flight-recorder blobs (one per
 * relay that shipped one) through the server, which holds the tenant signing key — the UI
 * counterpart to running `deployment/coordinator/tools/fetch-flight.mjs` with the key copied off
 * the box.
 */
function FlightRecordingsSection({ gameId, session }: { gameId: string; session: number }) {
  const { t } = useTranslation()
  const longTimestampFormat = useFormat(longTimestamp)
  const longTimestampWithSecondsFormat = useFormat(longTimestampWithSeconds)
  const [listState, setListState] = useState<FlightBlobListState>({ status: 'idle' })
  const [downloadingRelayId, setDownloadingRelayId] = useState<number>()

  const onListBlobs = () => {
    setListState({ status: 'loading' })
    fetchJson<NetcodeV2FlightBlobsResponse>(apiUrl`games/${gameId}/flight-recordings`)
      .then(response => {
        setListState({ status: 'loaded', blobs: response.blobs })
      })
      .catch((err: unknown) => {
        logger.error(`Error listing flight recordings for game ${gameId}: ${getErrorStack(err)}`)
        setListState({
          status: 'error',
          message: isFetchError(err)
            ? t(
                'gameDetails.debugInfo.network.flightRecordings.listError',
                'Failed to list recordings ({{status}})',
                { status: err.status },
              )
            : t(
                'gameDetails.debugInfo.network.flightRecordings.listErrorGeneric',
                'Failed to list recordings',
              ),
        })
      })
  }

  const onDownloadBlob = (relayId: number) => {
    setDownloadingRelayId(relayId)
    fetchJson<unknown>(apiUrl`games/${gameId}/flight-recordings/${relayId}`)
      .then(recording => {
        const blobUrl = URL.createObjectURL(
          new Blob([JSON.stringify(recording, null, 2)], { type: 'application/json' }),
        )
        try {
          const a = document.createElement('a')
          a.href = blobUrl
          a.download = `flight-${gameId}-relay-${relayId}.json`
          a.click()
        } finally {
          URL.revokeObjectURL(blobUrl)
        }
      })
      .catch((err: unknown) => {
        logger.error(
          `Error downloading flight recording for game ${gameId} relay ${relayId}: ` +
            getErrorStack(err),
        )
      })
      .finally(() => {
        setDownloadingRelayId(undefined)
      })
  }

  return (
    <div>
      <DebugSubsectionTitle>
        {t('gameDetails.debugInfo.network.flightRecordings.title', 'Flight recordings')}
      </DebugSubsectionTitle>
      <div style={{ marginBottom: '8px' }}>
        <OutlinedButton
          label={t('gameDetails.debugInfo.network.flightRecordings.list', 'List stored recordings')}
          onClick={onListBlobs}
          disabled={listState.status === 'loading'}
        />
      </div>
      {listState.status === 'error' && <NetworkSessionLine>{listState.message}</NetworkSessionLine>}
      {listState.status === 'loaded' && listState.blobs.length === 0 && (
        <NetworkSessionLine>
          {t(
            'gameDetails.debugInfo.network.flightRecordings.empty',
            'No stored recordings for session {{session}}',
            { session },
          )}
        </NetworkSessionLine>
      )}
      {listState.status === 'loaded' && listState.blobs.length > 0 && (
        <DebugTableContainer>
          <DebugTable>
            <thead>
              <tr>
                <th>{t('gameDetails.debugInfo.network.relay', 'Relay')}</th>
                <th>{t('gameDetails.debugInfo.network.flightRecordings.desync', 'Desync')}</th>
                <th>{t('gameDetails.debugInfo.network.flightRecordings.size', 'Size')}</th>
                <th>{t('gameDetails.debugInfo.network.flightRecordings.storedAt', 'Stored At')}</th>
                <th>
                  {t('gameDetails.debugInfo.network.flightRecordings.recording', 'Recording')}
                </th>
              </tr>
            </thead>
            <tbody>
              {listState.blobs.map(({ relayId, pinned, size, lastModifiedMs }) => (
                <tr key={relayId}>
                  <td>{relayId}</td>
                  <td>{pinned ? <MaterialIcon icon='check' /> : '—'}</td>
                  <td>
                    <Tooltip
                      text={t(
                        'gameDetails.debugInfo.network.flightRecordings.sizeTooltip',
                        'Compressed size at rest; the downloaded JSON will be larger',
                      )}
                      position='top'>
                      {prettyBytes(size)}
                    </Tooltip>
                  </td>
                  <td>
                    <Tooltip
                      text={longTimestampWithSecondsFormat.format(lastModifiedMs)}
                      position='top'>
                      {longTimestampFormat.format(lastModifiedMs)}
                    </Tooltip>
                  </td>
                  <td>
                    <Tooltip
                      text={t(
                        'gameDetails.debugInfo.network.flightRecordings.download',
                        'Download recording',
                      )}
                      position='top'>
                      <IconButton
                        icon={<MaterialIcon icon='download' />}
                        title={t(
                          'gameDetails.debugInfo.network.flightRecordings.download',
                          'Download recording',
                        )}
                        disabled={downloadingRelayId === relayId}
                        onClick={() => onDownloadBlob(relayId)}
                      />
                    </Tooltip>
                  </td>
                </tr>
              ))}
            </tbody>
          </DebugTable>
        </DebugTableContainer>
      )}
    </div>
  )
}
