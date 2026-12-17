import * as React from 'react'
import { useTranslation } from 'react-i18next'
import styled, { css } from 'styled-components'
import { RaceChar, raceCharToLabel } from '../../common/races'
import { SbUser } from '../../common/users/sb-user'
import { dateTimeFormat, numberFormat, useFormat } from '../i18n/locale-formats'
import { MaterialIcon } from '../icons/material/material-icon'
import { RaceIcon } from '../lobbies/race-icon'
import { getRaceTheme } from '../styles/colors'
import { selectableTextContainer } from '../styles/text-selection'
import {
  bodyLarge,
  bodyMedium,
  labelMedium,
  labelSmall,
  singleLine,
  sofiaSans,
  titleMedium,
} from '../styles/typography'
import { AvailabilityDot } from './availability'
import { FittedName } from './fitted-name'
import { ProfileFlair, ProfileFlairs } from './profile-flairs'
import { ProfileHeroStats } from './profile-hero-stats'
import { PROFILE_MOBILE_INSET, PROFILE_WIDE_INSET } from './profile-layout'
import { ProfileRecord } from './profile-record'
import { RacePattern } from './race-art/race-pattern'

const joinedFormat = dateTimeFormat({ month: 'long', year: 'numeric' })
const groupedFormat = numberFormat()
const winRateFormat = numberFormat({ style: 'percent', maximumFractionDigits: 0 })

/** What follows the hero's bottom edge, which decides how much room the hero leaves for it. */
export type ProfileHeroRanksRow = 'none' | 'single' | 'multiple'

function getBottomPadding(ranksRow: ProfileHeroRanksRow, mobile: boolean): number {
  switch (ranksRow) {
    case 'none':
      return mobile ? 24 : 36
    case 'single':
      return mobile ? 84 : 128
    case 'multiple':
      return mobile ? 72 : 112
    default:
      return ranksRow satisfies never
  }
}

/** A link to one of the player's channels elsewhere (e.g. a streaming site). */
export interface ProfileHeroLink {
  key: string
  href: string
  label: string
}

export interface ProfileHeroProps {
  user: SbUser
  /** The player's headline numbers, or `undefined` if they have no games. */
  stats: ProfileHeroStats | undefined
  /** The number of commends the player has received, once it has loaded. */
  commendCount?: number
  links: ReadonlyArray<ProfileHeroLink>
  /** Whether the player is streaming right now, on any site. */
  isLive: boolean
  flairs?: ReadonlyArray<ProfileFlair>
  ranksRow: ProfileHeroRanksRow
  /** The buttons at the hero's top right (top row on the narrow layout). */
  actions: React.ReactNode
  /** Uses the narrow (mobile web) layout. */
  mobile: boolean
}

const Root = styled.div<{ $race: RaceChar | undefined }>`
  ${selectableTextContainer};
  position: relative;
  width: 100%;
  overflow: hidden;
  container: profile-hero / inline-size;

  background-color: ${props => getRaceTheme(props.$race).hero};
`

const DesktopPattern = styled(RacePattern)<{ $random: boolean }>`
  position: absolute;
  pointer-events: none;

  ${props =>
    props.$random
      ? css`
          top: 100px;
          right: calc(${PROFILE_WIDE_INSET} + 10px);
        `
      : css`
          top: -56px;
          right: calc(${PROFILE_WIDE_INSET} - 200px);

          @container profile-hero (width >= 1440px) {
            top: -64px;
            right: calc(${PROFILE_WIDE_INSET} - 120px);
            width: 640px;
            height: 640px;
          }
        `}
`

const MobilePattern = styled(RacePattern)<{ $neutral: boolean }>`
  position: absolute;
  top: ${props => (props.$neutral ? -40 : -30)}px;
  left: ${props => (props.$neutral ? 170 : 150)}px;
  pointer-events: none;
`

const DesktopContent = styled.div<{ $paddingBottom: number }>`
  position: relative;
  padding: 72px ${PROFILE_WIDE_INSET} ${props => props.$paddingBottom}px;
`

const DesktopActions = styled.div`
  position: absolute;
  top: 24px;
  right: calc(${PROFILE_WIDE_INSET} - 12px);

  display: flex;
  align-items: center;
`

const IdentityRow = styled.div`
  display: flex;
  align-items: flex-start;
  gap: 28px;
`

const NameBlock = styled.div`
  flex: 1 1 0;
  min-width: 0;
`

const Name = styled(FittedName)<{ $mobile: boolean }>`
  margin: 0;
  color: var(--theme-on-surface);
  line-height: ${props => (props.$mobile ? 0.875 : 0.86)};
`

const Title = styled.div<{ $mobile: boolean }>`
  ${titleMedium};
  ${singleLine};
  margin-top: 2px;
  color: var(--theme-on-surface);

  ${props =>
    props.$mobile
      ? ''
      : css`
          font-size: 22px;
          line-height: 28px;
        `};
`

/** Lines the details up with the name, past the avatar and the gap after it. */
const DesktopDetails = styled.div`
  margin-left: 140px;
`

const MobileContent = styled.div<{ $paddingBottom: number }>`
  position: relative;
  padding: 12px ${PROFILE_MOBILE_INSET} ${props => props.$paddingBottom}px;
`

const MobileActions = styled.div`
  height: 48px;
  margin-right: -12px;

  display: flex;
  align-items: center;
  justify-content: flex-end;
`

const MobileName = styled(Name)<{ $live: boolean }>`
  margin-top: ${props => (props.$live ? 18 : 12)}px;
`

const FlairRow = styled(ProfileFlairs)<{ $mobile: boolean }>`
  margin-top: ${props => (props.$mobile ? 14 : 16)}px;
`

/**
 * The top of a player's profile: their identity, headline stats and actions, on a background in
 * the colour of their main race.
 */
export function ProfileHero({
  user,
  stats,
  commendCount,
  links,
  isLive,
  flairs = [],
  ranksRow,
  actions,
  mobile,
}: ProfileHeroProps) {
  const race = stats?.mainRace
  const paddingBottom = getBottomPadding(ranksRow, mobile)

  if (mobile) {
    return (
      <Root $race={race}>
        <MobilePattern race={race} size={race ? 360 : 330} $neutral={!race} />
        <MobileContent $paddingBottom={paddingBottom}>
          <MobileActions>{actions}</MobileActions>
          <HeroAvatar user={user} race={race} isLive={isLive} mobile={true} />
          <MobileName
            forwardedAs='h1'
            name={user.name}
            maxFontSize={80}
            alignToFontSize={18}
            $mobile={true}
            $live={isLive}
          />
          <Title $mobile={true}>
            <ProfileTitle />
          </Title>
          {stats ? <StatStrip stats={stats} mobile={true} /> : null}
          <MetaRows
            user={user}
            race={race}
            commendCount={commendCount}
            links={links}
            hasStats={!!stats}
            mobile={true}
          />
          <FlairRow flairs={flairs} $mobile={true} />
        </MobileContent>
      </Root>
    )
  }

  return (
    <Root $race={race}>
      <DesktopPattern race={race} size={race === 'r' ? 340 : 560} $random={race === 'r'} />
      <DesktopContent $paddingBottom={paddingBottom}>
        <IdentityRow>
          <HeroAvatar user={user} race={race} isLive={isLive} mobile={false} />
          <NameBlock>
            <Name
              forwardedAs='h1'
              name={user.name}
              maxFontSize={128}
              alignToFontSize={22}
              $mobile={false}
            />
            <Title $mobile={false}>
              <ProfileTitle />
            </Title>
          </NameBlock>
        </IdentityRow>
        <DesktopDetails>
          {stats ? <StatStrip stats={stats} mobile={false} /> : null}
          <MetaRows
            user={user}
            race={race}
            commendCount={commendCount}
            links={links}
            hasStats={!!stats}
            mobile={false}
          />
          <FlairRow flairs={flairs} $mobile={false} />
        </DesktopDetails>
      </DesktopContent>
      <DesktopActions>{actions}</DesktopActions>
    </Root>
  )
}

function ProfileTitle() {
  const { t } = useTranslation()
  // TODO(tec27): Build the title feature :)
  return <>{t('users.titles.novice', 'Novice')}</>
}

const AvatarRoot = styled.div<{
  $race: RaceChar | undefined
  $size: number
  $live: boolean
  $mobile: boolean
}>`
  position: relative;
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  flex-shrink: 0;
  /* Puts the top of the circle on the top of the name's capitals. */
  margin-top: ${props => (props.$mobile ? 8 : 9)}px;

  display: flex;
  align-items: center;
  justify-content: center;

  background-color: ${props => getRaceTheme(props.$race).avatar};
  border-radius: 50%;
  color: ${props => getRaceTheme(props.$race).light};

  --availability-dot-ring: ${props => getRaceTheme(props.$race).hero};
  --availability-dot-ring-width: 3px;

  ${props =>
    props.$live
      ? css`
          outline: 3px solid var(--theme-live);
          outline-offset: 2px;
        `
      : ''};
`

const AvatarImage = styled.img`
  display: block;
  width: 100%;
  height: 100%;

  border-radius: 50%;
  object-fit: cover;
`

const HeroAvailabilityDot = styled(AvailabilityDot)<{ $size: number }>`
  right: 4px;
  bottom: 4px;
  transform: none;
  width: ${props => props.$size}px;
  height: ${props => props.$size}px;
  min-width: ${props => props.$size}px;
  min-height: ${props => props.$size}px;
  max-width: ${props => props.$size}px;
  max-height: ${props => props.$size}px;
`

const LiveTag = styled.div<{ $mobile: boolean }>`
  ${labelSmall};
  position: absolute;
  left: 50%;
  bottom: ${props => (props.$mobile ? -12 : -13)}px;
  transform: translateX(-50%);
  height: ${props => (props.$mobile ? 16 : 18)}px;
  padding: 0 6px;

  display: inline-flex;
  align-items: center;

  background-color: var(--theme-live);
  border-radius: 4px;
  color: #fff;
  font-size: ${props => (props.$mobile ? 10 : 11)}px;
  font-weight: 700;
  line-height: 1;
  text-transform: uppercase;
  white-space: nowrap;
`

function HeroAvatar({
  user,
  race,
  isLive,
  mobile,
}: {
  user: SbUser
  race: RaceChar | undefined
  isLive: boolean
  mobile: boolean
}) {
  const { t } = useTranslation()
  const size = mobile ? 64 : 112

  return (
    <AvatarRoot $race={race} $size={size} $live={isLive} $mobile={mobile}>
      {user.avatarUrl ? (
        <AvatarImage src={user.avatarUrl} alt='' />
      ) : (
        <MaterialIcon icon='person' size={Math.round(size * 0.616)} />
      )}
      {isLive ? (
        <LiveTag $mobile={mobile}>{t('twitch.live.badge', 'Live')}</LiveTag>
      ) : (
        <HeroAvailabilityDot userId={user.id} showOffline={true} $size={mobile ? 12 : 21} />
      )}
    </AvatarRoot>
  )
}

const DesktopStrip = styled.div`
  margin-top: 28px;

  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 16px 56px;
`

const MobileStrip = styled.div`
  margin-top: 20px;

  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
`

const StatLabel = styled.div<{ $race: RaceChar }>`
  ${labelMedium};
  ${singleLine};
  margin-bottom: 4px;
  color: ${props => getRaceTheme(props.$race).light};
`

/** A fixed-height line, so the race icon can't push its value lower than the others'. */
const StatValue = styled.div<{ $mobile: boolean }>`
  ${sofiaSans};
  height: ${props => (props.$mobile ? 32 : 44)}px;

  display: flex;
  align-items: center;
  gap: ${props => (props.$mobile ? 8 : 10)}px;

  color: var(--theme-on-surface);
  font-size: ${props => (props.$mobile ? 28 : 40)}px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: ${props => (props.$mobile ? -0.5 : -0.8)}px;
  line-height: ${props => (props.$mobile ? 32 : 44)}px;
  white-space: nowrap;
`

const StatRaceIcon = styled(RaceIcon)<{ $mobile: boolean }>`
  width: ${props => (props.$mobile ? 24 : 32)}px;
  height: ${props => (props.$mobile ? 24 : 32)}px;
  flex-shrink: 0;
`

function StatStrip({ stats, mobile }: { stats: ProfileHeroStats; mobile: boolean }) {
  const { t } = useTranslation()
  const grouped = useFormat(groupedFormat)
  const winRate = useFormat(winRateFormat)
  const race = stats.mainRace
  const raceLabel = raceCharToLabel(race, t)

  const Strip = mobile ? MobileStrip : DesktopStrip
  return (
    <Strip>
      <div>
        <StatLabel $race={race}>{t('users.profile.hero.mainRace', 'Main race')}</StatLabel>
        <StatValue $mobile={mobile}>
          <StatRaceIcon race={race} $mobile={mobile} />
          {raceLabel}
        </StatValue>
      </div>
      <div>
        <StatLabel $race={race}>{t('users.profile.hero.record', 'Record')}</StatLabel>
        <StatValue $mobile={mobile}>
          <ProfileRecord
            wins={stats.wins}
            losses={stats.losses}
            variant='display'
            formatNumber={value => grouped.format(value)}
          />
        </StatValue>
      </div>
      <div>
        <StatLabel $race={race}>{t('users.profile.hero.winRate', 'Win rate')}</StatLabel>
        <StatValue $mobile={mobile}>{winRate.format(stats.winRate)}</StatValue>
      </div>
      <div>
        <StatLabel $race={race}>{t('users.profile.hero.games', 'Games')}</StatLabel>
        <StatValue $mobile={mobile}>{grouped.format(stats.games)}</StatValue>
      </div>
    </Strip>
  )
}

const MetaRoot = styled.div<{ $race: RaceChar | undefined; $mobile: boolean; $hasStats: boolean }>`
  ${props => (props.$mobile ? bodyMedium : bodyLarge)};
  margin-top: ${props => {
    if (props.$mobile) {
      return props.$hasStats ? 18 : 10
    } else {
      return props.$hasStats ? 24 : 16
    }
  }}px;
  color: ${props => getRaceTheme(props.$race).light};
`

const MetaLine = styled.div<{ $mobile: boolean }>`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px ${props => (props.$mobile ? 8 : 10)}px;

  & + & {
    margin-top: 4px;
  }
`

const MetaSeparator = styled.span`
  opacity: 0.7;
`

const MetaLink = styled.a`
  &,
  &:link,
  &:visited {
    color: inherit;
    text-decoration: none;
  }

  &:hover,
  &:focus-visible {
    text-decoration: underline;
  }
`

function MetaRows({
  user,
  race,
  commendCount,
  links,
  hasStats,
  mobile,
}: {
  user: SbUser
  race: RaceChar | undefined
  commendCount: number | undefined
  links: ReadonlyArray<ProfileHeroLink>
  hasStats: boolean
  mobile: boolean
}) {
  const { t } = useTranslation()
  const joined = useFormat(joinedFormat)

  const facts: Array<[key: string, node: React.ReactNode]> = [
    [
      'joined',
      t('users.profile.hero.joined', {
        defaultValue: 'Joined {{date}}',
        date: joined.format(user.created),
      }),
    ],
  ]
  if (commendCount) {
    facts.push([
      'commends',
      t('users.profile.commendCount', {
        defaultValue: '{{count}} commends',
        defaultValue_one: '{{count}} commend',
        count: commendCount,
      }),
    ])
  }
  const linkItems: Array<[key: string, node: React.ReactNode]> = links.map(link => [
    link.key,
    <MetaLink key={link.key} href={link.href} target='_blank' rel='noopener'>
      {link.label}
    </MetaLink>,
  ])

  const lines = mobile ? [facts, linkItems] : [[...facts, ...linkItems]]
  return (
    <MetaRoot $race={race} $mobile={mobile} $hasStats={hasStats}>
      {lines
        .filter(line => line.length > 0)
        .map((line, i) => (
          <MetaLine key={i} $mobile={mobile}>
            {line.map(([key, node], j) => (
              <React.Fragment key={key}>
                {j > 0 ? <MetaSeparator aria-hidden={true}>·</MetaSeparator> : null}
                <span>{node}</span>
              </React.Fragment>
            ))}
          </MetaLine>
        ))}
    </MetaRoot>
  )
}
