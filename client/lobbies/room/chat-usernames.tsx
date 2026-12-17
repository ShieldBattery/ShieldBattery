import * as React from 'react'
import { SbUserId } from '../../../common/users/sb-user-id'
import { useMentionFilterClick } from '../../messaging/mention-hooks'
import { SystemImportant } from '../../messaging/message-layout'
import { ConnectedUsername } from '../../users/connected-username'
import { LobbyUserMenu } from '../lobby-menu-items'

/** A clickable username as it appears inside a lobby's system chat lines. */
export function Username({ userId }: { userId: SbUserId }) {
  const filterClick = useMentionFilterClick()
  return (
    <SystemImportant>
      <ConnectedUsername userId={userId} filterClick={filterClick} UserMenu={LobbyUserMenu} />
    </SystemImportant>
  )
}

/**
 * A best-of series' side as it appears inside a lobby's system chat lines: the side's name when it
 * has one, otherwise its members as clickable usernames.
 */
export function SystemSide({ members, name }: { members: ReadonlyArray<SbUserId>; name?: string }) {
  if (name !== undefined) {
    return <SystemImportant>{name}</SystemImportant>
  }
  return (
    <>
      {members.map((userId, i) => (
        <React.Fragment key={userId}>
          {i > 0 ? ', ' : null}
          <Username userId={userId} />
        </React.Fragment>
      ))}
    </>
  )
}
