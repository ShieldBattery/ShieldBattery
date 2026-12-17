import styled from 'styled-components'
import { LadderPlayer } from '../../../common/ladder/ladder'
import { makeSeasonId, MatchmakingType } from '../../../common/matchmaking'
import { SbUser } from '../../../common/users/sb-user'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { titleMedium } from '../../styles/typography'
import { ProfileHero, ProfileHeroRanksRow } from '../profile-hero'
import { ProfileHeroStats } from '../profile-hero-stats'
import { getProfileLadders } from '../profile-ranks'
import { ProfileNoRanks, ProfileRanksRow } from '../profile-ranks-row'

const USER: SbUser = {
  id: makeSbUserId(1_000_000),
  name: 'Stardust',
  created: Date.UTC(2023, 2, 14),
}
const STATS: ProfileHeroStats = {
  mainRace: 'z',
  wins: 742,
  losses: 595,
  games: 1337,
  winRate: 742 / 1337,
}
const DIVISION_CONTEXT = { bonusPool: 0 }

function makePlayer(
  matchmakingType: MatchmakingType,
  points: number,
  wins: number,
  losses: number,
  props: Partial<LadderPlayer> = {},
): LadderPlayer {
  return {
    rank: 212,
    userId: USER.id,
    matchmakingType,
    seasonId: makeSeasonId(1),
    rating: 2184,
    points,
    bonusUsed: 0,
    lifetimeGames: wins + losses,
    wins,
    losses,
    lastPlayedDate: 0,
    pWins: 0,
    pLosses: 0,
    tWins: 0,
    tLosses: 0,
    zWins: wins,
    zLosses: losses,
    rWins: 0,
    rLosses: 0,
    rPWins: 0,
    rPLosses: 0,
    rTWins: 0,
    rTLosses: 0,
    rZWins: 0,
    rZLosses: 0,
    ...props,
  }
}

const ALL_PLAYERS: LadderPlayer[] = [
  makePlayer(MatchmakingType.Match1v1, 5420, 58, 41),
  makePlayer(MatchmakingType.Match2v2, 3610, 1204, 987, { rank: 4182 }),
  makePlayer(MatchmakingType.Match3v3Bgh, 2350, 25, 21, { rank: -1 }),
  makePlayer(MatchmakingType.Match2v2Bgh, 1490, 14, 11),
  makePlayer(MatchmakingType.Match1v1Fastest, 640, 3, 1, { lifetimeGames: 4 }),
  makePlayer(MatchmakingType.Match3v3Hunters, 980, 2, 1),
  makePlayer(MatchmakingType.Match2v2Hunters, 300, 1, 0),
]

function toLadderRecord(players: ReadonlyArray<LadderPlayer>) {
  return Object.fromEntries(players.map(p => [p.matchmakingType, p]))
}

interface RanksCase {
  title: string
  players: ReadonlyArray<LadderPlayer>
}

const CASES: RanksCase[] = [
  { title: 'One ladder', players: ALL_PLAYERS.slice(0, 1) },
  {
    title: 'Three ladders (wide record, four-digit rank, no rank)',
    players: ALL_PLAYERS.slice(0, 3),
  },
  { title: 'Five ladders (placements)', players: ALL_PLAYERS.slice(0, 5) },
  { title: 'Seven ladders', players: ALL_PLAYERS },
  { title: 'No ranked games this season', players: [] },
]

const DESKTOP_WIDTHS = [1440, 1024]
/** A narrow phone, and the widest window that still gets the narrow layout's grid. */
const EXTRA_MOBILE_WIDTHS = [360, 700]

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
  padding-bottom: 24px;
  outline: 1px dashed var(--theme-outline-variant);
`

const Scroller = styled.div`
  overflow-x: auto;
`

const MobileRow = styled.div`
  padding: 0 16px;

  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 24px;
`

function getRanksRow(count: number): ProfileHeroRanksRow {
  if (count === 0) {
    return 'none'
  } else if (count === 1) {
    return 'single'
  } else {
    return 'multiple'
  }
}

function RanksCaseView({ c, mobile }: { c: RanksCase; mobile: boolean }) {
  const ladders = getProfileLadders(toLadderRecord(c.players), DIVISION_CONTEXT)
  return (
    <>
      <ProfileHero
        user={USER}
        stats={STATS}
        commendCount={142}
        links={[]}
        isLive={false}
        ranksRow={getRanksRow(ladders.length)}
        actions={null}
        mobile={mobile}
      />
      {ladders.length ? (
        <ProfileRanksRow
          user={USER}
          ladders={ladders}
          race={STATS.mainRace}
          divisionContext={DIVISION_CONTEXT}
          mobile={mobile}
        />
      ) : (
        <ProfileNoRanks user={USER} seasonName='2026 Season 3' mobile={mobile} />
      )}
    </>
  )
}

export function ProfileRanksTest() {
  return (
    <Root>
      {CASES.map(c => (
        <section key={c.title}>
          <Heading>{c.title}</Heading>
          {DESKTOP_WIDTHS.map(width => (
            <Scroller key={width}>
              <Frame $width={width}>
                <RanksCaseView c={c} mobile={false} />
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
              <RanksCaseView c={c} mobile={true} />
            </Frame>
          ))}
        </MobileRow>
      </section>

      <section>
        <Heading>Mobile, seven ladders ({EXTRA_MOBILE_WIDTHS.join('px, ')}px)</Heading>
        <MobileRow>
          {EXTRA_MOBILE_WIDTHS.map(width => (
            <Frame key={width} $width={width}>
              <RanksCaseView c={{ title: 'Seven ladders', players: ALL_PLAYERS }} mobile={true} />
            </Frame>
          ))}
        </MobileRow>
      </section>
    </Root>
  )
}
