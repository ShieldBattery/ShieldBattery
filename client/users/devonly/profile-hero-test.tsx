import styled from 'styled-components'
import { RaceChar } from '../../../common/races'
import { SbUser } from '../../../common/users/sb-user'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { FilledButton, IconButton } from '../../material/button'
import { titleMedium } from '../../styles/typography'
import { ProfileHero, ProfileHeroLink, ProfileHeroRanksRow } from '../profile-hero'
import { ProfileHeroStats } from '../profile-hero-stats'
import { UserProfileSubPage } from '../user-profile-sub-page'
import { UserProfileDetailPage, UserProfileSubPageHeader } from '../user-profile-sub-page-header'

const JOINED = Date.UTC(2023, 2, 14)

function makeUser(name: string): SbUser {
  return { id: makeSbUserId(1_000_000), name, created: JOINED }
}

function makeStats(mainRace: RaceChar, wins = 742, losses = 595): ProfileHeroStats {
  const games = wins + losses
  return { mainRace, wins, losses, games, winRate: wins / games }
}

const TWITCH: ProfileHeroLink[] = [
  { key: 'twitch', href: 'https://twitch.tv/stardust_bw', label: 'twitch.tv/stardust_bw' },
]

interface HeroCase {
  title: string
  name: string
  stats: ProfileHeroStats | undefined
  commendCount?: number
  links?: ProfileHeroLink[]
  isLive?: boolean
  ranksRow?: ProfileHeroRanksRow
  own?: boolean
}

const CASES: HeroCase[] = [
  { title: 'Zerg', name: 'Stardust', stats: makeStats('z'), commendCount: 142, links: TWITCH },
  { title: 'Terran', name: 'Ironclad', stats: makeStats('t', 31, 29), commendCount: 3 },
  { title: 'Protoss', name: 'Khala', stats: makeStats('p', 120, 80), commendCount: 1 },
  { title: 'Random', name: 'Dice', stats: makeStats('r', 1204, 987), commendCount: 12 },
  { title: 'New player', name: 'Probe2026', stats: undefined, ranksRow: 'none' },
  {
    title: 'Live',
    name: 'Stardust',
    stats: makeStats('z'),
    commendCount: 142,
    links: TWITCH,
    isLive: true,
  },
  { title: 'Own profile', name: 'Stardust', stats: makeStats('z'), commendCount: 142, own: true },
  { title: '16-character name', name: 'NightHawkSong16!', stats: makeStats('t'), commendCount: 7 },
  { title: 'Single ladder', name: 'Stardust', stats: makeStats('z'), ranksRow: 'single' },
]

const DESKTOP_WIDTHS = [1440, 1104, 1024]

const Root = styled.div`
  padding: 16px 0;

  display: flex;
  flex-direction: column;
  gap: 32px;
`

const Heading = styled.h2`
  ${titleMedium};
  margin: 0 16px 8px;
`

const Frame = styled.div<{ $width: number }>`
  width: ${props => props.$width}px;
  outline: 1px dashed var(--theme-outline-variant);
`

const Scroller = styled.div`
  overflow-x: auto;
`

const MobileRow = styled.div`
  padding: 0 16px;

  display: flex;
  flex-wrap: wrap;
  gap: 24px;
`

function FakeActions({ own, mobile }: { own?: boolean; mobile: boolean }) {
  return (
    <>
      {own || mobile ? null : (
        <FilledButton label='Add friend' iconStart='person_add' styledAs='div' />
      )}
      <div style={{ display: 'flex', marginLeft: own || mobile ? 0 : 8 }}>
        <IconButton icon='link' ariaLabel='Copy link' />
        {mobile ? null : <IconButton icon='more_vert' ariaLabel='More actions' />}
      </div>
    </>
  )
}

function HeroCaseView({ c, mobile }: { c: HeroCase; mobile: boolean }) {
  return (
    <ProfileHero
      user={makeUser(c.name)}
      stats={c.stats}
      commendCount={c.commendCount}
      links={c.links ?? []}
      isLive={c.isLive ?? false}
      ranksRow={c.ranksRow ?? 'multiple'}
      actions={<FakeActions own={c.own} mobile={mobile} />}
      mobile={mobile}
    />
  )
}

interface SubHeaderCase {
  title: string
  name: string
  race: RaceChar | undefined
  subPage: UserProfileDetailPage
  showAdmin?: boolean
}

const SUB_HEADER_CASES: SubHeaderCase[] = [
  { title: 'Zerg', name: 'Stardust', race: 'z', subPage: UserProfileSubPage.MatchHistory },
  { title: 'Terran', name: 'Ironclad', race: 't', subPage: UserProfileSubPage.Stats },
  { title: 'Protoss', name: 'Khala', race: 'p', subPage: UserProfileSubPage.Seasons },
  {
    title: 'Random, admin viewer',
    name: 'Dice',
    race: 'r',
    subPage: UserProfileSubPage.Admin,
    showAdmin: true,
  },
  { title: 'New player', name: 'Probe2026', race: undefined, subPage: UserProfileSubPage.Stats },
  {
    title: '16-character name, admin viewer',
    name: 'WWWWWWWWWWWWWWWW',
    race: 'z',
    subPage: UserProfileSubPage.MatchHistory,
    showAdmin: true,
  },
]

const SUB_HEADER_WIDTHS = [1440, 1024, 704]

function SubHeaderCaseView({ c, mobile }: { c: SubHeaderCase; mobile: boolean }) {
  return (
    <UserProfileSubPageHeader
      user={makeUser(c.name)}
      race={c.race}
      subPage={c.subPage}
      showAdmin={c.showAdmin ?? false}
      mobile={mobile}
    />
  )
}

export function ProfileHeroTest() {
  return (
    <Root>
      {SUB_HEADER_CASES.map(c => (
        <section key={`sub-${c.title}`}>
          <Heading>Sub-page header: {c.title}</Heading>
          {SUB_HEADER_WIDTHS.map(width => (
            <Scroller key={width}>
              <Frame $width={width}>
                <SubHeaderCaseView c={c} mobile={false} />
              </Frame>
            </Scroller>
          ))}
        </section>
      ))}

      <section>
        <Heading>Sub-page header: mobile (390px)</Heading>
        <MobileRow>
          {SUB_HEADER_CASES.map(c => (
            <Frame key={c.title} $width={390}>
              <SubHeaderCaseView c={c} mobile={true} />
            </Frame>
          ))}
        </MobileRow>
      </section>

      {CASES.map(c => (
        <section key={c.title}>
          <Heading>{c.title}</Heading>
          {DESKTOP_WIDTHS.map(width => (
            <Scroller key={width}>
              <Frame $width={width}>
                <HeroCaseView c={c} mobile={false} />
              </Frame>
            </Scroller>
          ))}
        </section>
      ))}

      <section>
        <Heading>Mobile (390px)</Heading>
        <MobileRow>
          {CASES.map(c => (
            <Frame key={c.title} $width={390}>
              <HeroCaseView c={c} mobile={true} />
            </Frame>
          ))}
        </MobileRow>
      </section>
    </Root>
  )
}
