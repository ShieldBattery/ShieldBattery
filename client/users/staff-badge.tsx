import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import Logo from '../logos/logo-no-bg.svg?react'
import { elevationPlus2 } from '../material/shadows'
import { Tooltip } from '../material/tooltip'

const BadgeRoot = styled(Tooltip)`
  width: 22px;
  height: 22px;
  display: flex;
`

const BadgeDisc = styled.div`
  ${elevationPlus2};

  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;

  /*
    The logo's shield body inherits currentColor (the global svg fill), so it must be set
    explicitly here: a light shield + the mark's own amber bolt on a saturated navy disc, like a
    miniature app icon. The bright ring frames the coin against both the avatar behind it and the
    surface the avatar sits on.
  */
  color: var(--color-blue99);
  background-color: var(--color-blue40);
  border: 2px solid var(--color-blue90);
  border-radius: 50%;
`

const BadgeLogo = styled(Logo)`
  width: 90%;
  height: 90%;
`

/**
 * The raw staff badge coin: a ShieldBattery logo on a navy disc, shown to mark that an account
 * speaks for ShieldBattery. This is the bare mark with no positioning of its own — most callers
 * want `BadgedAvatar` instead, which anchors it over an avatar automatically.
 */
export function StaffBadge({ className }: { className?: string }) {
  const { t } = useTranslation()

  return (
    <BadgeRoot
      className={className}
      text={t('users.staffBadge.tooltip', 'ShieldBattery staff')}
      position='top'
      tabIndex={-1}>
      <BadgeDisc>
        <BadgeLogo />
      </BadgeDisc>
    </BadgeRoot>
  )
}
