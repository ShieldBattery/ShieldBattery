import { useAtomValue } from 'jotai'
import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { bodyMedium } from '../styles/typography'
import { sessionRestorePendingAtom } from './auth-atoms'

const NoticeContainer = styled.div`
  ${bodyMedium};

  width: 100%;
  padding: 12px 16px;

  background-color: var(--theme-container-high);
  border-radius: 4px;
  color: var(--theme-on-surface-variant);
`

export function SessionRestoreNotice() {
  const { t } = useTranslation()
  const pending = useAtomValue(sessionRestorePendingAtom)

  if (!pending) {
    return null
  }

  return (
    <NoticeContainer role='status' data-testid='session-restore-notice'>
      {t(
        'auth.sessionRestore.notice',
        "We couldn't confirm your saved login with the server. We'll keep trying, and you'll be " +
          "logged in automatically if it's still valid.",
      )}
    </NoticeContainer>
  )
}
