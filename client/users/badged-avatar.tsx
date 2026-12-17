import styled, { css } from 'styled-components'
import { SbUserId } from '../../common/users/sb-user-id'
import { ConnectedAvatar } from '../avatars/avatar'
import { useAppSelector } from '../redux-hooks'
import { StaffBadge } from './staff-badge'
import { SupporterCoin } from './supporter-badge'

const BadgedAvatarRoot = styled.div`
  position: relative;
  flex-shrink: 0;
`

const FillingAvatar = styled(ConnectedAvatar)`
  width: 100%;
  height: 100%;
`

const cornerBadgeStyles = css`
  position: absolute;
  /* Sized/offset relative to the avatar so the composite works at any avatar size, capped at
     the badge's native size so it never grows past the design on large avatars. */
  width: 55%;
  height: 55%;
  max-width: 22px;
  max-height: 22px;
  top: -10%;
  right: -14%;
`

const CornerStaffBadge = styled(StaffBadge)`
  ${cornerBadgeStyles};
`

const CornerSupporterCoin = styled(SupporterCoin)`
  ${cornerBadgeStyles};
`

/**
 * A user's avatar with a coin anchored over its top-right corner (bottom-right is reserved for
 * presence status): the staff badge for staff, else the supporter coin for supporters. Renders a
 * plain avatar for everyone else. Size it by setting width/height via `className` — the coin
 * scales with it.
 */
export function BadgedAvatar({
  userId,
  className,
  showAvailability,
  forceSupporter,
}: {
  userId: SbUserId
  className?: string
  showAvailability?: boolean
  /**
   * Shows the supporter coin even if the user's record doesn't say they are a supporter yet. Staff
   * still get the staff badge.
   */
  forceSupporter?: boolean
}) {
  const hasStaffBadge = useAppSelector(s => s.users.byId.get(userId)?.staffBadge ?? false)
  const isSupporter = useAppSelector(s => s.users.byId.get(userId)?.supporter ?? false)

  let coin: React.ReactNode = null
  if (hasStaffBadge) {
    coin = <CornerStaffBadge />
  } else if (isSupporter || forceSupporter) {
    coin = <CornerSupporterCoin />
  }

  return (
    <BadgedAvatarRoot className={className}>
      <FillingAvatar userId={userId} showAvailability={showAvailability} />
      {coin}
    </BadgedAvatarRoot>
  )
}
