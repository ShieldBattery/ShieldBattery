import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { elevationPlus2 } from '../material/shadows'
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
 * money. It sits beside the user's title; the matching mark on their avatar is `SupporterCoin`.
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

const CoinRoot = styled(Tooltip)`
  width: 22px;
  height: 22px;
  display: flex;
`

const CoinDisc = styled.div`
  ${elevationPlus2};

  width: 100%;
  height: 100%;
  /* A dark amber disc inside a bright ring, so the coin reads against both the avatar behind it
     and the surface the avatar sits on. */
  background-color: var(--color-amber20);
  border: 2px solid var(--theme-amber);
  border-radius: 50%;
`

/**
 * The heart is scaled inside an SVG that fills the disc's content box, rather than by sizing the
 * SVG, so it stays centred on the box the disc is painted from at any coin size: a separately
 * sized, flex-centred box lands on a different fractional pixel than the disc and looks off-centre.
 */
const CoinHeart = styled.svg`
  width: 100%;
  height: 100%;
  display: block;
  fill: var(--theme-amber);
`

/**
 * The raw supporter coin: a filled amber heart on a dark amber disc, shown over the avatar of a
 * user who currently supports ShieldBattery with money. This is the bare mark with no positioning
 * of its own, mirroring `StaffBadge`.
 */
export function SupporterCoin({ className }: { className?: string }) {
  const { t } = useTranslation()

  return (
    <CoinRoot
      className={className}
      text={t('users.supporterBadge.tooltip', 'ShieldBattery Supporter')}
      position='top'
      tabIndex={-1}>
      <CoinDisc>
        <CoinHeart viewBox='0 0 24 24' aria-hidden={true}>
          <path
            transform='translate(12 12) scale(0.7) translate(-12 -12)'
            d='M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z'
          />
        </CoinHeart>
      </CoinDisc>
    </CoinRoot>
  )
}
