import { ReactNode } from 'react'
import styled from 'styled-components'
import { MaterialIcon } from '../icons/material/material-icon'
import { DotsIndicator } from '../progress/dots'

const Text = styled.span<{ $hidden: boolean }>`
  opacity: ${props => (props.$hidden ? 0 : 1)};
`

const EndIcon = styled(MaterialIcon)<{ $hidden: boolean }>`
  opacity: ${props => (props.$hidden ? 0 : 1)};
`

/** Lies over the middle of the whole button, which is what it is positioned in. */
const Dots = styled(DotsIndicator)`
  position: absolute;
  inset: 0;
  width: fit-content;
  margin: auto;
`

/**
 * What a button that starts a sandbox game says, and the dots that show in its place while the game
 * is starting. The text keeps its place under them, which holds the button at its width, and keeps
 * naming the button for assistive technology.
 */
export function StartingLabel({ starting, children }: { starting: boolean; children: ReactNode }) {
  return (
    <>
      <Text $hidden={starting}>{children}</Text>
      {starting ? <Dots showImmediately={true} /> : null}
    </>
  )
}

/** The icon at the end of a button with a `StartingLabel`, which makes way for the dots too. */
export function StartingEndIcon({ starting }: { starting: boolean }) {
  return <EndIcon icon='arrow_outward' size={20} $hidden={starting} />
}
