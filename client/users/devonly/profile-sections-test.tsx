import * as React from 'react'
import styled from 'styled-components'
import { makeSbChannelId } from '../../../common/chat'
import { LadderPlayer } from '../../../common/ladder/ladder'
import { makeSeasonId, MatchmakingSeasonJson, MatchmakingType } from '../../../common/matchmaking'
import { RaceStats } from '../../../common/races'
import { SbUser } from '../../../common/users/sb-user'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { GetUserRankingHistoryResponse, ProfileChannel } from '../../../common/users/user-network'
import { titleMedium } from '../../styles/typography'
import { ProfileChannelsView } from '../profile-channels'
import { getProfileInset } from '../profile-layout'
import { ProfileLiveSection, ProfileLiveStream } from '../profile-live-section'
import { ProfileMatchup, ProfileMoreStatsView } from '../profile-more-stats'
import { ProfileMostPlayedMap, ProfileMostPlayedMapsView } from '../profile-most-played-maps'
import { ProfilePastSeasonsView } from '../profile-past-seasons'

const USER: SbUser = {
  id: makeSbUserId(1_000_000),
  name: 'Stardust',
  created: Date.UTC(2023, 2, 14),
}

function thumbnail(from: string, to: string) {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='320' height='180'>` +
    `<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'>` +
    `<stop offset='0' stop-color='${from}'/><stop offset='1' stop-color='${to}'/>` +
    `</linearGradient></defs><rect width='320' height='180' fill='url(#g)'/></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

const LONG_STREAM: ProfileLiveStream = {
  twitchLogin: 'stardust_sc',
  title:
    'ASL practice into ladder grind until A rank, then viewer games on the new map pool — ' +
    'come say hi, bring your best builds and I will try them all out live on stream',
  viewerCount: 1240,
  startedAt: new Date(Date.now() - 94 * 60_000).toISOString(),
  thumbnailUrl: thumbnail('#3a1a6b', '#0f2033'),
}

const SHORT_STREAM: ProfileLiveStream = {
  ...LONG_STREAM,
  title: 'Ladder grind',
  viewerCount: 1,
  startedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
  thumbnailUrl: thumbnail('#123a86', '#0f2033'),
}

function makeSeason(id: number): MatchmakingSeasonJson {
  return {
    id: makeSeasonId(id),
    startDate: Date.UTC(2024, id * 3, 1),
    endDate: Date.UTC(2024, id * 3 + 3, 1),
    name: `${2024 + Math.floor((id * 3) / 12)} Season ${((id * 3) % 12) / 3 + 1}`,
    resetMmr: false,
    divisionTableVersion: 2,
  }
}

function makeEntry(
  matchmakingType: MatchmakingType,
  seasonId: number,
  points: number,
): LadderPlayer {
  return {
    rank: 50,
    userId: USER.id,
    matchmakingType,
    seasonId: makeSeasonId(seasonId),
    rating: 1800,
    points,
    bonusUsed: 0,
    lifetimeGames: 100,
    wins: 30,
    losses: 20,
    lastPlayedDate: 0,
    pWins: 0,
    pLosses: 0,
    tWins: 0,
    tLosses: 0,
    zWins: 30,
    zLosses: 20,
    rWins: 0,
    rLosses: 0,
    rPWins: 0,
    rPLosses: 0,
    rTWins: 0,
    rTLosses: 0,
    rZWins: 0,
    rZLosses: 0,
  }
}

const SEASONS = [1, 2, 3, 4, 5, 6, 7, 8].map(makeSeason)

const THREE_MODES: GetUserRankingHistoryResponse = {
  history: [
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(id => makeEntry(MatchmakingType.Match1v1, id, 800 + id * 300)),
    ...[5, 7, 8].map(id => makeEntry(MatchmakingType.Match2v2, id, 1500 + id * 100)),
    makeEntry(MatchmakingType.Match3v3Bgh, 8, 4200),
  ],
  seasons: SEASONS,
}

const ONE_MODE: GetUserRankingHistoryResponse = {
  history: [6, 7, 8].map(id => makeEntry(MatchmakingType.Match2v2Bgh, id, 1000 + id * 400)),
  seasons: SEASONS,
}

function raceStats(counts: Partial<Record<'p' | 't' | 'z' | 'r', number>>): RaceStats {
  const half = (n = 0) => Math.ceil(n / 2)
  const rest = (n = 0) => n - Math.ceil(n / 2)
  return {
    pWins: half(counts.p),
    pLosses: rest(counts.p),
    tWins: half(counts.t),
    tLosses: rest(counts.t),
    zWins: half(counts.z),
    zLosses: rest(counts.z),
    rWins: half(counts.r),
    rLosses: rest(counts.r),
    rPWins: 0,
    rPLosses: 0,
    rTWins: 0,
    rTLosses: 0,
    rZWins: 0,
    rZLosses: 0,
  }
}

const FOUR_RACES = raceStats({ z: 1043, t: 160, p: 80, r: 54 })
const TINY_SHARE = raceStats({ t: 1200, p: 300, r: 3 })
const ONE_RACE = raceStats({ p: 420 })

const WIDTHS: ReadonlyArray<{ width: number; mobile: boolean }> = [
  { width: 1440, mobile: false },
  { width: 1024, mobile: false },
  { width: 390, mobile: true },
]

const Root = styled.div`
  padding: 16px 0;

  display: flex;
  flex-direction: column;
  gap: 40px;
`

const Heading = styled.h2`
  ${titleMedium};
  margin: 0 16px 8px;
`

const Scroller = styled.div`
  overflow-x: auto;
`

const Frame = styled.div<{ $width: number; $mobile: boolean }>`
  width: ${props => props.$width}px;
  padding: 24px ${props => getProfileInset(props.$mobile)};

  display: flex;
  flex-direction: column;
  gap: ${props => (props.$mobile ? 44 : 72)}px;

  outline: 1px dashed var(--theme-outline-variant);
`

function Case({ title, render }: { title: string; render: (mobile: boolean) => React.ReactNode }) {
  return (
    <section>
      <Heading>{title}</Heading>
      {WIDTHS.map(({ width, mobile }) => (
        <Scroller key={width}>
          <Frame $width={width} $mobile={mobile}>
            {render(mobile)}
          </Frame>
        </Scroller>
      ))}
    </section>
  )
}

const THREE_MATCHUPS: ReadonlyArray<ProfileMatchup> = [
  { opponentRace: 't', wins: 24, losses: 19 },
  { opponentRace: 'p', wins: 1204, losses: 1187 },
  { opponentRace: 'z', wins: 3, losses: 7 },
]

const ONE_MATCHUP: ReadonlyArray<ProfileMatchup> = [{ opponentRace: 'z', wins: 1, losses: 0 }]

function mostPlayed(
  id: string,
  name: string,
  wins: number,
  losses: number,
  image?: [from: string, to: string],
): ProfileMostPlayedMap {
  const url = image ? thumbnail(...image) : ''
  return {
    id,
    games: wins + losses,
    wins,
    losses,
    map: {
      name,
      mapFile: {
        image256Url: url,
        image512Url: url,
        image1024Url: url,
        image2048Url: url,
        width: 128,
        height: 128,
      },
    },
  }
}

const MOST_PLAYED: ReadonlyArray<ProfileMostPlayedMap> = [
  mostPlayed('a', 'Fighting Spirit', 1204, 1187, ['#3b5b2a', '#a38b4f']),
  mostPlayed('b', 'Polypoid', 12, 4, ['#29435e', '#8fb2c9']),
  mostPlayed('c', 'Circuit Breakers', 1, 0, ['#5e2f29', '#c9988f']),
]

const LONG_MOST_PLAYED: ReadonlyArray<ProfileMostPlayedMap> = [
  mostPlayed('d', 'The Lost Temple of the Ancient Xel’Naga, Remastered Edition', 99, 1),
  mostPlayed('e', 'Abcdefghijklmnopqrstuvwxyzabcdefghij', 10, 10, ['#29435e', '#8fb2c9']),
]

const THREE_CHANNELS: ReadonlyArray<ProfileChannel> = [
  {
    id: makeSbChannelId(1),
    name: 'Zerg Academy',
    description:
      'Coaching, replay reviews and weekly practice games for Zerg players of every level. ' +
      'Post your replays, ask about builds and find a practice partner for the new map pool.',
    bannerPath: thumbnail('#3a1a6b', '#8f5fd1'),
    badgePath: thumbnail('#8f5fd1', '#3a1a6b'),
    userCount: 1234,
  },
  {
    id: makeSbChannelId(2),
    name: 'The Very Long Channel Name Of Players Who Like Long Names',
    description: 'Short and sweet.',
    userCount: 2,
  },
  {
    id: makeSbChannelId(3),
    name: 'quiet',
    userCount: 1,
  },
]

export function ProfileSectionsTest() {
  return (
    <Root>
      <Case
        title='Live (long title, then short title)'
        render={mobile => (
          <>
            <ProfileLiveSection stream={LONG_STREAM} mobile={mobile} />
            <ProfileLiveSection stream={SHORT_STREAM} mobile={mobile} />
          </>
        )}
      />
      <Case
        title='Past seasons (three modes, then one mode, then a failed load)'
        render={mobile => (
          <>
            <ProfilePastSeasonsView
              user={USER}
              history={THREE_MODES}
              error={undefined}
              onRetry={() => {}}
              mobile={mobile}
            />
            <ProfilePastSeasonsView
              user={USER}
              history={ONE_MODE}
              error={undefined}
              onRetry={() => {}}
              mobile={mobile}
            />
            <ProfilePastSeasonsView
              user={USER}
              history={undefined}
              error={new Error('Failed to fetch')}
              onRetry={() => {}}
              mobile={mobile}
            />
          </>
        )}
      />
      <Case
        title={
          'Channels (three: banner + badge with 1,234 members, a long name, no description; ' +
          'then two, then one)'
        }
        render={mobile => (
          <>
            <ProfileChannelsView channels={THREE_CHANNELS} mobile={mobile} />
            <ProfileChannelsView channels={THREE_CHANNELS.slice(0, 2)} mobile={mobile} />
            <ProfileChannelsView channels={THREE_CHANNELS.slice(2)} mobile={mobile} />
          </>
        )}
      />
      <Case
        title='Most played maps (three maps, then two with long names and a missing image)'
        render={mobile => (
          <>
            <ProfileMostPlayedMapsView maps={MOST_PLAYED} mobile={mobile} />
            <ProfileMostPlayedMapsView maps={LONG_MOST_PLAYED} mobile={mobile} />
          </>
        )}
      />
      <Case
        title={
          'More stats (four races with three matchups, a race under 1% with one matchup, ' +
          'one race with matchups, one race without)'
        }
        render={mobile => (
          <>
            <ProfileMoreStatsView
              user={USER}
              stats={FOUR_RACES}
              matchups={THREE_MATCHUPS}
              mobile={mobile}
            />
            <ProfileMoreStatsView
              user={USER}
              stats={TINY_SHARE}
              matchups={ONE_MATCHUP}
              mobile={mobile}
            />
            <ProfileMoreStatsView
              user={USER}
              stats={ONE_RACE}
              matchups={THREE_MATCHUPS}
              mobile={mobile}
            />
            <ProfileMoreStatsView user={USER} stats={ONE_RACE} matchups={[]} mobile={mobile} />
          </>
        )}
      />
    </Root>
  )
}
