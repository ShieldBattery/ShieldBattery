import * as React from 'react'
import styled from 'styled-components'
import { RaceChar } from '../../common/races'
import { SbUser } from '../../common/users/sb-user'
import { MaterialIcon } from '../icons/material/material-icon'
import { getRaceTheme } from '../styles/colors'

const Root = styled.div<{ $race: RaceChar | undefined; $size: number }>`
  position: relative;
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  flex-shrink: 0;

  display: flex;
  align-items: center;
  justify-content: center;

  background-color: ${props => getRaceTheme(props.$race).avatar};
  border-radius: 50%;
  color: ${props => getRaceTheme(props.$race).light};
`

const AvatarImage = styled.img`
  display: block;
  width: 100%;
  height: 100%;

  border-radius: 50%;
  object-fit: cover;
`

/**
 * A player's avatar on their profile: a circle in the tone of their main race, holding their
 * uploaded image or, without one, a person glyph. `children` are drawn on top of it (e.g. a status
 * badge), positioned against the circle.
 */
export function ProfileAvatar({
  user,
  race,
  size,
  className,
  children,
}: {
  user: SbUser
  /** The player's main race, or `undefined` for a player with no games. */
  race: RaceChar | undefined
  /** The circle's diameter, in pixels. */
  size: number
  className?: string
  children?: React.ReactNode
}) {
  return (
    <Root className={className} $race={race} $size={size}>
      {user.avatarUrl ? (
        <AvatarImage src={user.avatarUrl} alt='' />
      ) : (
        <MaterialIcon icon='person' size={Math.round(size * 0.616)} />
      )}
      {children}
    </Root>
  )
}
