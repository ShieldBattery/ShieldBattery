import { describe, expect, test } from 'vitest'
import { makeSbMapId } from '../../common/maps'
import { MatchmakingType } from '../../common/matchmaking'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import { deriveActivityEntries, getUnsettledPlayerIds } from './channel-activity'

const [flash, bisu, jaedong, stork, outsider, self, snow] = [1, 2, 3, 4, 5, 6, 7].map(makeSbUserId)

const members = {
  active: new Set([flash, self, snow]),
  offline: new Set([bisu, jaedong, stork]),
}

function stream(userId: number, viewerCount: number) {
  return {
    id: `stream:${userId}`,
    twitchLogin: `login${userId}`,
    twitchDisplayName: `user${userId}`,
    title: `title${userId}`,
    viewerCount,
    startedAt: new Date().toISOString(),
    thumbnailUrl: '',
    user: { id: makeSbUserId(userId), name: `user${userId}` },
  }
}

function mapFile(id: string) {
  return {
    id,
    image256Url: '',
    image512Url: '',
    image1024Url: '',
    image2048Url: '',
    width: 256,
    height: 256,
  }
}

function game(id: string, minutesAgo: number, teams: number[][], type = MatchmakingType.Match1v1) {
  return {
    id,
    currentRanks: [] as Array<{
      id: string
      userId: SbUserId
      matchmakingType: MatchmakingType
      seasonId: number
      points: number
      lifetimeGames: number
    }>,
    startTime: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    map: { id: makeSbMapId(`map-${id}`), name: `map${id}`, mapFile: mapFile(`file-${id}`) },
    config: {
      __typename: 'GameConfigDataMatchmaking' as const,
      gameSourceExtra: { matchmakingType: type },
      teams: teams.map(team =>
        team.map(userId => ({
          race: 'p' as const,
          user: { id: makeSbUserId(userId), name: `user${userId}` },
        })),
      ),
    },
  }
}

describe('client/chat/channel-activity', () => {
  test('keeps only online members streams, most watched first, and never the viewer own', () => {
    const { streams, games } = deriveActivityEntries(
      {
        liveStreams: [
          stream(snow, 200),
          stream(outsider, 9000),
          stream(flash, 1200),
          stream(self, 5000),
          { ...stream(jaedong, 300), user: null },
        ],
        liveGames: [],
      },
      members,
      self,
    )

    expect(streams.map(s => s.user?.id)).toEqual([flash, snow])
    expect(games).toEqual([])
  })

  test('leaves out streams whose linked account is offline', () => {
    const { streams } = deriveActivityEntries(
      {
        liveStreams: [stream(bisu, 9000), stream(stork, 500), stream(flash, 10)],
        liveGames: [],
      },
      members,
      self,
    )

    expect(streams.map(s => s.user?.id)).toEqual([flash])
  })

  test('keeps games with at least one member, newest first, listing the members and every player', () => {
    const { streams, games } = deriveActivityEntries(
      {
        liveStreams: [],
        liveGames: [
          game('old', 40, [[stork], [outsider]]),
          game('nobody', 5, [[outsider], [outsider]]),
          game('mine', 3, [[self], [flash]]),
          game(
            'team',
            10,
            [
              [outsider, bisu],
              [jaedong, outsider],
            ],
            MatchmakingType.Match2v2,
          ),
          {
            ...game('lobby', 1, [[flash]]),
            config: { __typename: 'GameConfigDataLobby' as const },
          },
        ],
      },
      members,
      self,
    )

    expect(streams).toEqual([])
    expect(games.map(g => g.gameId)).toEqual(['team', 'old'])
    expect(games[0]).toMatchObject({
      members: [bisu, jaedong],
      matchmakingType: MatchmakingType.Match2v2,
      map: { name: 'mapteam' },
    })
    expect(games[0].teams.map(team => team.map(p => p.userId))).toEqual([
      [outsider, bisu],
      [jaedong, outsider],
    ])
  })

  test('carries the live ranks of a listed game', () => {
    const rank = {
      id: 'rank-1',
      userId: flash,
      matchmakingType: MatchmakingType.Match1v1,
      seasonId: 4,
      points: 1200,
      lifetimeGames: 30,
    }
    const { games } = deriveActivityEntries(
      {
        liveStreams: [],
        liveGames: [{ ...game('g', 5, [[flash], [outsider]]), currentRanks: [rank] }],
      },
      members,
      undefined,
    )

    expect(games[0].ranks).toEqual([rank])
  })

  test('lists streams and games as separate groups', () => {
    const { streams, games } = deriveActivityEntries(
      {
        liveStreams: [stream(snow, 1)],
        liveGames: [game('g', 5, [[flash], [outsider]])],
      },
      members,
      undefined,
    )

    expect(streams).toHaveLength(1)
    expect(games).toHaveLength(1)
  })

  test('counts players the server confirmed as members alongside the ones held', () => {
    const onlineOnly = { active: new Set([flash, self]), offline: new Set<never>() }
    const { games } = deriveActivityEntries(
      {
        liveStreams: [stream(bisu, 9000)],
        liveGames: [
          game('confirmed', 5, [[bisu], [outsider]]),
          game('none', 3, [[jaedong], [stork]]),
        ],
      },
      onlineOnly,
      self,
      new Set([bisu]),
    )

    expect(games.map(g => g.gameId)).toEqual(['confirmed'])
    expect(games[0].members).toEqual([bisu])
  })

  test('confirmed members still need to be online for their stream to count', () => {
    const { streams } = deriveActivityEntries(
      { liveStreams: [stream(bisu, 9000)], liveGames: [] },
      { active: new Set([self]), offline: new Set<never>() },
      self,
      new Set([bisu]),
    )

    expect(streams).toEqual([])
  })

  test('asks about the players no active member or earlier answer accounts for', () => {
    const ids = getUnsettledPlayerIds(
      {
        liveStreams: [],
        liveGames: [
          game('a', 5, [[flash], [stork]]),
          game('b', 4, [[jaedong], [outsider]]),
          game('mine', 3, [[self], [snow]]),
          {
            ...game('lobby', 1, [[bisu]]),
            config: { __typename: 'GameConfigDataLobby' as const },
          },
        ],
      },
      { active: new Set([flash, self]), offline: new Set<never>() },
      new Map([[jaedong, false]]),
      self,
    )

    expect(ids).toEqual([stork, outsider])
  })

  test('treats a feed that failed to load as empty and keeps the other', () => {
    const streamsFailed = deriveActivityEntries(
      { liveStreams: null, liveGames: [game('g', 5, [[flash], [outsider]])] },
      members,
      self,
    )
    expect(streamsFailed.streams).toEqual([])
    expect(streamsFailed.games.map(g => g.gameId)).toEqual(['g'])

    const gamesFailed = deriveActivityEntries(
      { liveStreams: [stream(snow, 1)], liveGames: null },
      members,
      self,
    )
    expect(gamesFailed.streams.map(s => s.user?.id)).toEqual([snow])
    expect(gamesFailed.games).toEqual([])
  })
})
