import styled from 'styled-components'
import { FilledButton, Label } from '../material/button'

/** The support card's main action, spanning the card. */
export const CardButton = styled(FilledButton)`
  width: 100%;
  min-height: 52px;

  & ${Label} {
    font-size: 16px;
    font-weight: 600;
  }
`
