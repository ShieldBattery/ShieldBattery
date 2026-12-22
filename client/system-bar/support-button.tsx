import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { MaterialIcon } from '../icons/material/material-icon'
import { buttonReset } from '../material/button-reset'
import { push } from '../navigation/routing'
import { labelLarge } from '../styles/typography'

const Button = styled.button`
  ${buttonReset};
  ${labelLarge};

  height: 24px;
  padding: 0 12px 0 8px;

  display: flex;
  align-items: center;
  gap: 6px;

  border: 1px solid var(--theme-primary);
  border-radius: 12px;
  color: var(--color-blue80);
  -webkit-app-region: no-drag;

  &:hover {
    background-color: rgb(from var(--color-blue80) r g b / 0.08);
  }

  &:active {
    background-color: rgb(from var(--color-blue80) r g b / 0.12);
  }
`

export function SupportButton() {
  const { t } = useTranslation()

  return (
    <Button onClick={() => push('/support')}>
      <MaterialIcon icon='favorite' size={16} />
      <span>{t('systemBar.support', 'Support')}</span>
    </Button>
  )
}
