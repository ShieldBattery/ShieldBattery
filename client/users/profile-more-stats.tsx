import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { raceCharToLabel, RaceStats } from '../../common/races'
import { urlPath } from '../../common/urls'
import { SbUser } from '../../common/users/sb-user'
import { numberFormat, useFormat } from '../i18n/locale-formats'
import { RaceIcon } from '../lobbies/race-icon'
import { getRaceColor } from '../styles/colors'
import { bodyMedium } from '../styles/typography'
import { ProfileSectionHeader, ProfileSectionLink } from './profile-section-header'
import { getRaceSharePercent, getRaceShares, RaceShare } from './profile-sections'
import { UserProfileSubPage } from './user-profile-sub-page'

const percentFormat = numberFormat({ style: 'percent', maximumFractionDigits: 0 })
const countFormat = numberFormat({ useGrouping: true })

const Blocks = styled.div<{ $mobile: boolean }>`
  margin-top: ${props => (props.$mobile ? 12 : 20)}px;

  display: grid;
  grid-template-columns: ${props => (props.$mobile ? 'minmax(0, 1fr)' : '1fr 1fr')};
  gap: ${props => (props.$mobile ? '28px' : '0 96px')};
`

const SubHead = styled.div`
  ${bodyMedium};
  font-weight: 500;
  color: var(--theme-on-surface-variant);
`

const SubHeadAside = styled.span`
  margin-left: 6px;
  font-weight: 400;
  color: var(--color-grey-blue70);
`

const Bar = styled.div`
  height: 8px;
  margin-top: 14px;

  display: flex;
  gap: 2px;
`

const Segment = styled.div`
  min-width: 2px;
  border-radius: 2px;
`

const Legend = styled.div`
  ${bodyMedium};
  font-size: 13px;
  margin-top: 12px;

  display: flex;
  flex-wrap: wrap;
  gap: 6px 20px;

  color: var(--color-grey-blue80);
  font-variant-numeric: tabular-nums;
`

const LegendItem = styled.span`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
`

const LegendIcon = styled(RaceIcon)`
  width: 16px;
  height: 16px;
  flex-shrink: 0;
`

const LegendRace = styled.span`
  color: var(--theme-on-surface-variant);
`

/**
 * The profile's last section: the less prominent stats, with a link to the Stats sub-page. The race
 * split is shown only for a player who has played more than one race.
 */
export function ProfileMoreStats({
  user,
  stats,
  mobile,
}: {
  user: SbUser
  stats: Readonly<RaceStats>
  mobile: boolean
}) {
  const { t } = useTranslation()
  const shares = getRaceShares(stats)

  return (
    <section>
      <ProfileSectionHeader title={t('users.profile.moreStats', 'More stats')} mobile={mobile}>
        <ProfileSectionLink
          label={t('users.profile.fullStats', 'Full stats')}
          href={urlPath`/users/${user.id}/${user.name}/${UserProfileSubPage.Stats}`}
        />
      </ProfileSectionHeader>
      {shares.length > 1 ? (
        <Blocks $mobile={mobile}>
          <RaceSplit shares={shares} />
        </Blocks>
      ) : null}
    </section>
  )
}

function RaceSplit({ shares }: { shares: ReadonlyArray<RaceShare> }) {
  const { t } = useTranslation()
  const percent = useFormat(percentFormat)
  const count = useFormat(countFormat)
  const totalGames = shares.reduce((sum, s) => sum + s.games, 0)

  return (
    <div>
      <SubHead>
        {t('users.profile.races', 'Races')}
        <SubHeadAside>
          {t('users.profile.raceGames', {
            defaultValue_one: '{{formattedCount}} game',
            defaultValue: '{{formattedCount}} games',
            count: totalGames,
            formattedCount: count.format(totalGames),
          })}
        </SubHeadAside>
      </SubHead>
      <Bar>
        {shares.map(s => (
          <Segment
            key={s.race}
            style={{ flex: `${s.games} 1 0`, backgroundColor: getRaceColor(s.race) }}
          />
        ))}
      </Bar>
      <Legend>
        {shares.map(s => {
          const sharePercent = getRaceSharePercent(s.share)
          const raceLabel = raceCharToLabel(s.race, t)
          return (
            <LegendItem key={s.race}>
              <LegendIcon race={s.race} ariaLabel={raceLabel} />
              <LegendRace>{raceLabel}</LegendRace>
              {sharePercent === 'lessThanOne'
                ? t('users.profile.raceShareBelowOne', {
                    defaultValue: '<{{percent}}',
                    percent: percent.format(0.01),
                  })
                : percent.format(sharePercent / 100)}
            </LegendItem>
          )
        })}
      </Legend>
    </div>
  )
}
