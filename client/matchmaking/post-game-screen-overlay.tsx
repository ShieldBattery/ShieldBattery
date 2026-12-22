import { useAtomValue } from 'jotai'
import { useEffect, useState } from 'react'
import ReactDOM from 'react-dom'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { matchmakingTypeToLabel } from '../../common/matchmaking'
import { useSelfUser } from '../auth/auth-utils'
import { openDialog } from '../dialogs/action-creators'
import { DialogType } from '../dialogs/dialog-type'
import { FocusTrap } from '../dom/focus-trap'
import { useExternalElement } from '../dom/use-external-element-ref'
import {
  navigateToGameResults,
  subscribeToGame,
  unsubscribeFromGame,
} from '../games/action-creators'
import { recentReplayPathsAtom } from '../games/game-atoms'
import { getDisputeNotice, requestGameReviewWithFeedback } from '../games/game-disputes'
import { useGameRecordFeedback } from '../games/game-feedback'
import { jotaiStore } from '../jotai-store'
import { KeyListenerBoundary, useKeyListener } from '../keyboard/key-listener'
import { zIndexDialogScrim } from '../material/zindex'
import { useHistoryNavigationShortcuts } from '../navigation/history-shortcuts'
import { isConnectedAtom } from '../network/network-atoms'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { startReplay } from '../replays/action-creators'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import {
  cancelFindMatch,
  getSearchAgainTypes,
  loadPostGameRecord,
  searchAgainFromGame,
} from './action-creators'
import {
  currentSearchInfoAtom,
  findMatchSelectionAtom,
  foundMatchAtom,
  hasAcceptedAtom,
  matchLaunchingAtom,
} from './matchmaking-atoms'
import {
  closePostGameScreen,
  markPostGameRevealPlayed,
  markPostGameStatsRevealPlayed,
  postGameAtom,
  useIsPostGameScreenOpen,
} from './post-game-atoms'
import { PostGameScreen, PostGameSearchStatus } from './post-game-screen'
import { getPostGamePlayerRatings, getPostGameStats } from './post-game-stats'
import {
  getPostGameLengthMs,
  getPostGameOutcome,
  getPostGameStanding,
  isPostGameRecordDisputed,
} from './post-game-view'
import { useAcceptMatch } from './use-accept-match'

const ESCAPE = 'Escape'

/** Positions the screen under the system bar, on the same layer as the draft screen. */
export const PostGameOverlayRoot = styled.div`
  position: absolute;
  top: var(--sb-system-bar-height, 0);
  left: 0;
  right: 0;
  bottom: 0;
  width: 100%;
  height: calc(100% - var(--sb-system-bar-height, 0));

  contain: content;
  z-index: ${zIndexDialogScrim - 1};
`

/**
 * Handles the keys the screen answers to: Esc closes it, and Alt+Left/Right move through history
 * like they do everywhere else in the app.
 */
export function PostGameScreenKeys({ onClose }: { onClose: () => void }) {
  useHistoryNavigationShortcuts()
  useKeyListener({
    onKeyDown(event) {
      if (event.code === ESCAPE) {
        onClose()
        return true
      }
      return false
    },
  })
  return null
}

/**
 * Holds the screen in its layer, taking keyboard focus and keys while it shows. Dialogs always draw
 * above it, so while any is open (including one that was already open when the screen appeared)
 * the screen leaves keys and focus to it. Menus and popups opened from the screen take the keys
 * while they're open.
 */
export function PostGameScreenLayer({
  children,
  onClose,
}: {
  children: React.ReactNode
  onClose: () => void
}) {
  const [focusableElem, setFocusableElem] = useState<HTMLSpanElement | null>(null)
  const isDialogOpen = useAppSelector(s => s.dialog.history.length > 0)
  return (
    <KeyListenerBoundary active={!isDialogOpen}>
      {isDialogOpen ? null : <PostGameScreenKeys onClose={onClose} />}
      <FocusTrap focusableElem={focusableElem} focusOnMount={!isDialogOpen}>
        <span ref={setFocusableElem} tabIndex={-1}>
          <PostGameOverlayRoot>{children}</PostGameOverlayRoot>
        </span>
      </FocusTrap>
    </KeyListenerBoundary>
  )
}

/**
 * Shows the post-game screen of the matchmaking game the user last left while its history entry
 * is the current one.
 */
export function PostGameScreenOverlay() {
  const portalElem = useExternalElement()
  const postGame = useAtomValue(postGameAtom)
  const isOpen = useIsPostGameScreenOpen()

  return ReactDOM.createPortal(
    postGame && isOpen ? <ConnectedPostGameScreen key={postGame.gameId} /> : null,
    portalElem,
  )
}

function useSearchStatus(): PostGameSearchStatus {
  const searchInfo = useAtomValue(currentSearchInfoAtom)
  const foundMatch = useAtomValue(foundMatchAtom)
  const hasAccepted = useAtomValue(hasAcceptedAtom)
  const isLaunching = useAtomValue(matchLaunchingAtom)

  if (foundMatch || isLaunching) {
    return { kind: 'found', accepted: hasAccepted || isLaunching }
  } else if (searchInfo) {
    return { kind: 'searching', startTime: searchInfo.startTime }
  } else {
    return { kind: 'idle' }
  }
}

function ConnectedPostGameScreen() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()
  const postGame = useAtomValue(postGameAtom)!
  const { gameId, matchmakingType } = postGame
  const selfUser = useSelfUser()
  const isConnected = useAtomValue(isConnectedAtom)

  const game = useAppSelector(s => s.games.byId.get(gameId))
  const mmrChanges = useAppSelector(s => s.games.mmrChangesById.get(gameId))
  const mmrChange = mmrChanges?.get(postGame.selfId)
  const storedStats = useAppSelector(s => s.games.playerStatsById.get(gameId))
  const canRequestReview = useAppSelector(s => s.games.reviewRequestableIds.has(gameId))
  const currentSeason = useAppSelector(s => s.selfRank.currentSeason)
  const preferencesByType = useAppSelector(s => s.matchmakingPreferences.byType)
  const matchmakingStatusByType = useAppSelector(s => s.matchmakingStatus.byType)
  const findMatchSelection = useAtomValue(findMatchSelectionAtom)
  const replayPath = useAtomValue(recentReplayPathsAtom).get(gameId)
  const searchStatus = useSearchStatus()
  const { acceptInProgress, triggerAccept } = useAcceptMatch()
  const feedback = useGameRecordFeedback(gameId, game)
  const [isRequestingReview, setIsRequestingReview] = useState(false)
  const [openedAt] = useState(() => new Date())

  // Keep the game's record current while the screen shows: its result, a dispute or an admin's
  // resolution can all land while the user looks at it. Socket subscriptions don't survive a
  // reconnect, so this starts over (and refetches what was missed) whenever the connection does.
  useEffect(() => {
    if (!isConnected) {
      return undefined
    }

    const abortController = new AbortController()
    dispatch(subscribeToGame(gameId))
    dispatch(
      loadPostGameRecord(gameId, {
        signal: abortController.signal,
        onSuccess: () => {},
        onError: () => {},
      }),
    )
    return () => {
      abortController.abort()
      dispatch(unsubscribeFromGame(gameId))
    }
  }, [isConnected, gameId, dispatch])

  // Results that arrive through the game's own updates don't carry the user's league changes, so
  // the record is fetched once more for them.
  const hasResults = !!game?.results
  const needsViewerStanding = hasResults && !postGame.viewerStanding && !!mmrChange
  useEffect(() => {
    if (!needsViewerStanding || !isConnected) {
      return undefined
    }
    const abortController = new AbortController()
    dispatch(
      loadPostGameRecord(gameId, {
        signal: abortController.signal,
        onSuccess: () => {},
        onError: () => {},
      }),
    )
    return () => abortController.abort()
  }, [needsViewerStanding, isConnected, gameId, dispatch])

  // The update that marks a game disputed doesn't say whether the user can ask for a review, so
  // the record is fetched once more when it turns disputed.
  const isDisputed = isPostGameRecordDisputed(game)
  useEffect(() => {
    if (!isDisputed || !isConnected) {
      return undefined
    }
    const abortController = new AbortController()
    dispatch(
      loadPostGameRecord(gameId, {
        signal: abortController.signal,
        onSuccess: () => {},
        onError: () => {},
      }),
    )
    return () => abortController.abort()
  }, [isDisputed, isConnected, gameId, dispatch])

  const outcome = getPostGameOutcome(postGame, game)
  const standing = getPostGameStanding({
    postGame,
    outcome,
    hasServerResult: hasResults,
    mmrChange,
    season: postGame.viewerStanding?.season ?? postGame.preGameStanding?.season ?? currentSeason,
    at: openedAt,
  })

  const stats = getPostGameStats({
    postGame,
    outcome,
    storedStats,
    ratings: getPostGamePlayerRatings(postGame, mmrChanges),
  })

  const searchTypes = getSearchAgainTypes({
    gameType: matchmakingType,
    selfId: selfUser?.id,
    sessionSelection: findMatchSelection,
    isSelectedType: type => !!preferencesByType.get(type)?.selected,
    isEnabledType: type => !!matchmakingStatusByType.get(type)?.enabled,
  })
  const searchCaption = searchTypes.map(type => matchmakingTypeToLabel(type, t)).join(' · ')

  const onClose = () => closePostGameScreen(gameId)

  return (
    <PostGameScreenLayer onClose={onClose}>
      <PostGameScreen
        postGame={postGame}
        outcome={outcome}
        standing={standing}
        gameLengthMs={getPostGameLengthMs(postGame, game)}
        disputeNotice={outcome === 'disputed' && game ? getDisputeNotice(game, t) : undefined}
        canRequestReview={canRequestReview && !!game && !game.disputeRequested}
        isRequestingReview={isRequestingReview}
        hasReplay={!!replayPath}
        feedback={feedback}
        stats={stats}
        searchStatus={searchStatus}
        searchCaption={searchCaption}
        readyUpInProgress={acceptInProgress}
        onClose={onClose}
        onSearchAgain={() => dispatch(searchAgainFromGame(matchmakingType))}
        onCancelSearch={() => dispatch(cancelFindMatch({ onSuccess: () => {}, onError: () => {} }))}
        onReadyUp={() => triggerAccept()}
        onWatchReplay={() => {
          if (replayPath) {
            dispatch(startReplay({ path: replayPath }))
          }
        }}
        onFullDetails={() => navigateToGameResults(gameId)}
        onReport={userId =>
          dispatch(
            openDialog({
              type: DialogType.ReportGame,
              initData: {
                gameId,
                reportedUserCandidates: [...feedback.candidates],
                initialReportedUserId: userId,
              },
            }),
          )
        }
        onRequestReview={() => {
          if (isRequestingReview) {
            return
          }
          dispatch(
            requestGameReviewWithFeedback(gameId, {
              snackbarController,
              onStart: () => setIsRequestingReview(true),
              onDone: () => setIsRequestingReview(false),
            }),
          )
        }}
        onReportBug={() => dispatch(openDialog({ type: DialogType.BugReport }))}
        onRevealPlayed={() => markPostGameRevealPlayed(jotaiStore, gameId)}
        onStatsRevealPlayed={() => markPostGameStatsRevealPlayed(jotaiStore, gameId)}
      />
    </PostGameScreenLayer>
  )
}
