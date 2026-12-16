import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { Tooltip } from '../material/tooltip'
import { labelMedium } from '../styles/typography'

const BadgeRoot = styled(Tooltip)`
  display: inline-flex;
  flex-shrink: 0;
`

const Pill = styled.span`
  ${labelMedium};
  height: 20px;
  padding: 0 8px;

  display: inline-flex;
  align-items: center;

  border-radius: 10px;
  background-color: rgb(from var(--theme-amber) r g b / 0.15);
  color: var(--color-amber80);
  white-space: nowrap;
`

/**
 * The Supporter label: a small amber pill marking a user who currently supports ShieldBattery with
 * money. It sits beside the user's title, not on their avatar (which is where the staff badge goes).
 */
export function SupporterBadge({ className }: { className?: string }) {
  const { t } = useTranslation()

  return (
    <BadgeRoot
      className={className}
      text={t('users.supporterBadge.tooltip', 'ShieldBattery Supporter')}
      position='top'
      tabIndex={-1}>
      <Pill>{t('users.supporterBadge.label', 'Supporter')}</Pill>
    </BadgeRoot>
  )
}
