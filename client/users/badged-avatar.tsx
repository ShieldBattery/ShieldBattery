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
  width: 55%;
  height: 55%;
  max-width: 22px;
  max-height: 22px;
  /*
    Below the size cap the coin scales with the avatar and overlaps its corner by 10% / 14%. At
    the cap the coin stops growing, so its centre is instead held on the avatar circle's edge at 45
    degrees, which is 14.64% = (1 - cos 45deg) / 2 of the avatar's size from each side (11px is
    half the cap).
  */
  top: max(-10%, calc(14.64% - 11px));
  right: max(-14%, calc(14.64% - 11px));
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
