import type { TFunction } from 'i18next'
import { ReadonlyDeep } from 'type-fest'
import { getErrorStack } from '../../common/errors'
import { GameSource } from '../../common/games/configuration'
import { GameRecordJson, ReviewRequestErrorCode } from '../../common/games/games'
import { openSimpleDialog } from '../dialogs/action-creators'
import { ThunkAction } from '../dispatch-registry'
import i18n from '../i18n/i18next'
import logger from '../logging/logger'
import { isFetchError } from '../network/fetch-errors'
import { SnackbarController } from '../snackbars/snackbar-controller-registry'
import { requestGameReview, viewGame } from './action-creators'

/**
 * The notice explaining what a disputed game's results changed, followed by where its review
 * stands if one was requested.
 */
export function getDisputeNotice(
  game: ReadonlyDeep<Pick<GameRecordJson, 'config' | 'disputeRequested' | 'disputeReviewed'>>,
  t: TFunction,
): string {
  const effectsNotice =
    game.config.gameSource === GameSource.Matchmaking
      ? t(
          'gameDetails.disputeNoticeMatchmaking',
          "The players' reported results didn't agree, so no rating, points or win/loss " +
            'changes were applied.',
        )
      : t(
          'gameDetails.disputeNoticeCustom',
          "The players' reported results didn't agree, so no win/loss changes were applied.",
        )
  let reviewNotice: string | undefined
  if (game.disputeRequested && !game.disputeReviewed) {
    reviewNotice = t(
      'gameDetails.disputeNoticeReviewPending',
      'An admin has been asked to review this game.',
    )
  } else if (game.disputeRequested && game.disputeReviewed) {
    reviewNotice = t(
      'gameDetails.disputeNoticeReviewDismissed',
      'An admin reviewed this game and left its results as they were.',
    )
  }
  return reviewNotice ? `${effectsNotice} ${reviewNotice}` : effectsNotice
}

/**
 * Asks an admin to review a disputed game, telling the user how it went: a snackbar once the
 * request is in, or a dialog naming what went wrong. `onStart` and `onDone` bracket the request.
 */
export function requestGameReviewWithFeedback(
  gameId: string,
  {
    snackbarController,
    onStart,
    onDone,
  }: { snackbarController: SnackbarController; onStart: () => void; onDone: () => void },
): ThunkAction {
  return dispatch => {
    const t = i18n.t
    dispatch(
      requestGameReview(gameId, {
        onStart,
        onSuccess: () => {
          onDone()
          snackbarController.showSnackbar(
            t('gameDetails.reviewRequested', 'Review requested. An admin will look at this game.'),
          )
        },
        onError: err => {
          onDone()
          // Whatever went wrong, the game may have changed underneath the page (another player
          // requested a review first, or an admin resolved it), so show its current state.
          dispatch(viewGame(gameId, { onSuccess: () => {}, onError: () => {} }))

          const code = isFetchError(err) ? err.code : undefined
          let message: string
          if (code === ReviewRequestErrorCode.AlreadyRequested) {
            message = t(
              'gameDetails.reviewRequestErrorAlreadyRequested',
              'A review of this game has already been requested.',
            )
          } else if (code === ReviewRequestErrorCode.NotDisputed) {
            message = t(
              'gameDetails.reviewRequestErrorNotDisputed',
              "This game's results are no longer disputed.",
            )
          } else if (code === ReviewRequestErrorCode.SeasonFinalized) {
            message = t(
              'gameDetails.reviewRequestErrorSeasonFinalized',
              "This game's season has been finalized, so its results can no longer be reviewed.",
            )
          } else {
            logger.error(`Error requesting a game review: ${getErrorStack(err)}`)
            message = t(
              'gameDetails.reviewRequestErrorGeneric',
              'Something went wrong while requesting a review. Please try again later.',
            )
          }
          dispatch(
            openSimpleDialog(
              t('gameDetails.reviewRequestErrorTitle', "Couldn't request a review"),
              message,
            ),
          )
        },
      }),
    )
  }
}
