import { useTranslation } from 'react-i18next'
import { SbUserId } from '../../common/users/sb-user-id'
import { useAppDispatch, useAppSelector } from '../redux-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'
import { acceptFriendRequest, sendFriendRequest } from './action-creators'
import { userRelationshipErrorToString } from './relationship-errors'

/** How the current user relates to another user, from the current user's side. */
export type ViewerRelationship = 'friend' | 'incomingRequest' | 'outgoingRequest' | 'blocked'

/**
 * Returns how the current user relates to `userId`, or `undefined` if they have no relationship
 * (or nobody is logged in).
 */
export function useViewerRelationship(userId: SbUserId): ViewerRelationship | undefined {
  return useAppSelector(s => {
    if (s.relationships.friends.has(userId)) {
      return 'friend'
    } else if (s.relationships.incomingRequests.has(userId)) {
      return 'incomingRequest'
    } else if (s.relationships.outgoingRequests.has(userId)) {
      return 'outgoingRequest'
    } else if (s.relationships.blocks.has(userId)) {
      return 'blocked'
    } else {
      return undefined
    }
  })
}

/**
 * Returns functions that send or accept a friend request and report the outcome in a snackbar.
 * `onSettled` is called once the request has finished, whether it succeeded or not.
 */
export function useFriendRequestActions() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const snackbarController = useSnackbarController()

  return {
    send(userId: SbUserId, onSettled?: () => void) {
      dispatch(
        sendFriendRequest(userId, {
          onSuccess: () => {
            snackbarController.showSnackbar(
              t('users.contextMenu.friendRequestSent', 'Friend request sent'),
            )
            onSettled?.()
          },
          onError: err => {
            snackbarController.showSnackbar(
              userRelationshipErrorToString(
                err,
                t(
                  'users.errors.friendsList.errorSendingFriendRequest',
                  'Error sending friend request',
                ),
                t,
              ),
            )
            onSettled?.()
          },
        }),
      )
    },
    accept(userId: SbUserId, onSettled?: () => void) {
      dispatch(
        acceptFriendRequest(userId, {
          onSuccess: () => {
            snackbarController.showSnackbar(
              t('users.contextMenu.friendRequestAccepted', 'Friend request accepted'),
            )
            onSettled?.()
          },
          onError: err => {
            snackbarController.showSnackbar(
              userRelationshipErrorToString(
                err,
                t(
                  'users.errors.friendsList.errorAcceptingFriendRequest',
                  'Error accepting friend request',
                ),
                t,
              ),
            )
            onSettled?.()
          },
        }),
      )
    },
  }
}
