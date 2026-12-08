import { useState } from 'react'
import styled from 'styled-components'
import { SbUser } from '../../../common/users/sb-user'
import { bodyMedium } from '../../styles/typography'
import { UsernameField } from '../username-field'

const Container = styled.div`
  max-width: 480px;
  padding: 16px;

  display: flex;
  flex-direction: column;
  gap: 24px;
`

const Picked = styled.div`
  ${bodyMedium};
`

export function UsernameFieldTest() {
  const [picked, setPicked] = useState<SbUser>()

  return (
    <Container>
      <UsernameField label='Dense' dense={true} onPick={setPicked} />
      <UsernameField label='Regular' onPick={setPicked} />
      <Picked>Last picked: {picked ? `${picked.name} (#${picked.id})` : 'nobody yet'}</Picked>
    </Container>
  )
}
