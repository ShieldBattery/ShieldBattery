import { useTranslation } from 'react-i18next'
import styled from 'styled-components'
import { useQuery } from 'urql'
import { AssignedRaceChar, raceCharToLabel, RaceStats } from '../../common/races'
import { urlPath } from '../../common/urls'
import { SbUser } from '../../common/users/sb-user'
import { graphql } from '../gql'
import { numberFormat, useFormat } from '../i18n/locale-formats'
import { RaceIcon } from '../lobbies/race-icon'
import { getRaceColor } from '../styles/colors'
import { bodyMedium } from '../styles/typography'
import { ProfileRecord } from './profile-record'
import { ProfileSectionHeader, ProfileSectionLink } from './profile-section-header'
import {
  getRaceSharePercent,
  getRaceShares,
  getWinRatePercent,
  RaceShare,
} from './profile-sections'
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

const MatchupRows = styled.div`
  margin-top: 8px;
`

const MatchupRow = styled.div<{ $mobile: boolean }>`
  height: 36px;

  display: grid;
  grid-template-columns: minmax(0, 1fr) 48px ${props => (props.$mobile ? 88 : 96)}px;
  align-items: center;

  font-variant-numeric: tabular-nums;

  & + & {
    border-top: 1px solid rgb(from var(--theme-outline-variant) r g b / 0.3);
  }
`

const MatchupRace = styled.div`
  ${bodyMedium};
  font-size: 13px;
  min-width: 0;

  display: flex;
  align-items: center;
  gap: 8px;

  color: var(--theme-on-surface-variant);
`

const MatchupRaceName = styled.span`
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const MatchupWinRate = styled.div`
  ${bodyMedium};
  font-weight: 600;
  text-align: right;
  color: var(--theme-on-surface);
`

const MatchupRecord = styled.div`
  ${bodyMedium};
  text-align: right;
  white-space: nowrap;
  color: var(--color-grey-blue80);
`

const ProfileMatchupsQuery = graphql(/* GraphQL */ `
  query ProfileMatchups($userId: SbUserId!) {
    user(id: $userId) {
      id
      oneVOneMatchups {
        id
        opponentRace
        wins
        losses
      }
    }
  }
`)

/** A player's record against one opponent race. */
export interface ProfileMatchup {
  opponentRace: AssignedRaceChar
  wins: number
  losses: number
}

/**
 * The profile's last section: the less prominent stats, with a link to the Stats sub-page. The race
 * split is shown only for a player who has played more than one race, and the matchups only for
 * one with 1v1 matchmaking games this season.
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
  // `suspense: false` so the rest of the profile doesn't wait on this: the matchups render in once
  // they arrive, and are left out if the request fails.
  const [{ data }] = useQuery({
    query: ProfileMatchupsQuery,
    variables: { userId: user.id },
    requestPolicy: 'cache-and-network',
    context: { suspense: false },
  })

  return (
    <ProfileMoreStatsView
      user={user}
      stats={stats}
      matchups={data?.user?.oneVOneMatchups ?? []}
      mobile={mobile}
    />
  )
}

export function ProfileMoreStatsView({
  user,
  stats,
  matchups,
  mobile,
}: {
  user: SbUser
  stats: Readonly<RaceStats>
  matchups: ReadonlyArray<ProfileMatchup>
  mobile: boolean
}) {
  const { t } = useTranslation()
  const shares = getRaceShares(stats)
  const showRaceSplit = shares.length > 1
  const showMatchups = matchups.length > 0

  return (
    <section>
      <ProfileSectionHeader title={t('users.profile.moreStats', 'More stats')} mobile={mobile}>
        <ProfileSectionLink
          label={t('users.profile.fullStats', 'Full stats')}
          href={urlPath`/users/${user.id}/${user.name}/${UserProfileSubPage.Stats}`}
        />
      </ProfileSectionHeader>
      {showRaceSplit || showMatchups ? (
        <Blocks $mobile={mobile}>
          {showRaceSplit ? <RaceSplit shares={shares} /> : null}
          {showMatchups ? <Matchups matchups={matchups} mobile={mobile} /> : null}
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
          {t('users.profile.gameCount', {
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

function Matchups({
  matchups,
  mobile,
}: {
  matchups: ReadonlyArray<ProfileMatchup>
  mobile: boolean
}) {
  const { t } = useTranslation()
  const percent = useFormat(percentFormat)
  const count = useFormat(countFormat)

  return (
    <div>
      <SubHead>
        {t('users.profile.matchups', 'Matchups')}
        <SubHeadAside>{t('users.profile.matchupsScope', '1v1, this season')}</SubHeadAside>
      </SubHead>
      <MatchupRows>
        {matchups.map(m => {
          const raceLabel = raceCharToLabel(m.opponentRace, t)
          return (
            <MatchupRow key={m.opponentRace} $mobile={mobile}>
              <MatchupRace>
                <LegendIcon race={m.opponentRace} />
                <MatchupRaceName>
                  {t('users.profile.versusRace', {
                    defaultValue: 'vs {{race}}',
                    race: raceLabel,
                  })}
                </MatchupRaceName>
              </MatchupRace>
              <MatchupWinRate>
                {percent.format(getWinRatePercent(m.wins, m.losses) / 100)}
              </MatchupWinRate>
              <MatchupRecord>
                <ProfileRecord
                  wins={m.wins}
                  losses={m.losses}
                  variant='inline'
                  formatNumber={value => count.format(value)}
                />
              </MatchupRecord>
            </MatchupRow>
          )
        })}
      </MatchupRows>
    </div>
  )
}
