import styled from 'styled-components'
import { Avatar } from '../../avatars/avatar'
import { LiveStreamsFeed } from '../../home/home'
import { titleLarge, titleSmall } from '../../styles/typography'
import { ProfileLiveSection } from '../../users/profile-live-section'
import {
  LiveDot,
  LiveLabel,
  LivePill,
  LiveWatchRow,
  TwitchMark,
  UptimePill,
  ViewerCountPill,
} from '../live-indicators'
import { FeaturedLiveStreamEntry } from '../live-stream-entry'
import { LiveStreamsGrid } from '../live-streams-page'

/** Builds a gradient placeholder thumbnail as a data URI (no remote images in dev). */
function thumb(from: string, to: string) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/>` +
    `</linearGradient></defs><rect width="320" height="180" fill="url(#g)"/></svg>`
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
}

const now = Date.now()
const mockStreams = [
  {
    id: 'stream:1',
    twitchLogin: 'flash',
    twitchDisplayName: 'Flash',
    title: 'ASL practice, ladder grind to A rank',
    viewerCount: 1240,
    startedAt: new Date(now - 94 * 60_000).toISOString(),
    thumbnailUrl: thumb('#123a86', '#0f2033'),
    user: { id: 1, name: 'Flash' },
  },
  {
    id: 'stream:2',
    twitchLogin: 'bisu_official',
    twitchDisplayName: 'Bisu',
    title: 'fastest money games with viewers',
    viewerCount: 870,
    startedAt: new Date(now - 47 * 60_000).toISOString(),
    thumbnailUrl: thumb('#5b3aa8', '#14202e'),
    user: { id: 2, name: 'Bisu' },
  },
  {
    id: 'stream:3',
    twitchLogin: 'jaedong',
    twitchDisplayName: 'Jaedong',
    title: 'ZvT lessons — reviewing your replays',
    viewerCount: 512,
    startedAt: new Date(now - 130 * 60_000).toISOString(),
    thumbnailUrl: thumb('#2a4a2f', '#14202e'),
    user: { id: 3, name: 'Jaedong' },
  },
  {
    id: 'stream:4',
    // Twitch handle differs from the SB name, to exercise the "@handle" subtitle.
    twitchLogin: 'bw_soulkey',
    twitchDisplayName: 'BW_SoulKey',
    title: 'chill BGH into ladder later',
    viewerCount: 205,
    startedAt: new Date(now - 18 * 60_000).toISOString(),
    thumbnailUrl: thumb('#7a5a1e', '#14202e'),
    user: { id: 4, name: 'SoulKey' },
  },
]

// The entry/feed components read masked fragment types; at runtime `useFragment` is the identity
// function, so a flat mock carrying every selected field renders correctly through both levels.
const mockFeed = { liveStreams: mockStreams } as unknown as Parameters<
  typeof LiveStreamsFeed
>[0]['query']

const mockEntries = mockStreams.map(
  s => s as unknown as Parameters<typeof FeaturedLiveStreamEntry>[0]['query'],
)

const Root = styled.div`
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
`

const SectionTitle = styled.div`
  ${titleLarge};
  margin-top: 16px;
`

const PrimitiveRow = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 20px;
  padding: 16px;

  background-color: var(--theme-container-lowest);
  border-radius: 8px;
`

// Mimics the width of the home page's right-hand sidebar, where the feed actually lives.
const Sidebar = styled.div`
  width: 360px;
  max-width: 100%;
`

// Mimics the width of the user profile hover card (Popover), where the watch row appears.
const WatchRowArea = styled.div`
  width: 288px;
  max-width: 100%;
  padding: 16px;

  background-color: var(--theme-container-low);
  border-radius: 8px;
`

export function LiveStreamsTest() {
  return (
    <Root>
      <SectionTitle>Live primitives</SectionTitle>
      <PrimitiveRow>
        <LiveDot />
        <LivePill />
        <LiveLabel />
        <ViewerCountPill count={1240} />
        <UptimePill startedAt={mockStreams[0].startedAt} />
        <TwitchMark />
      </PrimitiveRow>

      <SectionTitle>Home feed (featured hero + compact rows)</SectionTitle>
      <Sidebar>
        <LiveStreamsFeed query={mockFeed} />
      </Sidebar>

      <SectionTitle>Profile live section</SectionTitle>
      <ProfileLiveSection
        stream={{
          twitchLogin: 'flash',
          title: 'ASL practice, ladder grind to A rank — come say hi and rank with me',
          viewerCount: 1240,
          thumbnailUrl: thumb('#123a86', '#0f2033'),
          startedAt: mockStreams[0].startedAt,
        }}
        mobile={false}
      />

      <SectionTitle>Profile hover-card watch row</SectionTitle>
      <WatchRowArea>
        <LiveWatchRow
          twitchLogin='flash'
          title='ASL practice, ladder grind to A rank'
          viewerCount={1240}
        />
      </WatchRowArea>

      <SectionTitle>Friends list (live treatment)</SectionTitle>
      <FriendsArea>
        <FriendRow user='Bisu' isLive={true} />
        <FriendRow user='SnOw' isLive={false} />
      </FriendsArea>

      <SectionTitle>Small avatar (live) — ring + tag at lobby-slot size</SectionTitle>
      <LobbySlotRow>
        <LobbySlotAvatar user='Bisu' live={true} liveTitle='Live on Twitch' />
        <span>Bisu</span>
      </LobbySlotRow>

      <SectionTitle>Live page grid</SectionTitle>
      <LiveStreamsGrid>
        {mockEntries.map((query, i) => (
          <FeaturedLiveStreamEntry key={i} query={query} />
        ))}
      </LiveStreamsGrid>
    </Root>
  )
}

const LobbySlotRow = styled.div`
  ${titleSmall};
  display: flex;
  align-items: center;
  gap: 16px;
  height: 48px;
`

const LobbySlotAvatar = styled(Avatar)`
  width: 24px;
  height: 24px;
`

const FriendsArea = styled.div`
  width: 288px;
  max-width: 100%;
  padding: 8px;

  background-color: var(--theme-container-lowest);
  border-radius: 8px;
`

const FriendRowRoot = styled.div`
  ${titleSmall};
  height: 44px;
  padding: 4px 8px;

  display: flex;
  align-items: center;
`

const FriendAvatar = styled(Avatar)`
  width: 32px;
  height: 32px;
  margin: 2px 16px 2px 0;
`

const FriendRowName = styled.div`
  flex-grow: 1;
`

// Standalone reproduction of a friends-list row (the real FriendEntry is Redux + overlay wired).
function FriendRow({ user, isLive }: { user: string; isLive: boolean }) {
  return (
    <FriendRowRoot>
      <FriendAvatar user={user} live={isLive} liveTitle='Live on Twitch' />
      <FriendRowName>{user}</FriendRowName>
      {isLive ? <LiveLabel /> : null}
    </FriendRowRoot>
  )
}
