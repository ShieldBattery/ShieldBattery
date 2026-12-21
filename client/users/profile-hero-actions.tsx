import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { SbUserId } from '../../common/users/sb-user-id'
import { useSelfUser } from '../auth/auth-utils'
import { FilledButton, IconButton } from '../material/button'
import { usePopoverController, useRefAnchorPosition } from '../material/popover'
import { Tooltip } from '../material/tooltip'
import { CopyLinkButton } from '../navigation/copy-link-button'
import { useFriendRequestActions, useViewerRelationship } from '../social/viewer-relationship'
import { ConnectedUserContextMenu } from './user-context-menu'

const IconButtons = styled.div`
  display: flex;
  align-items: center;
`

const AddFriendButton = styled(FilledButton)`
  margin-right: 8px;
`

const HeroCopyLinkButton = styled(CopyLinkButton)`
  && {
    color: var(--theme-on-surface);
  }

  &&:hover {
    color: var(--theme-amber);
  }
`

const MoreButton = styled(IconButton)`
  color: var(--theme-on-surface);
`

/**
 * The actions of a profile's hero: "Add friend" (for another player the viewer could befriend),
 * copy link, and the more menu (for any logged-in viewer).
 */
export function ProfileHeroActions({ userId }: { userId: SbUserId }) {
  const selfUser = useSelfUser()
  const { t } = useTranslation()

  return (
    <>
      {selfUser && selfUser.id !== userId ? <AddFriendAction userId={userId} /> : null}
      <IconButtons>
        <HeroCopyLinkButton
          tooltipPosition='bottom'
          startingText={t('users.profile.copyLink', 'Copy link to profile')}
        />
        {selfUser ? <MoreActions key={userId} userId={userId} /> : null}
      </IconButtons>
    </>
  )
}

/**
 * Sends a friend request, or accepts the player's request to the viewer. Hidden when the viewer is
 * already friends with the player, has a request out to them, or has blocked them: the more menu
 * holds the action for each of those.
 */
function AddFriendAction({ userId }: { userId: SbUserId }) {
  const { t } = useTranslation()
  const relationship = useViewerRelationship(userId)
  const friendRequestActions = useFriendRequestActions()
  const [pending, setPending] = useState(false)

  if (relationship !== undefined && relationship !== 'incomingRequest') {
    return null
  }

  return (
    <AddFriendButton
      label={t('users.contextMenu.addFriend', 'Add friend')}
      iconStart='person_add'
      disabled={pending}
      onClick={() => {
        setPending(true)
        const onSettled = () => setPending(false)
        if (relationship === 'incomingRequest') {
          friendRequestActions.accept(userId, onSettled)
        } else {
          friendRequestActions.send(userId, onSettled)
        }
      }}
      testName='profile-add-friend-button'
    />
  )
}

function MoreActions({ userId }: { userId: SbUserId }) {
  const { t } = useTranslation()
  const [anchorRef, anchorX, anchorY, refreshAnchorPos] = useRefAnchorPosition('right', 'top')
  const [menuOpen, openMenu, closeMenu] = usePopoverController({ refreshAnchorPos })

  return (
    <>
      <Tooltip text={t('users.profile.moreActions', 'More actions')} position='bottom'>
        <MoreButton
          ref={anchorRef}
          icon='more_vert'
          ariaLabel={t('users.profile.moreActions', 'More actions')}
          ariaHasPopup='menu'
          ariaExpanded={menuOpen}
          onClick={openMenu}
        />
      </Tooltip>
      <ConnectedUserContextMenu
        userId={userId}
        variant='profile'
        popoverProps={{
          open: menuOpen,
          onDismiss: closeMenu,
          anchorX: anchorX ?? 0,
          anchorY: anchorY ?? 0,
          originX: 'right',
          originY: 'top',
        }}
      />
    </>
  )
}
