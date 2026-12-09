import { useAtomValue } from 'jotai'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { MaterialIcon } from '../icons/material/material-icon'
import { Tooltip } from '../material/tooltip'
import { useCanGoBack, useCanGoForward } from '../navigation/history-traversal'
import { navigationTrapActiveAtom } from '../navigation/navigation-trap'
import { SystemBarIconButton } from './system-bar-icon-button'

const Root = styled.div`
  display: flex;
  align-items: center;
`

export function HistoryButtons() {
  const { t } = useTranslation()
  const canGoBack = useCanGoBack()
  const canGoForward = useCanGoForward()
  const trapActive = useAtomValue(navigationTrapActiveAtom)

  return (
    <Root>
      <Tooltip
        text={t('systemBar.history.back', 'Back (Alt + Left)')}
        position='bottom'
        tabIndex={-1}>
        <SystemBarIconButton
          ariaLabel={t('systemBar.history.backLabel', 'Back')}
          icon={<MaterialIcon icon='arrow_back' size={20} />}
          disabled={trapActive || !canGoBack}
          onClick={() => history.back()}
        />
      </Tooltip>
      <Tooltip
        text={t('systemBar.history.forward', 'Forward (Alt + Right)')}
        position='bottom'
        tabIndex={-1}>
        <SystemBarIconButton
          ariaLabel={t('systemBar.history.forwardLabel', 'Forward')}
          icon={<MaterialIcon icon='arrow_forward' size={20} />}
          disabled={trapActive || !canGoForward}
          onClick={() => history.forward()}
        />
      </Tooltip>
    </Root>
  )
}
