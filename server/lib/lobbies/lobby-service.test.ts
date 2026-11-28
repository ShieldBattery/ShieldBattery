import { NydusServer } from 'nydus'
import { Result } from 'typescript-result'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import {
  GameServerRegion,
  GameServerRegionId,
  makeGameServerRegionId,
} from '../../../common/game-server-regions'
import { GameType } from '../../../common/games/game-type'
import { GameRecord } from '../../../common/games/games'
import { ReconciledPlayerResult, ReconciledResult } from '../../../common/games/results'
import {
  findSlotByUserId,
  getHumanSlots,
  getObserverTeam,
  hasOpposingSides,
  LobbyVisibility,
  MAX_BENCH,
  MAX_MAP_QUEUE,
  openSlotCount,
} from '../../../common/lobbies'
import { isValidJoinCode } from '../../../common/lobbies/join-code'
import { BEST_OF_MAX_LENGTH, BestOfHostResult } from '../../../common/lobbies/lobby-best-of'
import { LobbyMapStatus, LobbyServiceErrorCode } from '../../../common/lobbies/lobby-network'
import { findSeriesGameWinner } from '../../../common/lobbies/lobby-series'
import { makeSbLobbyId, SbLobbyId } from '../../../common/lobbies/sb-lobby-id'
import { makeSbMapId, MapInfo, MapVisibility, Tileset } from '../../../common/maps'
import { NotificationType } from '../../../common/notifications'
import { RaceChar } from '../../../common/races'
import { RolledOutcome } from '../../../common/rolled-outcomes'
import { asMockedFunction } from '../../../common/testing/mocks'
import { FriendActivityStatus } from '../../../common/users/relationships'
import { SbUser } from '../../../common/users/sb-user'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { findChannelsByName } from '../chat/chat-models'
import { GameServerRegionsService } from '../game-server-regions/game-server-regions-service'
import { GameLifecycleEvents } from '../games/game-lifecycle-events'
import { GameLoader, GameLoadRequest } from '../games/game-loader'
import { getGameRecord } from '../games/game-models'
import { GameplayActivityRegistry } from '../games/gameplay-activity-registry'
import { getMapInfos } from '../maps/map-models'
import { reparseMapsAsNeeded } from '../maps/map-operations'
import { rollOutcome } from '../messaging/roll-outcome'
import { NetcodeV2Service } from '../netcode-v2/netcode-v2-service'
import { createFakeNotificationService } from '../notifications/testing/notification-service'
import { FakeClock, StopCriteria } from '../time/testing/fake-clock'
import {
  ActivityStatusService,
  getFriendActivityStatusPath,
  IN_GAME_DISCONNECT_GRACE_MS,
} from '../users/activity-status-service'
import { RestrictionService } from '../users/restriction-service'
import { findUsersById } from '../users/user-model'
import { RequestSessionLookup } from '../websockets/session-lookup'
import {
  ClientSocketsGroup,
  ClientSocketsManager,
  UserSocketsGroup,
  UserSocketsManager,
} from '../websockets/socket-groups'
import {
  clearTestLogs,
  createFakeNydusServer,
  FakeNydusServer,
  InspectableNydusClient,
  NydusConnector,
} from '../websockets/testing/websockets'
import { TypedPublisher } from '../websockets/typed-publisher'
import { getPlayerSlotPositions, openSlot, removePlayer, SlotPosition } from './lobby'
import { knownRegionOrUndefined, LobbyService } from './lobby-service'
import { getLobbyIdByJoinCode, getLobbyJoinCode, getLobbySummary } from './lobby-summaries'

function region(id: string): GameServerRegion {
  return {
    id: makeGameServerRegionId(id),
    displayName: id,
    beacon: 'beacon:1',
    fallback: 'fallback:1',
  }
}

describe('lobbies/lobby-service/knownRegionOrUndefined', () => {
  const regions = [region('us-east'), region('eu-west')]

  test('keeps a region that is still in the live list', () => {
    expect(knownRegionOrUndefined(makeGameServerRegionId('us-east'), regions)).toBe(
      makeGameServerRegionId('us-east'),
    )
  })

  test('drops a region the server no longer knows', () => {
    // The region list can change between the client fetching it and joining, so an unknown region
    // must degrade to region-less rather than being trusted.
    expect(knownRegionOrUndefined(makeGameServerRegionId('atlantis'), regions)).toBeUndefined()
  })

  test('resolves to undefined when the client reported no region', () => {
    expect(knownRegionOrUndefined(undefined, regions)).toBeUndefined()
  })

  test('drops any region when the live list is empty', () => {
    expect(knownRegionOrUndefined(makeGameServerRegionId('us-east'), [])).toBeUndefined()
  })
})

const BIG_GAME_HUNTERS: MapInfo = {
  id: makeSbMapId('big-game-hunters'),
  hash: 'deadbeef',
  name: 'Big Game Hunters',
  description: '',
  uploadedBy: makeSbUserId(1),
  uploadDate: new Date(0),
  visibility: MapVisibility.Official,
  mapData: {
    format: 'scm',
    tileset: Tileset.Jungle,
    originalName: 'Big Game Hunters',
    originalDescription: '',
    slots: 8,
    umsSlots: 8,
    umsForces: [{ name: 'team', teamId: 0, players: [] }],
    width: 256,
    height: 256,
    isEud: false,
    parserVersion: 1,
  },
  imageVersion: 1,
}

/** A map small enough that changing to it leaves an 8-slot lobby with players to reconcile. */
const TWO_SLOT_MAP: MapInfo = {
  ...BIG_GAME_HUNTERS,
  id: makeSbMapId('heartbreak-ridge'),
  hash: '43ab7',
  name: 'Heartbreak Ridge',
  mapData: { ...BIG_GAME_HUNTERS.mapData, originalName: 'Heartbreak Ridge', slots: 2, umsSlots: 2 },
}

/** A UMS map with two forces people can play from, plus a computer the map places itself. */
const UMS_MAP: MapInfo = {
  ...BIG_GAME_HUNTERS,
  id: makeSbMapId('team-micro'),
  hash: '13579',
  name: 'Team Micro',
  mapData: {
    ...BIG_GAME_HUNTERS.mapData,
    originalName: 'Team Micro',
    slots: 5,
    umsSlots: 5,
    umsForces: [
      {
        name: 'Team I',
        teamId: 1,
        players: [
          { id: 0, race: 't', typeId: 6, computer: false },
          { id: 1, race: 't', typeId: 6, computer: false },
        ],
      },
      {
        name: 'Team II',
        teamId: 2,
        players: [
          { id: 2, race: 'z', typeId: 6, computer: false },
          { id: 3, race: 'z', typeId: 6, computer: false },
        ],
      },
      {
        name: 'Map by Cygnus',
        teamId: 3,
        players: [{ id: 4, race: 't', typeId: 5, computer: true }],
      },
    ],
  },
}

vi.mock('../messaging/roll-outcome', () => ({ rollOutcome: vi.fn() }))

vi.mock('../maps/map-models', async () => {
  const actual = await vi.importActual<typeof import('../maps/map-models')>('../maps/map-models')
  return { ...actual, getMapInfos: vi.fn() }
})
vi.mock('../maps/map-operations', async () => {
  const actual =
    await vi.importActual<typeof import('../maps/map-operations')>('../maps/map-operations')
  return { ...actual, reparseMapsAsNeeded: vi.fn() }
})
vi.mock('../users/user-model', async () => {
  const actual = await vi.importActual<typeof import('../users/user-model')>('../users/user-model')
  return { ...actual, findUsersById: vi.fn() }
})
// Chat messages resolve their channel mentions through this, which would otherwise reach the DB.
vi.mock('../chat/chat-models', async () => {
  const actual = await vi.importActual<typeof import('../chat/chat-models')>('../chat/chat-models')
  return { ...actual, findChannelsByName: vi.fn() }
})

vi.mock('../games/game-models', async () => {
  const actual =
    await vi.importActual<typeof import('../games/game-models')>('../games/game-models')
  return { ...actual, getGameRecord: vi.fn() }
})

const HOST_USER: SbUser = { id: makeSbUserId(1), name: 'HostUser' } as SbUser
const JOINER_USER: SbUser = { id: makeSbUserId(2), name: 'JoinerUser' } as SbUser
const OTHER_HOST_USER: SbUser = { id: makeSbUserId(3), name: 'OtherHostUser' } as SbUser
const LISTER_USER: SbUser = { id: makeSbUserId(4), name: 'ListerUser' } as SbUser
const OTHER_JOINER_USER: SbUser = { id: makeSbUserId(5), name: 'OtherJoinerUser' } as SbUser

/** The socket groups a single connected client of a user is identified by. */
interface Sockets {
  user: UserSocketsGroup
  client: ClientSocketsGroup
  /** The one socket behind the groups above, so a test can drop the connection. */
  socket: InspectableNydusClient
}

describe('lobbies/lobby-service', () => {
  let nydus: NydusServer
  let fakeNydus: FakeNydusServer
  let lobbyService: LobbyService
  /** Whether the service's restriction check reports the acting user as chat restricted. */
  let isChatRestricted: boolean
  let availableRegions: GameServerRegion[]
  let warmRegionsMock: ReturnType<
    typeof vi.fn<(regions: ReadonlyArray<GameServerRegionId>) => void>
  >

  let host: Sockets
  let joiner: Sockets
  let otherHost: Sockets
  let lister: Sockets
  let otherJoiner: Sockets
  /** Connects a client for a user that isn't one of the four the tests share. */
  let connectExtra: (id: number) => Sockets
  /** Connects another client session for a user that already has one. */
  let connectSecondClient: (user: SbUser) => Sockets

  /** Connects a further client (another tab/machine of `user`) and returns its socket groups. */
  let connect: (user: SbUser, clientId: string) => Sockets

  /** Every request the stubbed `GameLoader` received via `loadGame`, in call order. */
  let loadGameRequests: GameLoadRequest[]
  /** The real emitter the service listens on, so tests can signal game ends into it. */
  let gameLifecycleEvents: GameLifecycleEvents
  /** The registry the service holds gameplay activity in, so tests can check who is in one. */
  let activityRegistry: GameplayActivityRegistry
  /** The clock the service schedules its timeouts on, so tests can drive them. */
  let clock: FakeClock
  /** The real status service the activity registry publishes through. */
  let activityStatusService: ActivityStatusService
  /** The stubbed notification service, for tests that check what a lobby change clears. */
  let notificationService: ReturnType<typeof createFakeNotificationService>

  /** The stubbed `GameLoader.loadGame`, for tests that need to control when/how a load finishes. */
  let loadGameMock: ReturnType<typeof vi.fn<(request: GameLoadRequest) => Promise<unknown>>>

  /** Returns the data published on the public lobby list channel, in order. */
  function listPublishes(): Array<{ action: string; payload: any }> {
    return fakeNydus.publish.mock.calls
      .filter(([path]) => path === '/lobbies')
      .map(([, data]) => data)
  }

  /** Returns the data published on a single lobby's preview channel, in order. */
  function previewPublishes(lobbyId: SbLobbyId): Array<{ action: string; payload: any }> {
    return fakeNydus.publish.mock.calls
      .filter(([path]) => path === `/lobbies/${lobbyId}/preview`)
      .map(([, data]) => data)
  }

  /** Returns every open-lobby count published, in order. */
  function countPublishes(): Array<{ count: number }> {
    return fakeNydus.publish.mock.calls
      .filter(([path]) => path === '/lobbiesCount')
      .map(([, data]) => data)
  }

  /** Returns the most recently published open-lobby count, or undefined if none was published. */
  function latestLobbiesCount(): number | undefined {
    const counts = countPublishes()
    return counts.length ? counts[counts.length - 1].count : undefined
  }

  async function createLobby(
    sockets: Sockets,
    name: string,
    visibility?: LobbyVisibility,
    allowObservers?: boolean,
    gameType = GameType.Melee,
    leaveCurrentLobby?: boolean,
  ) {
    return await lobbyService.createLobby({
      name,
      map: BIG_GAME_HUNTERS.id,
      gameType,
      visibility,
      allowObservers,
      leaveCurrentLobby,
      user: sockets.user,
      client: sockets.client,
    })
  }

  function joinLobby(
    sockets: Sockets,
    id: SbLobbyId,
    region?: string,
    asObserver?: boolean,
    leaveCurrentLobby?: boolean,
  ) {
    return lobbyService.joinLobby({
      id,
      region: region !== undefined ? makeGameServerRegionId(region) : undefined,
      asObserver,
      leaveCurrentLobby,
      user: sockets.user,
      client: sockets.client,
    })
  }

  /** Returns everything published on a lobby's own channel, in order. */
  function lobbyPublishes(id: SbLobbyId): any[] {
    return fakeNydus.publish.mock.calls
      .filter(([path]) => path === `/lobbies/${id}`)
      .map(([, data]) => data)
  }

  /** Returns the init payload a client was given when it was subscribed to a lobby's channel. */
  async function initPayload(sockets: Sockets, id: SbLobbyId): Promise<any> {
    return await vi.waitFor(() => {
      const init = asMockedFunction(sockets.socket.publish).mock.calls.find(
        ([path, data]) => path === `/lobbies/${id}` && data?.type === 'init',
      )
      expect(init).toBeDefined()
      return init![1]
    })
  }

  /** Lets work that was kicked off without being awaited (a result lookup, say) run out. */
  async function flushAsync() {
    await new Promise(resolve => setImmediate(resolve))
  }

  /** Returns the chat events published to a lobby's occupants, in order. */
  function chatPublishes(lobbyId: SbLobbyId): Array<{ message: any }> {
    return lobbyPublishes(lobbyId).filter(data => data?.type === 'chat')
  }

  /** Returns every diff event published on a lobby's channel, flattened into one list. */
  function diffEvents(id: SbLobbyId): any[] {
    return lobbyPublishes(id)
      .filter(data => data?.type === 'diff')
      .flatMap(data => data.diffEvents)
  }

  /**
   * Runs the countdown started by `startCountdown` to completion, letting the game load begin.
   *
   * The start is forced, so that tests about what a running game does to a lobby don't have to
   * march its members through a ready check first.
   */
  async function runCountdown(sockets: Sockets) {
    lobbyService.startCountdown({ client: sockets.client, force: true })
    await advanceClockBy(5000)
  }

  /**
   * Runs every timeout due within `ms`, leaving the clock exactly `ms` later. The extra timeout
   * is what stops it there: the clock only moves by running a task, so with nothing scheduled at
   * that moment it would run whatever comes next instead, however far off that is.
   */
  async function advanceClockBy(ms: number) {
    const timeMillis = clock.now() + ms
    clock.setTimeout(() => {}, ms)
    await clock.runTimeoutsUntil({ criteria: StopCriteria.TimeReached, timeMillis })
  }

  /** Signals that one member's game is over, the way the games code does when a report lands. */
  function endGameFor(sockets: Sockets, gameId = 'test-game-id') {
    gameLifecycleEvents.emit('userGameEnded', { gameId, userId: sockets.user.userId })
  }

  beforeEach(() => {
    nydus = createFakeNydusServer()
    fakeNydus = nydus as unknown as FakeNydusServer
    const sessionLookup = new RequestSessionLookup()
    const clientSockets = new ClientSocketsManager(nydus, sessionLookup)
    const userSockets = new UserSocketsManager(nydus, sessionLookup, async () => {})

    isChatRestricted = false
    availableRegions = [region('us-east')]
    warmRegionsMock = vi.fn<(regions: ReadonlyArray<GameServerRegionId>) => void>()

    clock = new FakeClock()
    // Timeouts are driven by hand: run automatically, every one of them would fire as a microtask
    // as soon as it was scheduled, no matter how far off its deadline is.
    clock.autoRunTimeouts = false
    clock.setCurrentTime(Number(new Date('2022-08-31T00:00:00.000Z')))

    loadGameRequests = []
    loadGameMock = vi.fn<(request: GameLoadRequest) => Promise<unknown>>(async request => {
      loadGameRequests.push(request)
      return Result.ok({ gameId: 'test-game-id' })
    })
    gameLifecycleEvents = new GameLifecycleEvents(clock)
    activityStatusService = new ActivityStatusService(
      new TypedPublisher(nydus),
      userSockets,
      clientSockets,
      clock,
    )
    activityRegistry = new GameplayActivityRegistry(activityStatusService)
    notificationService = createFakeNotificationService()
    lobbyService = new LobbyService(
      new TypedPublisher(nydus),
      activityRegistry,
      {
        loadGame: loadGameMock,
      } as unknown as GameLoader,
      {
        isRestricted: async () => isChatRestricted,
      } as unknown as RestrictionService,
      {
        getRegions: async () => availableRegions,
      } as unknown as GameServerRegionsService,
      {
        warmRegions: warmRegionsMock,
      } as unknown as NetcodeV2Service,
      userSockets,
      gameLifecycleEvents,
      clientSockets,
      clock,
      notificationService,
    )

    asMockedFunction(getMapInfos).mockResolvedValue([BIG_GAME_HUNTERS])
    asMockedFunction(reparseMapsAsNeeded).mockResolvedValue([BIG_GAME_HUNTERS])
    asMockedFunction(findUsersById).mockResolvedValue([])
    asMockedFunction(findChannelsByName).mockResolvedValue([])
    // A game's results are settled some time after it ends, so nothing is reconciled by default
    asMockedFunction(getGameRecord).mockResolvedValue(undefined)

    const connector = new NydusConnector(nydus, sessionLookup)
    connect = (user: SbUser, clientId: string): Sockets => {
      const socket = connector.connectClient(user, clientId)
      return {
        user: userSockets.getById(user.id)!,
        client: clientSockets.getById(user.id, clientId)!,
        socket,
      }
    }
    host = connect(HOST_USER, 'HOST_CLIENT')
    joiner = connect(JOINER_USER, 'JOINER_CLIENT')
    otherHost = connect(OTHER_HOST_USER, 'OTHER_HOST_CLIENT')
    lister = connect(LISTER_USER, 'LISTER_CLIENT')
    otherJoiner = connect(OTHER_JOINER_USER, 'OTHER_JOINER_CLIENT')
    connectExtra = id =>
      connect({ id: makeSbUserId(id), name: `User${id}` } as SbUser, `CLIENT_${id}`)
    connectSecondClient = user => connect(user, `SECOND_CLIENT_${user.id}`)

    clearTestLogs(nydus)
  })

  describe('visibility', () => {
    test('creating a listed lobby publishes it to the list and counts it', async () => {
      await createLobby(host, 'Listed lobby', 'listed')

      expect(listPublishes()).toEqual([
        { action: 'add', payload: expect.objectContaining({ name: 'Listed lobby' }) },
      ])
      expect(latestLobbiesCount()).toBe(1)
    })

    test('creating an unlisted lobby publishes nothing to the list and is not counted', async () => {
      await createLobby(host, 'Unlisted lobby', 'unlisted')

      expect(listPublishes()).toEqual([])
      expect(latestLobbiesCount()).toBe(0)
    })

    test('closing an unlisted lobby does not publish its id to the list', async () => {
      await createLobby(host, 'Unlisted lobby', 'unlisted')
      fakeNydus.publish.mockClear()

      // The host is the only occupant, so leaving deletes the lobby.
      lobbyService.leaveLobby({ client: host.client })

      expect(listPublishes()).toEqual([])
    })

    test('closing a listed lobby publishes its id to the list', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      fakeNydus.publish.mockClear()

      lobbyService.leaveLobby({ client: host.client })

      expect(listPublishes()).toEqual([{ action: 'delete', payload: id }])
    })

    test('starting the countdown in an unlisted lobby does not publish its id to the list', async () => {
      const { id } = await createLobby(host, 'Unlisted lobby', 'unlisted')
      await joinLobby(joiner, id)
      fakeNydus.publish.mockClear()

      lobbyService.startCountdown({ client: host.client, force: true })

      // The occupants still see the countdown; only the public list is kept in the dark.
      expect(
        fakeNydus.publish.mock.calls.some(
          ([path, data]) => path === `/lobbies/${id}` && data?.type === 'startCountdown',
        ),
      ).toBe(true)
      expect(listPublishes()).toEqual([])
    })

    test('joining an unlisted lobby does not publish an update to the list', async () => {
      const { id } = await createLobby(host, 'Unlisted lobby', 'unlisted')
      fakeNydus.publish.mockClear()

      await joinLobby(joiner, id)

      // The occupants still see the new player; only the public list is kept in the dark.
      expect(
        fakeNydus.publish.mock.calls.some(
          ([path, data]) => path === `/lobbies/${id}` && data?.type === 'diff',
        ),
      ).toBe(true)
      expect(listPublishes()).toEqual([])
    })

    test('joining a listed lobby publishes an update to the list', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      fakeNydus.publish.mockClear()

      await joinLobby(joiner, id)

      expect(listPublishes()).toEqual([
        { action: 'update', payload: expect.objectContaining({ name: 'Listed lobby' }) },
      ])
    })

    test('creating a listed lobby with a name matching an existing listed lobby succeeds', async () => {
      await createLobby(host, 'Duplicate name', 'listed')

      await expect(createLobby(otherHost, 'Duplicate name', 'listed')).resolves.toBeDefined()
    })

    test('creating an unlisted lobby with a name matching an existing listed lobby succeeds', async () => {
      await createLobby(host, 'Duplicate name', 'listed')

      await expect(createLobby(otherHost, 'Duplicate name', 'unlisted')).resolves.toBeDefined()
    })

    test('the listed summaries omit unlisted lobbies', async () => {
      await createLobby(host, 'Unlisted lobby', 'unlisted')
      await createLobby(otherHost, 'Listed lobby', 'listed')

      expect(lobbyService.getListedSummaries().map(l => l.name)).toEqual(['Listed lobby'])
    })

    test('making an unlisted lobby public adds it to the list and counts it', async () => {
      const { id } = await createLobby(host, 'Unlisted lobby', 'unlisted')
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, visibility: 'listed' })

      expect(lobbyService.lobbies.get(id)!.visibility).toBe('listed')
      // It's new to everyone browsing the list, so an update would have nothing to apply to
      expect(listPublishes()).toEqual([
        { action: 'add', payload: expect.objectContaining({ id, name: 'Unlisted lobby' }) },
      ])
      expect(countPublishes()).toEqual([{ count: 1 }])
    })

    test('making a public lobby unlisted removes it from the list by id alone', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        visibility: 'unlisted',
      })

      expect(lobbyService.lobbies.get(id)!.visibility).toBe('unlisted')
      expect(listPublishes()).toEqual([{ action: 'delete', payload: id }])
      expect(countPublishes()).toEqual([{ count: 0 }])
    })

    test('a visibility change reaches the members without touching any seat', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      const before = lobbyService.lobbies.get(id)!
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        visibility: 'unlisted',
      })

      const after = lobbyService.lobbies.get(id)!
      expect(after.teams).toEqual(before.teams)
      expect(after.bench).toEqual(before.bench)
      expect(lobbyPublishes(id)).toEqual([
        { type: 'settingsChange', changedSettings: ['visibility'], lobby: after },
      ])
    })

    test('a visibility change leaves who is ready alone', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      lobbyService.setReady({ client: joiner.client, lobbyId: id, isReady: true })

      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        visibility: 'unlisted',
      })

      expect([...lobbyService.readyUsers.get(id)!]).toEqual([JOINER_USER.id])
    })

    test('a rename made while going public reaches the list under the new name', async () => {
      const { id } = await createLobby(host, 'Unlisted lobby', 'unlisted')
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        name: 'Renamed lobby',
        visibility: 'listed',
      })

      expect(listPublishes()).toEqual([
        { action: 'add', payload: expect.objectContaining({ name: 'Renamed lobby' }) },
      ])
      expect(lobbyPublishes(id).map(data => data.changedSettings)).toEqual([['name', 'visibility']])
    })

    test('a rename made while going unlisted does not reach the list', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        name: 'Secret name',
        visibility: 'unlisted',
      })

      expect(listPublishes()).toEqual([{ action: 'delete', payload: id }])
    })

    test('naming the current visibility changes nothing', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, visibility: 'listed' })

      expect(listPublishes()).toEqual([])
      expect(countPublishes()).toEqual([])
    })

    test('only the host can change the visibility', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      await expect(
        lobbyService.updateSettings({ client: joiner.client, lobbyId: id, visibility: 'unlisted' }),
      ).rejects.toMatchObject({ code: LobbyServiceErrorCode.NotHost })
    })
  })

  describe('list and preview publishing', () => {
    /** Sets `user`'s race in the lobby they're in, the way a client request would. */
    function setRace(sockets: Sockets, lobbyId: SbLobbyId, race: RaceChar) {
      const [, , slot] = findSlotByUserId(lobbyService.lobbies.get(lobbyId)!, sockets.user.userId)
      lobbyService.setRace({ client: sockets.client, slotId: slot!.id, race })
    }

    test('a race change reaches previewers without touching the list or the lobby count', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      fakeNydus.publish.mockClear()

      setRace(joiner, id, 'z')

      const previews = previewPublishes(id)
      expect(previews).toHaveLength(1)
      expect(previews[0].payload.teams[0].slots[1]).toMatchObject({ race: 'z' })
      // Nothing a row shows changed, so neither the list nor the count everyone is subscribed to
      // has any reason to hear about it.
      expect(listPublishes()).toEqual([])
      expect(countPublishes()).toEqual([])
    })

    test('a race change is published on its own, not alongside the whole slot', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      fakeNydus.publish.mockClear()

      setRace(joiner, id, 'z')

      // A client applies a whole slot over the one it holds, so sending both would have it re-set a
      // race it already took from the slot
      expect(diffEvents(id)).toEqual([
        { type: 'raceChange', teamIndex: 0, slotIndex: 1, newRace: 'z' },
      ])
    })

    test('a join reaches both the list and previewers', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      fakeNydus.publish.mockClear()

      await joinLobby(joiner, id)

      expect(listPublishes()).toEqual([
        {
          action: 'update',
          payload: expect.objectContaining({
            playerSlots: expect.objectContaining({ taken: 2 }),
            occupantIds: [HOST_USER.id, JOINER_USER.id],
          }),
        },
      ])
      expect(previewPublishes(id)).toHaveLength(1)
      // The lobby was already listed and still is, so the open-lobby count is unchanged.
      expect(countPublishes()).toEqual([])
    })

    test('a leave reaches both the list and previewers', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      fakeNydus.publish.mockClear()

      lobbyService.leaveLobby({ client: joiner.client })

      expect(listPublishes()).toEqual([
        {
          action: 'update',
          payload: expect.objectContaining({ occupantIds: [HOST_USER.id] }),
        },
      ])
      expect(previewPublishes(id)).toHaveLength(1)
    })

    test('an unlisted lobby still reaches its previewers', async () => {
      // Holding a lobby's id is what grants a preview of it, so an unlisted lobby previews exactly
      // like a listed one even though it never appears on the public list.
      const { id } = await createLobby(host, 'Unlisted lobby', 'unlisted')
      fakeNydus.publish.mockClear()

      await joinLobby(joiner, id)

      expect(listPublishes()).toEqual([])
      expect(previewPublishes(id)).toHaveLength(1)
      expect(previewPublishes(id)[0].payload.occupantIds).toEqual([HOST_USER.id, JOINER_USER.id])
    })

    test('the preview carries the slot layout the summary leaves out', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      fakeNydus.publish.mockClear()

      await joinLobby(joiner, id)

      expect(previewPublishes(id)[0].payload).toHaveProperty('teams')
      expect((listPublishes()[0].payload as any).teams).toBeUndefined()
    })

    test('a lobby taking its last open seat leaves the count, and rejoins it when one opens', async () => {
      const { id } = await createLobby(host, '1v1', 'listed', false, GameType.OneVsOne)
      fakeNydus.publish.mockClear()

      await joinLobby(joiner, id)
      expect(countPublishes()).toEqual([{ count: 0 }])

      lobbyService.leaveLobby({ client: joiner.client })
      expect(countPublishes()).toEqual([{ count: 0 }, { count: 1 }])
    })

    test('a lobby filled by a computer leaves the count, and rejoins it when the computer goes', async () => {
      const { id } = await createLobby(host, '1v1', 'listed', false, GameType.OneVsOne)
      fakeNydus.publish.mockClear()

      const openSlot = lobbyService.lobbies.get(id)!.teams[0].slots[1]
      lobbyService.addComputer({ client: host.client, slotId: openSlot.id })
      expect(countPublishes()).toEqual([{ count: 0 }])

      const computerSlot = lobbyService.lobbies.get(id)!.teams[0].slots[1]
      expect(computerSlot.type).toBe('computer')
      lobbyService.kickPlayer({ client: host.client, slotId: computerSlot.id })
      expect(countPublishes()).toEqual([{ count: 0 }, { count: 1 }])
    })

    test('an open observer seat keeps a lobby with every player seat taken in the count', async () => {
      const { id } = await createLobby(host, '1v1', 'listed', true, GameType.OneVsOne)
      const lobby = lobbyService.lobbies.get(id)!
      const [, observerTeam] = getObserverTeam(lobby)
      lobbyService.openSlot({ client: host.client, slotId: observerTeam!.slots[0].id })
      fakeNydus.publish.mockClear()

      await joinLobby(joiner, id)

      expect(lobbyService.getLobbiesCount()).toBe(1)
      expect(countPublishes()).toEqual([])
    })
  })

  describe('join', () => {
    test('seats the host and joiner with their requested races', async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Melee lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.Melee,
        race: 'p',
        user: host.user,
        client: host.client,
      })
      await lobbyService.joinLobby({ id, race: 'z', user: joiner.user, client: joiner.client })

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.host.race).toBe('p')
      expect(findSlotByUserId(lobby, JOINER_USER.id)[2]?.race).toBe('z')
    })

    test('seats players with their map-defined races when the UMS slots force them', async () => {
      asMockedFunction(getMapInfos).mockResolvedValue([UMS_MAP])
      asMockedFunction(reparseMapsAsNeeded).mockResolvedValue([UMS_MAP])

      const { id } = await lobbyService.createLobby({
        name: 'UMS lobby',
        map: UMS_MAP.id,
        gameType: GameType.UseMapSettings,
        race: 'p',
        user: host.user,
        client: host.client,
      })
      await lobbyService.joinLobby({ id, race: 'p', user: joiner.user, client: joiner.client })

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.host).toMatchObject({ race: 't', hasForcedRace: true, playerId: 0 })
      expect(findSlotByUserId(lobby, JOINER_USER.id)[2]).toMatchObject({
        race: 'z',
        hasForcedRace: true,
        playerId: 2,
      })
    })

    test('joining an unknown lobby id rejects with a NoLobby code', async () => {
      await expect(joinLobby(joiner, 'nonexistent-lobby' as SbLobbyId)).rejects.toMatchObject({
        code: LobbyServiceErrorCode.NoLobby,
      })
    })

    /**
     * Creates a 4v4 team melee lobby. `host` is seated as a player in team 1's first slot and
     * controls the rest of team 1's slots.
     */
    async function createTeamMeleeLobby() {
      return await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TeamMelee,
        gameSubType: 2,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
    }

    test('a team melee joiner takes on the race of the slot they join', async () => {
      const { id } = await createTeamMeleeLobby()
      // Team 2 is empty and so has the most room, which puts the first joiner there on their own
      await joinLobby(joiner, id)
      const hostTeam = lobbyService.lobbies.get(id)!.teams[0]
      expect(hostTeam.slots[0]).toMatchObject({ type: 'human', userId: HOST_USER.id })
      lobbyService.setRace({ client: host.client, slotId: hostTeam.slots[1].id, race: 'z' })
      lobbyService.setRace({ client: host.client, slotId: hostTeam.slots[2].id, race: 'p' })

      // Both teams now have 3 open slots, and the tie goes to team 1
      await lobbyService.joinLobby({
        id,
        race: 't',
        user: otherJoiner.user,
        client: otherJoiner.client,
      })

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.teams[0].slots[1]).toMatchObject({ userId: OTHER_JOINER_USER.id, race: 'z' })
      expect(lobby.teams[0].slots[2]).toMatchObject({ type: 'controlledOpen', race: 'p' })
    })

    test('a team melee joiner takes on the races an emptied team kept', async () => {
      const { id } = await createTeamMeleeLobby()
      await joinLobby(joiner, id)
      const joinerTeam = lobbyService.lobbies.get(id)!.teams[1]
      lobbyService.setRace({ client: joiner.client, slotId: joinerTeam.slots[0].id, race: 'p' })
      lobbyService.setRace({ client: joiner.client, slotId: joinerTeam.slots[1].id, race: 't' })
      lobbyService.leaveLobby({ client: joiner.client })

      // The emptied team 2 has more room than the host's team, so the next joiner lands in its
      // first slot
      await joinLobby(otherJoiner, id)

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.teams[1].slots[0]).toMatchObject({ userId: OTHER_JOINER_USER.id, race: 'p' })
      expect(lobby.teams[1].slots[1]).toMatchObject({ type: 'controlledOpen', race: 't' })
    })

    test("a joiner's initial lobby includes changes made while it was being prepared", async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')

      // Holds the joiner's user info lookup open, so that someone else joins while the joiner's
      // initial lobby is still on its way to them. The publish announcing that join reaches the
      // joiner first, before they have a lobby to apply it to.
      let resolveUserInfos: (users: SbUser[]) => void
      asMockedFunction(findUsersById).mockReturnValueOnce(
        new Promise(resolve => {
          resolveUserInfos = resolve
        }),
      )
      await joinLobby(joiner, id)
      await joinLobby(otherJoiner, id)
      resolveUserInfos!([])

      expect((await initPayload(joiner, id)).lobby).toEqual(lobbyService.lobbies.get(id))
    })

    test('joining a full lobby puts the joiner on the bench', async () => {
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      // 1v1 lobbies only have 2 slots, and the host already occupies one.
      await joinLobby(joiner, id)
      fakeNydus.publish.mockClear()

      await joinLobby(otherHost, id)

      expect(lobbyService.lobbies.get(id)!.bench).toEqual([
        { userId: OTHER_HOST_USER.id, race: 'r', joinedAt: expect.any(Number), region: undefined },
      ])
      expect(diffEvents(id)).toContainEqual({
        type: 'benchAdd',
        user: expect.objectContaining({ userId: OTHER_HOST_USER.id }),
      })
      // They are in the lobby like anyone else, and so can't be off in another activity
      expect(lobbyService.lobbyClients.get(otherHost.client)).toBe(id)
      expect(activityRegistry.getClientForUser(OTHER_HOST_USER.id)).toBe(otherHost.client)
    })

    test('carries the joiner’s requested race from the bench to their player slot', async () => {
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      await joinLobby(joiner, id)
      await lobbyService.joinLobby({
        id,
        race: 't',
        user: otherJoiner.user,
        client: otherJoiner.client,
      })

      lobbyService.leaveLobby({ client: joiner.client })

      const lobby = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(lobby, OTHER_JOINER_USER.id)[2]?.race).toBe('t')
    })

    test('joining a lobby whose bench is also full rejects with a LobbyFull code', async () => {
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      await joinLobby(joiner, id)
      for (let i = 0; i < MAX_BENCH; i++) {
        await joinLobby(connectExtra(100 + i), id)
      }
      expect(lobbyService.lobbies.get(id)!.bench).toHaveLength(MAX_BENCH)

      await expect(joinLobby(otherHost, id)).rejects.toMatchObject({
        code: LobbyServiceErrorCode.LobbyFull,
      })
    })

    test('joining while already in a gameplay activity rejects with a JoinAlreadyInActivity code', async () => {
      const { id } = await createLobby(otherHost, 'Other lobby', 'listed')

      // Hosting a lobby registers the host as being in a gameplay activity.
      await createLobby(host, 'Own lobby', 'listed')

      await expect(joinLobby(host, id)).rejects.toMatchObject({
        code: LobbyServiceErrorCode.JoinAlreadyInActivity,
      })
    })

    test('joining a lobby during its countdown puts the joiner on the bench', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      // A countdown requires 2 opposing sides.
      await joinLobby(joiner, id)

      lobbyService.startCountdown({ client: host.client, force: true })

      await joinLobby(otherHost, id)

      // The seats belong to the game being started, so the joiner waits rather than taking one of
      // the slots that are still open.
      const lobby = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(lobby, OTHER_HOST_USER.id)[2]).toBeUndefined()
      expect(lobby.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])
    })

    test("a joiner's init tells them how far along the lobby's game launch is", async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      lobbyService.startCountdown({ client: host.client, force: true })
      await advanceClockBy(2000)
      await joinLobby(otherHost, id)
      expect((await initPayload(otherHost, id)).launch).toEqual({
        phase: 'countingDown',
        countdown: { remainingMs: 3000 },
      })

      // The load the countdown leads into never finishes, so the lobby stays loading.
      loadGameMock.mockReturnValueOnce(new Promise(() => {}))
      await advanceClockBy(3000)
      await joinLobby(otherJoiner, id)
      expect((await initPayload(otherJoiner, id)).launch).toEqual({ phase: 'loading' })
    })

    test('joining a lobby the user was banned from rejects with a Banned code', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      const lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)
      lobbyService.banPlayer({ client: host.client, slotId: joinerSlot!.id })

      await expect(joinLobby(joiner, id)).rejects.toMatchObject({
        code: LobbyServiceErrorCode.Banned,
      })
    })

    test('an explicit observer join seats the joiner in an open observer slot', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed', true)
      const lobby = lobbyService.lobbies.get(id)!
      const [obsTeamIndex] = getObserverTeam(lobby)
      // Every observer slot starts closed; open one directly, since opening one is its own
      // operation with its own coverage elsewhere. This test only cares what a join does with one
      // available.
      lobbyService.lobbies.set(id, openSlot(lobby, obsTeamIndex!, 0))

      await joinLobby(joiner, id, undefined, true)

      const updated = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(updated, JOINER_USER.id)
      expect(joinerSlot!.type).toBe('observer')
    })

    test('an explicit observer join rejects with ObserversFull when the lobby has no observer team', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed', false)

      await expect(joinLobby(joiner, id, undefined, true)).rejects.toMatchObject({
        code: LobbyServiceErrorCode.ObserversFull,
      })
      const lobby = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(lobby, JOINER_USER.id)[2]).toBeUndefined()
    })

    test('an explicit observer join rejects with ObserversFull when every observer slot is closed', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed', true)

      // An explicit observer request must never fall back to a player slot, unlike an ordinary
      // join that happens to land in the observer team.
      await expect(joinLobby(joiner, id, undefined, true)).rejects.toMatchObject({
        code: LobbyServiceErrorCode.ObserversFull,
      })
      const lobby = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(lobby, JOINER_USER.id)[2]).toBeUndefined()
    })

    test('joining a lobby the client is already in resolves as a no-op', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      const before = lobbyService.lobbies.get(id)!

      await expect(joinLobby(joiner, id)).resolves.toBeUndefined()

      // The lobby object is untouched: the join returned before doing anything, rather than
      // re-seating the joiner into a second slot.
      expect(lobbyService.lobbies.get(id)).toBe(before)
    })

    test('joining a different lobby without leaveCurrentLobby still rejects with JoinAlreadyInActivity', async () => {
      const { id: ownId } = await createLobby(host, 'Own lobby', 'listed')
      await joinLobby(joiner, ownId)

      const { id: otherId } = await createLobby(otherHost, 'Other lobby', 'listed')

      await expect(joinLobby(joiner, otherId)).rejects.toMatchObject({
        code: LobbyServiceErrorCode.JoinAlreadyInActivity,
      })

      // The rejected join must not have disturbed the client's existing membership.
      const ownLobby = lobbyService.lobbies.get(ownId)!
      expect(findSlotByUserId(ownLobby, JOINER_USER.id)[2]).toBeDefined()
    })

    test('joining with leaveCurrentLobby while a member of another lobby moves the client between them', async () => {
      const { id: oldId } = await createLobby(otherHost, 'Old lobby', 'listed')
      await joinLobby(joiner, oldId)

      const { id: newId } = await createLobby(host, 'New lobby', 'listed')

      await joinLobby(joiner, newId, undefined, undefined, true)

      const newLobby = lobbyService.lobbies.get(newId)!
      expect(findSlotByUserId(newLobby, JOINER_USER.id)[2]).toBeDefined()

      const oldLobby = lobbyService.lobbies.get(oldId)!
      expect(findSlotByUserId(oldLobby, JOINER_USER.id)[2]).toBeUndefined()
    })

    test('joining with leaveCurrentLobby while hosting another lobby closes it', async () => {
      const { id: oldId } = await createLobby(host, 'Old lobby', 'listed')
      const { id: newId } = await createLobby(otherHost, 'New lobby', 'listed')

      await joinLobby(host, newId, undefined, undefined, true)

      const newLobby = lobbyService.lobbies.get(newId)!
      expect(findSlotByUserId(newLobby, HOST_USER.id)[2]).toBeDefined()
      // The host was the old lobby's only occupant, so leaving it behind closes it entirely.
      expect(lobbyService.lobbies.has(oldId)).toBe(false)
    })

    test('joining with leaveCurrentLobby while hosting an occupied lobby hands off the host role instead of closing it', async () => {
      const { id: oldId } = await createLobby(host, 'Old lobby', 'listed')
      await joinLobby(lister, oldId)

      const { id: newId } = await createLobby(otherHost, 'New lobby', 'listed')

      await joinLobby(host, newId, undefined, undefined, true)

      const newLobby = lobbyService.lobbies.get(newId)!
      expect(findSlotByUserId(newLobby, HOST_USER.id)[2]).toBeDefined()

      // The old lobby still had another occupant, so it survives the host's departure with the
      // host role handed off, rather than closing behind them.
      expect(lobbyService.lobbies.has(oldId)).toBe(true)
      const oldLobby = lobbyService.lobbies.get(oldId)!
      expect(findSlotByUserId(oldLobby, HOST_USER.id)[2]).toBeUndefined()
      expect(oldLobby.host.userId).toBe(LISTER_USER.id)
    })

    test('leaveCurrentLobby does not leave the current lobby when the target join fails', async () => {
      // A merely full lobby benches its joiners rather than failing them, so a ban is what makes
      // the target join fail outright here.
      const { id: trapId } = await createLobby(otherHost, 'Trap lobby', 'listed')
      await joinLobby(joiner, trapId)
      const trapLobby = lobbyService.lobbies.get(trapId)!
      const [, , joinerSlot] = findSlotByUserId(trapLobby, JOINER_USER.id)
      lobbyService.banPlayer({ client: otherHost.client, slotId: joinerSlot!.id })

      const { id: ownId } = await createLobby(joiner, 'Own lobby', 'listed')

      await expect(joinLobby(joiner, trapId, undefined, undefined, true)).rejects.toMatchObject({
        code: LobbyServiceErrorCode.Banned,
      })

      // The failed join must not have removed the client from its actual lobby.
      const ownLobby = lobbyService.lobbies.get(ownId)!
      expect(findSlotByUserId(ownLobby, JOINER_USER.id)[2]).toBeDefined()
    })
  })

  describe('create with leaveCurrentLobby', () => {
    test('creating while a member of another lobby seats them as host and removes them from the old one', async () => {
      const { id: oldId } = await createLobby(host, 'Old lobby', 'listed')
      await joinLobby(joiner, oldId)

      const { id: newId } = await createLobby(
        joiner,
        'New lobby',
        'listed',
        undefined,
        GameType.Melee,
        true,
      )

      const newLobby = lobbyService.lobbies.get(newId)!
      expect(newLobby.host.userId).toBe(JOINER_USER.id)

      const oldLobby = lobbyService.lobbies.get(oldId)!
      expect(findSlotByUserId(oldLobby, JOINER_USER.id)[2]).toBeUndefined()
    })

    test('creating while hosting an occupied lobby hands off the host role instead of closing it', async () => {
      const { id: oldId } = await createLobby(host, 'Old lobby', 'listed')
      await joinLobby(lister, oldId)

      const { id: newId } = await createLobby(
        host,
        'New lobby',
        'listed',
        undefined,
        GameType.Melee,
        true,
      )

      const newLobby = lobbyService.lobbies.get(newId)!
      expect(newLobby.host.userId).toBe(HOST_USER.id)

      // The old lobby still had another occupant, so it survives the host's departure with the
      // host role handed off, rather than closing behind them.
      expect(lobbyService.lobbies.has(oldId)).toBe(true)
      const oldLobby = lobbyService.lobbies.get(oldId)!
      expect(findSlotByUserId(oldLobby, HOST_USER.id)[2]).toBeUndefined()
      expect(oldLobby.host.userId).toBe(LISTER_USER.id)
    })

    test('creating while hosting alone closes the old lobby', async () => {
      const { id: oldId } = await createLobby(host, 'Old lobby', 'listed')

      const { id: newId } = await createLobby(
        host,
        'New lobby',
        'listed',
        undefined,
        GameType.Melee,
        true,
      )

      expect(lobbyService.lobbies.has(newId)).toBe(true)
      // The host was the old lobby's only occupant, so leaving it behind closes it entirely.
      expect(lobbyService.lobbies.has(oldId)).toBe(false)
    })

    test('leaveCurrentLobby does not leave the current lobby when the create fails', async () => {
      const { id: ownId } = await createLobby(host, 'Own lobby', 'listed')
      await joinLobby(joiner, ownId)

      // Simulates the map having gone missing between the client fetching it and submitting.
      asMockedFunction(getMapInfos).mockResolvedValueOnce([])

      await expect(
        createLobby(joiner, 'Invalid map lobby', 'listed', undefined, GameType.Melee, true),
      ).rejects.toMatchObject({
        code: LobbyServiceErrorCode.InvalidMap,
      })

      // The failed create must not have removed the client from its actual lobby.
      const ownLobby = lobbyService.lobbies.get(ownId)!
      expect(findSlotByUserId(ownLobby, JOINER_USER.id)[2]).toBeDefined()
    })

    test('creating a lobby while already in one without leaveCurrentLobby still rejects with AlreadyInActivity', async () => {
      const { id: ownId } = await createLobby(host, 'Own lobby', 'listed')
      await joinLobby(joiner, ownId)

      await expect(createLobby(joiner, 'New lobby', 'listed')).rejects.toMatchObject({
        code: LobbyServiceErrorCode.AlreadyInActivity,
      })

      // The rejected create must not have disturbed the client's existing membership.
      const ownLobby = lobbyService.lobbies.get(ownId)!
      expect(findSlotByUserId(ownLobby, JOINER_USER.id)[2]).toBeDefined()
    })
  })

  describe('leave', () => {
    test('a leave from another client of the same user is rejected', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      const secondClient = connectSecondClient(HOST_USER)

      // Membership is per client, so a client that is in no lobby has nothing to leave, even when
      // another client of the same user is in one.
      expect(() => lobbyService.leaveLobby({ client: secondClient.client, lobbyId: id })).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.NotInLobby }),
      )

      expect(lobbyService.lobbies.has(id)).toBe(true)
      expect(lobbyService.lobbyClients.get(host.client)).toBe(id)
    })

    test('the client the request names is the one that leaves', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      lobbyService.leaveLobby({ client: joiner.client, lobbyId: id })

      expect(lobbyService.lobbyClients.has(joiner.client)).toBe(false)
      expect(lobbyService.lobbyClients.get(host.client)).toBe(id)
      expect(findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)[2]).toBeUndefined()
    })

    test('closing a lobby clears the invites it had outstanding', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')

      // The host is the only occupant, so leaving closes the lobby.
      lobbyService.leaveLobby({ client: host.client })

      expect(notificationService.clearAllMatching).toHaveBeenCalledWith({
        type: NotificationType.LobbyInvite,
        lobbyId: id,
      })
    })

    test('a lobby someone else stays in keeps its invites', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      lobbyService.leaveLobby({ client: joiner.client })

      expect(notificationService.clearAllMatching).not.toHaveBeenCalled()
    })
  })

  describe('bench', () => {
    /** Creates a 1v1 lobby with both slots taken and `otherHost` waiting on the bench. */
    async function createLobbyWithBench(region?: string) {
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      await joinLobby(joiner, id)
      await joinLobby(otherHost, id, region)
      return id
    }

    test('warms seated human regions only when a countdown begins', async () => {
      availableRegions = [region('us-east'), region('eu-west')]
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      await joinLobby(joiner, id, 'us-east')
      await joinLobby(otherHost, id, 'eu-west')

      // Creating and filling a lobby, including putting someone on its bench, must not hold a
      // relay warm. Only a seated human belongs to the game about to start.
      expect(warmRegionsMock).not.toHaveBeenCalled()

      lobbyService.startCountdown({ client: host.client, force: true })

      expect(warmRegionsMock).toHaveBeenCalledExactlyOnceWith([makeGameServerRegionId('us-east')])
    })

    test('a member leaving the bench leaves the lobby', async () => {
      const id = await createLobbyWithBench()
      fakeNydus.publish.mockClear()

      lobbyService.leaveLobby({ client: otherHost.client })

      expect(lobbyService.lobbies.get(id)!.bench).toHaveLength(0)
      expect(lobbyService.lobbyClients.has(otherHost.client)).toBe(false)
      expect(lobbyService.getLobbyState({ lobbyId: id }).lobbyState).toBe('exists')
      // Someone waiting for a seat holds no slot, so no leave/kick/ban is published for them: this
      // is the only event that tells their own client it is out of the lobby.
      expect(diffEvents(id)).toContainEqual({
        type: 'benchRemove',
        userId: OTHER_HOST_USER.id,
        reason: 'left',
      })
      expect(
        fakeNydus.publish.mock.calls.some(
          ([path, data]) => path === `/lobbies/${id}/${OTHER_HOST_USER.id}` && data?.lobby === null,
        ),
      ).toBe(true)
    })

    test('closing a computer slot that dissolves its team seats waiting members', async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TeamMelee,
        gameSubType: 2,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
      let lobby = lobbyService.lobbies.get(id)!
      lobbyService.addComputer({ client: host.client, slotId: lobby.teams[1].slots[0].id })
      await joinLobby(joiner, id)
      await joinLobby(otherHost, id)
      await joinLobby(lister, id)

      // Both teams full, so the next join waits on the bench
      const extra = connectExtra(100)
      await joinLobby(extra, id)
      expect(lobbyService.lobbies.get(id)!.bench).toHaveLength(1)

      // Closing one computer slot removes the whole computer team, leaving the rest of its slots
      // open - open seats that must go to whoever was waiting
      lobby = lobbyService.lobbies.get(id)!
      lobbyService.closeSlot({ client: host.client, slotId: lobby.teams[1].slots[0].id })

      const updated = lobbyService.lobbies.get(id)!
      expect(updated.bench).toHaveLength(0)
      expect(findSlotByUserId(updated, makeSbUserId(100))[2]!.type).toBe('human')
    })

    test('a member leaving the bench does not cancel a countdown in progress', async () => {
      const id = await createLobbyWithBench()

      lobbyService.startCountdown({ client: host.client, force: true })
      fakeNydus.publish.mockClear()

      // The benched member holds no slot in the starting game, so their leave changes nothing
      // about it
      lobbyService.leaveLobby({ client: otherHost.client })

      expect(lobbyService.lobbies.get(id)!.bench).toHaveLength(0)
      expect(lobbyPublishes(id).some(data => data?.type === 'cancelCountdown')).toBe(false)
    })

    test('a failed load still cancels after a bench member left during it', async () => {
      const id = await createLobbyWithBench()

      let failLoad: (err: Error) => void
      loadGameMock.mockImplementationOnce(async (request: GameLoadRequest) => {
        loadGameRequests.push(request)
        return await new Promise((_resolve, reject) => {
          failLoad = reject
        })
      })

      await runCountdown(host)
      expect(loadGameRequests).toHaveLength(1)

      // The stored lobby gets updated by this mid-load, and the load failure must still find it
      lobbyService.leaveLobby({ client: otherHost.client })
      fakeNydus.publish.mockClear()

      failLoad!(new Error('load exploded'))
      await vi.waitFor(() => {
        expect(lobbyPublishes(id).some(data => data?.type === 'cancelLoading')).toBe(true)
      })

      // The lobby is gathering again rather than wedged in its loading state
      expect(lobbyService.getLobbyState({ lobbyId: id }).lobbyState).toBe('exists')
    })

    test('a member who joined during a failed load is seated once it gathers again', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      let failLoad: (err: Error) => void
      loadGameMock.mockImplementationOnce(async (request: GameLoadRequest) => {
        loadGameRequests.push(request)
        return await new Promise((_resolve, reject) => {
          failLoad = reject
        })
      })

      await runCountdown(host)
      expect(loadGameRequests).toHaveLength(1)

      await joinLobby(otherHost, id)
      expect(lobbyService.lobbies.get(id)!.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])

      failLoad!(new Error('load exploded'))
      await vi.waitFor(() => {
        expect(lobbyPublishes(id).some(data => data?.type === 'cancelLoading')).toBe(true)
      })

      // The seats the abandoned game was holding are the lobby's again, so nobody is left waiting
      // behind an open one.
      await vi.waitFor(() => {
        expect(lobbyService.lobbies.get(id)!.bench).toEqual([])
      })
      expect(findSlotByUserId(lobbyService.lobbies.get(id)!, OTHER_HOST_USER.id)[2]).toBeDefined()
    })

    test('a game start does not release a bench member who already left for another lobby', async () => {
      const id = await createLobbyWithBench()

      let finishLoad: () => void
      loadGameMock.mockImplementationOnce(async (request: GameLoadRequest) => {
        loadGameRequests.push(request)
        await new Promise<void>(resolve => {
          finishLoad = resolve
        })
        return Result.ok({ gameId: 'test-game-id' })
      })

      await runCountdown(host)

      // The bench member moves on to a lobby of their own while the first one is loading
      lobbyService.leaveLobby({ client: otherHost.client })
      const { id: otherId } = await lobbyService.createLobby({
        name: 'Moved on',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.Melee,
        visibility: 'listed',
        user: otherHost.user,
        client: otherHost.client,
      })

      finishLoad!()
      await vi.waitFor(() => {
        expect(lobbyService.runStates.has(id)).toBe(true)
      })

      // The first lobby's start must not have released their registration in the new activity.
      // Joining their own lobby is a no-op success, so the probe aims at the first lobby: with a
      // live registration elsewhere, that join has to be rejected.
      expect(lobbyService.lobbies.has(otherId)).toBe(true)
      await expect(joinLobby(otherHost, id)).rejects.toMatchObject({
        code: LobbyServiceErrorCode.JoinAlreadyInActivity,
      })
    })

    test('a member kicked from the bench is reported as kicked', async () => {
      const id = await createLobbyWithBench()

      // Someone waiting for a seat has no slot, so the host names them by their user id
      lobbyService.kickPlayer({ client: host.client, slotId: String(OTHER_HOST_USER.id) })

      expect(lobbyService.lobbies.get(id)!.bench).toHaveLength(0)
      expect(diffEvents(id)).toContainEqual({
        type: 'benchRemove',
        userId: OTHER_HOST_USER.id,
        reason: 'kicked',
      })
    })

    test('a member banned from the bench cannot rejoin', async () => {
      const id = await createLobbyWithBench()
      fakeNydus.publish.mockClear()

      // Someone waiting for a seat has no slot, so the host names them by their user id
      lobbyService.banPlayer({ client: host.client, slotId: String(OTHER_HOST_USER.id) })

      expect(lobbyService.lobbies.get(id)!.bench).toHaveLength(0)
      expect(diffEvents(id)).toContainEqual({
        type: 'benchRemove',
        userId: OTHER_HOST_USER.id,
        reason: 'banned',
      })
      await expect(joinLobby(otherHost, id)).rejects.toMatchObject({
        code: LobbyServiceErrorCode.Banned,
      })
    })

    test('a seat that frees up goes to the member who has been waiting longest', async () => {
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      await joinLobby(joiner, id)
      await joinLobby(otherHost, id)
      await joinLobby(lister, id)
      expect(lobbyService.lobbies.get(id)!.bench.map(b => b.userId)).toEqual([
        OTHER_HOST_USER.id,
        LISTER_USER.id,
      ])

      const [, , joinerSlot] = findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)
      lobbyService.kickPlayer({ client: host.client, slotId: joinerSlot!.id })

      const lobby = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(lobby, OTHER_HOST_USER.id)[2]).toBeDefined()
      expect(lobby.bench.map(b => b.userId)).toEqual([LISTER_USER.id])
      // An absent reason is what says they were seated rather than removed from the lobby; the
      // accompanying slot events describe the seat they got.
      expect(diffEvents(id)).toContainEqual({
        type: 'benchRemove',
        userId: OTHER_HOST_USER.id,
        reason: undefined,
      })
    })

    test('opening a slot seats a waiting member', async () => {
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      await joinLobby(joiner, id)
      const [, , joinerSlot] = findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)
      // Closing the slot the joiner is in removes them without letting anyone else have it
      lobbyService.closeSlot({ client: host.client, slotId: joinerSlot!.id })
      await joinLobby(otherHost, id)
      expect(lobbyService.lobbies.get(id)!.bench).toHaveLength(1)

      const closedSlot = lobbyService.lobbies.get(id)!.teams[0].slots[1]
      expect(closedSlot.type).toBe('closed')
      lobbyService.openSlot({ client: host.client, slotId: closedSlot.id })

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.bench).toHaveLength(0)
      expect(findSlotByUserId(lobby, OTHER_HOST_USER.id)[2]!.type).toBe('human')
    })

    test('a player seat vacated by a move to the observer team seats a waiting member', async () => {
      const { id } = await createLobby(host, 'Obs lobby', 'listed', true, GameType.OneVsOne)
      await joinLobby(joiner, id)
      await joinLobby(otherHost, id)
      expect(lobbyService.lobbies.get(id)!.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])

      // Open an observer slot directly, since every service operation that opens one would have
      // seated the waiting member itself already
      let lobby = lobbyService.lobbies.get(id)!
      const [obsTeamIndex] = getObserverTeam(lobby)
      lobbyService.lobbies.set(id, openSlot(lobby, obsTeamIndex!, 0))

      lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)
      lobbyService.moveSlot({
        client: host.client,
        lobbyId: id,
        fromSlotId: joinerSlot!.id,
        toSlotId: lobby.teams[obsTeamIndex!].slots[0].id,
      })

      const updated = lobbyService.lobbies.get(id)!
      expect(updated.bench).toHaveLength(0)
      expect(findSlotByUserId(updated, JOINER_USER.id)[2]!.type).toBe('observer')
      expect(findSlotByUserId(updated, OTHER_HOST_USER.id)[2]!.type).toBe('human')
    })

    test('a player seat vacated by a move onto a closed slot seats a waiting member', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      const lobby = lobbyService.lobbies.get(id)!
      const [joinerTeamIndex, joinerSlotIndex] = findSlotByUserId(lobby, JOINER_USER.id)
      // Close every slot beyond the two seated players, leaving no room for a further join
      for (const slotId of lobby.teams[0].slots.slice(2).map(s => s.id)) {
        lobbyService.closeSlot({ client: host.client, slotId })
      }
      await joinLobby(otherHost, id)
      expect(lobbyService.lobbies.get(id)!.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])

      const beforeMove = lobbyService.lobbies.get(id)!
      const closedSlot = beforeMove.teams[0].slots[2]
      lobbyService.moveSlot({
        client: host.client,
        lobbyId: id,
        fromSlotId: beforeMove.teams[joinerTeamIndex!].slots[joinerSlotIndex!].id,
        toSlotId: closedSlot.id,
      })

      const updated = lobbyService.lobbies.get(id)!
      expect(updated.bench).toHaveLength(0)
      expect(updated.teams[0].slots[2].userId).toBe(JOINER_USER.id)
      expect(updated.teams[joinerTeamIndex!].slots[joinerSlotIndex!].userId).toBe(
        OTHER_HOST_USER.id,
      )
    })

    test('an observer slot vacated by making its occupant a player is left for a joiner', async () => {
      const { id } = await createLobby(host, 'Obs lobby', 'listed', true, GameType.OneVsOne)
      await joinLobby(joiner, id)

      // The joiner observes, and the player seat they left behind is closed
      let lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)
      lobbyService.makeObserver({ client: host.client, slotId: joinerSlot!.id })
      lobby = lobbyService.lobbies.get(id)!
      const openSlot = lobby.teams[0].slots.find(slot => slot.type === 'open')!
      lobbyService.closeSlot({ client: host.client, slotId: openSlot.id })

      // With every slot occupied or closed, the next join waits on the bench
      await joinLobby(otherHost, id)
      expect(lobbyService.lobbies.get(id)!.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])

      // Making the observer a player sends them to the closed player slot
      lobby = lobbyService.lobbies.get(id)!
      const [obsTeamIndex, obsTeam] = getObserverTeam(lobby)
      const obsSlot = obsTeam!.slots.find(slot => slot.type === 'observer')!
      lobbyService.removeObserver({ client: host.client, slotId: obsSlot.id })

      const updated = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(updated, JOINER_USER.id)[2]!.type).toBe('human')
      // The bench queues for a seat in the game, so the observer slot that opened up stays open for
      // whoever wants to watch rather than going to the member waiting to play
      expect(updated.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])
      expect(updated.teams[obsTeamIndex!].slots[0].type).toBe('open')
    })

    test('an observer slot the host opens goes to the next joiner, not to the bench', async () => {
      const { id } = await createLobby(host, 'Obs lobby', 'listed', true, GameType.OneVsOne)
      await joinLobby(joiner, id)
      // Both player slots are taken, so the next join waits for one
      await joinLobby(otherHost, id)
      expect(lobbyService.lobbies.get(id)!.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])

      const [obsTeamIndex, obsTeam] = getObserverTeam(lobbyService.lobbies.get(id)!)
      lobbyService.openSlot({ client: host.client, slotId: obsTeam!.slots[0].id })

      // Opening a slot to watch from is an invitation to spectators, not a seat to play in
      let lobby = lobbyService.lobbies.get(id)!
      expect(lobby.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])
      expect(lobby.teams[obsTeamIndex!].slots[0].type).toBe('open')

      const spectator = connectExtra(100)
      await joinLobby(spectator, id)

      lobby = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(lobby, makeSbUserId(100))[2]!.type).toBe('observer')
      expect(lobby.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])
    })

    test('a waiting member can take an open observer slot themselves', async () => {
      const { id } = await createLobby(host, 'Obs lobby', 'listed', true, GameType.OneVsOne)
      await joinLobby(joiner, id)
      await joinLobby(otherHost, id)
      expect(lobbyService.lobbies.get(id)!.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])

      const [obsTeamIndex, obsTeam] = getObserverTeam(lobbyService.lobbies.get(id)!)
      lobbyService.openSlot({ client: host.client, slotId: obsTeam!.slots[0].id })

      // Nobody is put in an observer slot for waiting, but a waiting member who would rather watch
      // than keep waiting can still pick one
      const openObsSlot = lobbyService.lobbies.get(id)!.teams[obsTeamIndex!].slots[0]
      lobbyService.changeSlot({ client: otherHost.client, slotId: openObsSlot.id })

      const updated = lobbyService.lobbies.get(id)!
      expect(updated.bench).toHaveLength(0)
      expect(findSlotByUserId(updated, OTHER_HOST_USER.id)[2]!.type).toBe('observer')
    })

    test('a waiting member takes an observer slot when it is the only one left in the lobby', async () => {
      const { id } = await createLobby(host, 'Obs lobby', 'listed', true, GameType.OneVsOne)

      // The host watches rather than plays, and takes every player slot out of the lobby
      let lobby = lobbyService.lobbies.get(id)!
      lobbyService.makeObserver({ client: host.client, slotId: lobby.host.id })
      lobby = lobbyService.lobbies.get(id)!
      for (const slot of lobby.teams[0].slots) {
        lobbyService.closeSlot({ client: host.client, slotId: slot.id })
      }

      // With nothing left to join, the next arrival waits
      await joinLobby(joiner, id)
      expect(lobbyService.lobbies.get(id)!.bench.map(b => b.userId)).toEqual([JOINER_USER.id])

      lobbyService.leaveLobby({ client: host.client })

      // The slot the host vacated is the only one anyone can hold, and a lobby with people still
      // waiting in it is never left with nobody seated and no host
      const updated = lobbyService.lobbies.get(id)!
      expect(updated.bench).toHaveLength(0)
      const [obsTeamIndex] = getObserverTeam(updated)
      const seated = updated.teams[obsTeamIndex!].slots[0]
      expect(seated.type).toBe('observer')
      expect(seated.userId).toBe(JOINER_USER.id)
      expect(updated.host.id).toBe(seated.id)
    })

    test('the lobby is handed to a waiting member when its last player leaves', async () => {
      const id = await createLobbyWithBench()
      const listerSlot = findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)[2]
      lobbyService.kickPlayer({ client: host.client, slotId: listerSlot!.id })
      // The kicked player's seat went to the member who was waiting for one
      expect(lobbyService.lobbies.get(id)!.bench).toHaveLength(0)

      lobbyService.leaveLobby({ client: host.client })

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.host.userId).toBe(OTHER_HOST_USER.id)
    })

    test('a member taking a seat themselves keeps what they were waiting with', async () => {
      const id = await createLobbyWithBench('us-east')
      const benched = lobbyService.lobbies.get(id)!.bench[0]
      // Free a slot without seating anyone in it, which is a state the automatic seating of
      // waiting members otherwise doesn't leave the lobby in
      const lobby = lobbyService.lobbies.get(id)!
      const [teamIndex, slotIndex, joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)
      lobbyService.lobbies.set(id, removePlayer(lobby, teamIndex!, slotIndex!, joinerSlot!)!)
      const openSlotId = lobbyService.lobbies.get(id)!.teams[0].slots[slotIndex!].id

      lobbyService.changeSlot({ client: otherHost.client, slotId: openSlotId })

      const updated = lobbyService.lobbies.get(id)!
      expect(updated.bench).toHaveLength(0)
      const seated = findSlotByUserId(updated, OTHER_HOST_USER.id)[2]!
      expect(seated.type).toBe('human')
      expect(seated.region).toBe(makeGameServerRegionId('us-east'))
      expect(seated.joinedAt).toBe(benched.joinedAt)
    })

    test('a waiting member cannot act as the host', async () => {
      const id = await createLobbyWithBench()
      const openSlot = lobbyService.lobbies.get(id)!.teams[0].slots[0]

      expect(() =>
        lobbyService.kickPlayer({ client: otherHost.client, slotId: openSlot.id }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.NotHost }))
    })
  })

  describe('updateSettings', () => {
    test('only the host can change the settings', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      await expect(
        lobbyService.updateSettings({ client: joiner.client, lobbyId: id, useLegacyLimits: true }),
      ).rejects.toMatchObject({ code: LobbyServiceErrorCode.NotHost })
    })

    test('the settings cannot be changed once the lobby is counting down', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      lobbyService.startCountdown({ client: host.client, force: true })

      await expect(
        lobbyService.updateSettings({ client: host.client, lobbyId: id, useLegacyLimits: true }),
      ).rejects.toMatchObject({ code: LobbyServiceErrorCode.CountingDown })
    })

    test('a race cannot be changed once the lobby is counting down', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      const [, , hostSlot] = findSlotByUserId(lobbyService.lobbies.get(id)!, HOST_USER.id)

      lobbyService.startCountdown({ client: host.client, force: true })

      // The countdown has already handed the races it found to the game's configuration.
      expect(() =>
        lobbyService.setRace({ client: host.client, slotId: hostSlot!.id, race: 'z' }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.CountingDown }))
    })

    test('turning the alliance lock on is announced as a settings change', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, lockedAlliances: true })

      expect(lobbyService.lobbies.get(id)!.lockedAlliances).toBe(true)
      expect(lobbyPublishes(id)).toEqual([
        {
          type: 'settingsChange',
          changedSettings: ['lockedAlliances'],
          lobby: lobbyService.lobbies.get(id),
        },
      ])
    })

    test('turning off StarCraft-compatible replays publishes it as the changed setting', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      expect(lobbyService.lobbies.get(id)!.starcraftCompatibleReplays).toBe(true)
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        starcraftCompatibleReplays: false,
      })

      expect(lobbyService.lobbies.get(id)!.starcraftCompatibleReplays).toBe(false)
      expect(lobbyPublishes(id)).toEqual([
        {
          type: 'settingsChange',
          changedSettings: ['starcraftCompatibleReplays'],
          lobby: lobbyService.lobbies.get(id),
        },
      ])
      expect(listPublishes()).toEqual([
        {
          action: 'update',
          payload: expect.objectContaining({ starcraftCompatibleReplays: false }),
        },
      ])
    })

    test('a change publishes the new lobby along with what the host changed', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, useLegacyLimits: true })

      expect(lobbyService.lobbies.get(id)!.useLegacyLimits).toBe(true)
      expect(lobbyPublishes(id)).toEqual([
        {
          type: 'settingsChange',
          changedSettings: ['useLegacyLimits'],
          lobby: lobbyService.lobbies.get(id),
        },
      ])
      // The list shows the lobby's map and game type, so it has to be told about the change too
      expect(listPublishes()).toEqual([
        { action: 'update', payload: expect.objectContaining({ name: 'Listed lobby' }) },
      ])
    })

    test('a change to a smaller map benches the players it leaves over', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      await joinLobby(otherHost, id)
      asMockedFunction(getMapInfos).mockResolvedValue([TWO_SLOT_MAP])
      asMockedFunction(reparseMapsAsNeeded).mockResolvedValue([TWO_SLOT_MAP])
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, map: TWO_SLOT_MAP.id })

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.map!.id).toBe(TWO_SLOT_MAP.id)
      expect(lobby.teams[0].slots).toHaveLength(2)
      expect(lobby.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])
      const published = lobbyPublishes(id)
      expect(published).toHaveLength(1)
      expect(published[0].type).toBe('settingsChange')
      expect(published[0].changedSettings).toEqual(['map'])
      expect(published[0].lobby.bench).toEqual(lobby.bench)
    })

    test('a change reaches the people previewing the lobby with its new seats', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      asMockedFunction(getMapInfos).mockResolvedValue([TWO_SLOT_MAP])
      asMockedFunction(reparseMapsAsNeeded).mockResolvedValue([TWO_SLOT_MAP])
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, map: TWO_SLOT_MAP.id })

      // A preview is a seat-by-seat picture of the lobby, and a settings change can rearrange every
      // one of them
      const previews = previewPublishes(id)
      expect(previews).toHaveLength(1)
      expect(previews[0].payload.teams).toHaveLength(1)
      expect(previews[0].payload.teams[0].slots).toEqual([
        { type: 'human', userId: HOST_USER.id, race: 'r' },
        { type: 'human', userId: JOINER_USER.id, race: 'r' },
      ])
    })

    test('a change to a game type the map cannot support is rejected', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')

      // Big Game Hunters has no UMS forces to take its settings from
      await expect(
        lobbyService.updateSettings({
          client: host.client,
          lobbyId: id,
          gameType: GameType.UseMapSettings,
        }),
      ).rejects.toMatchObject({ code: LobbyServiceErrorCode.InvalidGameType })
    })

    test('a change to a sub-type the game type cannot support is rejected', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')

      await expect(
        lobbyService.updateSettings({
          client: host.client,
          lobbyId: id,
          gameType: GameType.TeamMelee,
          gameSubType: 7,
        }),
      ).rejects.toMatchObject({ code: LobbyServiceErrorCode.InvalidGameSubType })
    })

    test("a change to a sub-type beyond the new map's slots is rejected", async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      asMockedFunction(getMapInfos).mockResolvedValue([TWO_SLOT_MAP])
      asMockedFunction(reparseMapsAsNeeded).mockResolvedValue([TWO_SLOT_MAP])

      // The sub-type is validated against the map's own slot count (not team melee's fixed 8
      // total), the same way creating this lobby would be
      await expect(
        lobbyService.updateSettings({
          client: host.client,
          lobbyId: id,
          map: TWO_SLOT_MAP.id,
          gameType: GameType.TeamMelee,
          gameSubType: 3,
        }),
      ).rejects.toMatchObject({ code: LobbyServiceErrorCode.InvalidGameSubType })
    })

    test('a change that alters nothing is not applied or announced', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        useLegacyLimits: false,
        allowObservers: false,
      })

      expect(lobbyPublishes(id)).toEqual([])
      expect(listPublishes()).toEqual([])
    })

    test('only the host can rename the lobby', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      await expect(
        lobbyService.updateSettings({ client: joiner.client, lobbyId: id, name: 'Renamed lobby' }),
      ).rejects.toMatchObject({ code: LobbyServiceErrorCode.NotHost })
    })

    test('renaming alone publishes the new name without touching any seat', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      const before = lobbyService.lobbies.get(id)!
      const slotIds = before.teams.flatMap(team => team.slots.map(slot => slot.id))
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, name: 'Renamed lobby' })

      const after = lobbyService.lobbies.get(id)!
      expect(after.name).toBe('Renamed lobby')
      // A rename carries no slot layout, so reconciliation must never run for one: the teams stay
      // the exact same slots, in the exact same order, with the exact same ids.
      expect(after.teams.flatMap(team => team.slots.map(slot => slot.id))).toEqual(slotIds)
      expect(after.teams).toEqual(before.teams)
      expect(after.bench).toEqual(before.bench)
      expect(lobbyPublishes(id)).toEqual([
        {
          type: 'settingsChange',
          changedSettings: ['name'],
          lobby: after,
        },
      ])
      // The list shows the lobby's name, so it has to be told about the change too
      expect(listPublishes()).toEqual([
        { action: 'update', payload: expect.objectContaining({ name: 'Renamed lobby' }) },
      ])
    })

    test("renaming tells the members' friends the new name", async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TeamMelee,
        gameSubType: 2,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
      const lobby = lobbyService.lobbies.get(id)!
      lobbyService.addComputer({ client: host.client, slotId: lobby.teams[1].slots[0].id })
      await joinLobby(joiner, id)
      await joinLobby(otherHost, id)
      await joinLobby(lister, id)
      // Both teams are full, so this member waits on the bench
      const benched = connectExtra(100)
      await joinLobby(benched, id)
      expect(lobbyService.lobbies.get(id)!.bench).toHaveLength(1)
      // A member whose game is still running stays in it
      activityStatusService.setInGame(LISTER_USER.id, 'test-game-id', lister.client)
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, name: 'Renamed lobby' })

      const renamed = { id, name: 'Renamed lobby' }
      for (const userId of [HOST_USER.id, JOINER_USER.id, OTHER_HOST_USER.id, makeSbUserId(100)]) {
        expect(fakeNydus.publish).toHaveBeenCalledWith(getFriendActivityStatusPath(userId), {
          userId,
          status: FriendActivityStatus.InLobby,
          lobby: renamed,
        })
      }
      expect(fakeNydus.publish).not.toHaveBeenCalledWith(
        getFriendActivityStatusPath(LISTER_USER.id),
        expect.anything(),
      )
      expect(activityStatusService.getStatus(LISTER_USER.id)).toBe(FriendActivityStatus.InGame)

      // Once back in the lobby, the in-game member is announced under the new name
      activityStatusService.clearInGame(LISTER_USER.id, 'test-game-id')
      activityRegistry.reapplyStatus(LISTER_USER.id)
      expect(activityStatusService.getStatusEvent(LISTER_USER.id)).toEqual({
        userId: LISTER_USER.id,
        status: FriendActivityStatus.InLobby,
        lobby: renamed,
      })
    })

    test('a rename combined with another setting reports both as changed', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        name: 'Renamed lobby',
        useLegacyLimits: true,
      })

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.name).toBe('Renamed lobby')
      expect(lobby.useLegacyLimits).toBe(true)
      expect(lobbyPublishes(id)).toEqual([
        {
          type: 'settingsChange',
          changedSettings: ['name', 'useLegacyLimits'],
          lobby,
        },
      ])
    })

    test('naming the current name verbatim changes nothing', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, name: 'Listed lobby' })

      expect(lobbyPublishes(id)).toEqual([])
      expect(listPublishes()).toEqual([])
    })
  })

  describe('map queue', () => {
    /** Makes map lookups find exactly the maps asked for, out of `maps`. */
    function mockMaps(...maps: MapInfo[]) {
      asMockedFunction(getMapInfos).mockImplementation(async ids =>
        maps.filter(map => ids.includes(map.id)),
      )
      asMockedFunction(reparseMapsAsNeeded).mockImplementation(async found => [...found])
    }

    /** Ends the lobby's game for everyone, regrouping it. */
    function endGame() {
      gameLifecycleEvents.emit('gameEnded', { gameId: 'test-game-id' })
    }

    /** Creates a UMS lobby on `UMS_MAP` with `host` and `joiner` in it. */
    async function createUmsLobby() {
      const { id } = await lobbyService.createLobby({
        name: 'UMS lobby',
        map: UMS_MAP.id,
        gameType: GameType.UseMapSettings,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
      await joinLobby(joiner, id)
      return id
    }

    test('queueing maps leaves every seat and ready mark alone', async () => {
      mockMaps(BIG_GAME_HUNTERS, TWO_SLOT_MAP)
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      lobbyService.setReady({ client: joiner.client, lobbyId: id, isReady: true })
      const before = lobbyService.lobbies.get(id)!
      fakeNydus.publish.mockClear()

      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        mapQueue: [TWO_SLOT_MAP.id, BIG_GAME_HUNTERS.id],
      })

      const after = lobbyService.lobbies.get(id)!
      expect(after.mapQueue.map(map => map.id)).toEqual([TWO_SLOT_MAP.id, BIG_GAME_HUNTERS.id])
      expect(after.map!.id).toBe(BIG_GAME_HUNTERS.id)
      expect(after.teams).toEqual(before.teams)
      expect([...lobbyService.readyUsers.get(id)!]).toEqual([JOINER_USER.id])
      expect(lobbyPublishes(id)).toEqual([
        { type: 'settingsChange', changedSettings: ['mapQueue'], lobby: after },
      ])
      // Neither the list nor a preview shows what the lobby plays after its next game
      expect(listPublishes()).toEqual([])
      expect(previewPublishes(id)).toEqual([])
    })

    test('a map can be queued more than once, in the order given', async () => {
      mockMaps(BIG_GAME_HUNTERS, TWO_SLOT_MAP)
      const { id } = await createLobby(host, 'Listed lobby', 'listed')

      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        mapQueue: [TWO_SLOT_MAP.id, BIG_GAME_HUNTERS.id, TWO_SLOT_MAP.id],
      })

      expect(lobbyService.lobbies.get(id)!.mapQueue.map(map => map.id)).toEqual([
        TWO_SLOT_MAP.id,
        BIG_GAME_HUNTERS.id,
        TWO_SLOT_MAP.id,
      ])
    })

    test('queueing a map that does not exist is rejected', async () => {
      mockMaps(BIG_GAME_HUNTERS)
      const { id } = await createLobby(host, 'Listed lobby', 'listed')

      await expect(
        lobbyService.updateSettings({
          client: host.client,
          lobbyId: id,
          mapQueue: [BIG_GAME_HUNTERS.id, makeSbMapId('no-such-map')],
        }),
      ).rejects.toMatchObject({ code: LobbyServiceErrorCode.InvalidMap })
      expect(lobbyService.lobbies.get(id)!.mapQueue).toEqual([])
    })

    test('only the host can queue maps', async () => {
      mockMaps(BIG_GAME_HUNTERS)
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      await expect(
        lobbyService.updateSettings({
          client: joiner.client,
          lobbyId: id,
          mapQueue: [BIG_GAME_HUNTERS.id],
        }),
      ).rejects.toMatchObject({ code: LobbyServiceErrorCode.NotHost })
    })

    test('an empty list clears the queue', async () => {
      mockMaps(BIG_GAME_HUNTERS, TWO_SLOT_MAP)
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        mapQueue: [TWO_SLOT_MAP.id],
      })

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, mapQueue: [] })

      expect(lobbyService.lobbies.get(id)!.mapQueue).toEqual([])
    })

    test('a regrouping lobby moves on to the next queued map', async () => {
      mockMaps(BIG_GAME_HUNTERS, TWO_SLOT_MAP)
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        mapQueue: [TWO_SLOT_MAP.id, BIG_GAME_HUNTERS.id],
      })
      await runCountdown(host)
      fakeNydus.publish.mockClear()

      endGame()

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.map!.id).toBe(TWO_SLOT_MAP.id)
      // The queued Big Game Hunters entry stays, and the Big Game Hunters just played joins it
      expect(lobby.mapQueue.map(map => map.id)).toEqual([BIG_GAME_HUNTERS.id, BIG_GAME_HUNTERS.id])
      expect(lobby.teams[0].slots).toHaveLength(2)
      // The finished game is recorded on the map it was actually played on
      expect(lobbyPublishes(id)).toEqual([
        {
          type: 'regroup',
          game: expect.objectContaining({ gameId: 'test-game-id', mapId: BIG_GAME_HUNTERS.id }),
        },
        { type: 'mapQueueAdvance', skippedMapIds: [], lobby },
      ])
      expect(listPublishes().at(-1)).toEqual({
        action: 'update',
        payload: expect.objectContaining({
          lifecycle: 'gathering',
          map: expect.objectContaining({ id: TWO_SLOT_MAP.id }),
        }),
      })
      expect(previewPublishes(id).at(-1)!.payload.map.id).toBe(TWO_SLOT_MAP.id)
    })

    test('a regrouping lobby with nothing queued keeps its map', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      const before = lobbyService.lobbies.get(id)!
      await runCountdown(host)
      fakeNydus.publish.mockClear()

      endGame()

      expect(lobbyService.lobbies.get(id)).toEqual(before)
      expect(lobbyPublishes(id).map(event => event.type)).toEqual(['regroup'])
    })

    test('a queued map the lobby cannot be played on is skipped', async () => {
      mockMaps(UMS_MAP, BIG_GAME_HUNTERS)
      const id = await createUmsLobby()
      // Big Game Hunters has no UMS forces for a UMS lobby to take its settings from
      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        mapQueue: [BIG_GAME_HUNTERS.id, UMS_MAP.id, BIG_GAME_HUNTERS.id],
      })
      await runCountdown(host)
      fakeNydus.publish.mockClear()

      endGame()

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.gameType).toBe(GameType.UseMapSettings)
      expect(lobby.map!.id).toBe(UMS_MAP.id)
      // The skipped map is dropped, and the UMS map just played goes to the back
      expect(lobby.mapQueue.map(map => map.id)).toEqual([BIG_GAME_HUNTERS.id, UMS_MAP.id])
      expect(lobbyPublishes(id).at(-1)).toEqual({
        type: 'mapQueueAdvance',
        skippedMapIds: [BIG_GAME_HUNTERS.id],
        lobby,
      })
    })

    test('a queue loops back to the first map after every queued map has been played', async () => {
      mockMaps(BIG_GAME_HUNTERS, TWO_SLOT_MAP)
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        mapQueue: [TWO_SLOT_MAP.id],
      })

      await runCountdown(host)
      endGame()

      let lobby = lobbyService.lobbies.get(id)!
      expect(lobby.map!.id).toBe(TWO_SLOT_MAP.id)
      expect(lobby.mapQueue.map(map => map.id)).toEqual([BIG_GAME_HUNTERS.id])

      await runCountdown(host)
      endGame()

      lobby = lobbyService.lobbies.get(id)!
      expect(lobby.map!.id).toBe(BIG_GAME_HUNTERS.id)
      expect(lobby.mapQueue.map(map => map.id)).toEqual([TWO_SLOT_MAP.id])
    })

    test('a full queue is still full after the lobby moves on', async () => {
      mockMaps(BIG_GAME_HUNTERS, TWO_SLOT_MAP)
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        mapQueue: Array.from({ length: MAX_MAP_QUEUE }, () => TWO_SLOT_MAP.id),
      })
      await runCountdown(host)

      endGame()

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.mapQueue).toHaveLength(MAX_MAP_QUEUE)
      expect(lobby.mapQueue.at(-1)!.id).toBe(BIG_GAME_HUNTERS.id)
    })

    test('a lobby keeps its map when none of the queued maps fit', async () => {
      mockMaps(UMS_MAP, BIG_GAME_HUNTERS)
      const id = await createUmsLobby()
      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        mapQueue: [BIG_GAME_HUNTERS.id],
      })
      const before = lobbyService.lobbies.get(id)!
      await runCountdown(host)

      endGame()

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.map!.id).toBe(UMS_MAP.id)
      expect(lobby.teams).toEqual(before.teams)
      expect(lobby.mapQueue).toEqual([])
      expect(lobbyPublishes(id).at(-1)).toEqual({
        type: 'mapQueueAdvance',
        skippedMapIds: [BIG_GAME_HUNTERS.id],
        lobby,
      })
    })

    test("a balanced team split stays balanced on the queued map's slot count", async () => {
      mockMaps(BIG_GAME_HUNTERS, TWO_SLOT_MAP)
      const { id } = await lobbyService.createLobby({
        name: 'Top vs bottom lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TopVsBottom,
        gameSubType: 4,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
      await joinLobby(joiner, id)
      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        mapQueue: [TWO_SLOT_MAP.id],
      })
      await runCountdown(host)

      endGame()

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.map!.id).toBe(TWO_SLOT_MAP.id)
      expect(lobby.gameSubType).toBe(1)
    })
  })

  describe('moveSlot', () => {
    test('the host can exchange two players in a lobby with no room to move', async () => {
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      await joinLobby(joiner, id)
      const lobby = lobbyService.lobbies.get(id)!
      const hostSlot = lobby.teams[0].slots[0]
      const joinerSlot = lobby.teams[0].slots[1]

      lobbyService.moveSlot({
        client: host.client,
        lobbyId: id,
        fromSlotId: hostSlot.id,
        toSlotId: joinerSlot.id,
      })

      const updated = lobbyService.lobbies.get(id)!
      expect(updated.teams[0].slots[0].userId).toBe(JOINER_USER.id)
      expect(updated.teams[0].slots[1].userId).toBe(HOST_USER.id)
      expect(updated.host.id).toBe(hostSlot.id)
    })

    test('the host can move a player into a free slot', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      const lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)

      lobbyService.moveSlot({
        client: host.client,
        lobbyId: id,
        fromSlotId: joinerSlot!.id,
        toSlotId: lobby.teams[0].slots[4].id,
      })

      const updated = lobbyService.lobbies.get(id)!
      expect(updated.teams[0].slots[4].userId).toBe(JOINER_USER.id)
      expect(updated.teams[0].slots[1].type).toBe('open')
    })

    test('the host can move a player onto a closed slot, opening it as part of the move', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      let lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)
      lobbyService.closeSlot({ client: host.client, slotId: lobby.teams[0].slots[4].id })
      lobby = lobbyService.lobbies.get(id)!
      const closedSlot = lobby.teams[0].slots[4]
      expect(closedSlot.type).toBe('closed')

      lobbyService.moveSlot({
        client: host.client,
        lobbyId: id,
        fromSlotId: joinerSlot!.id,
        toSlotId: closedSlot.id,
      })

      const updated = lobbyService.lobbies.get(id)!
      expect(updated.teams[0].slots[4].type).toBe('human')
      expect(updated.teams[0].slots[4].userId).toBe(JOINER_USER.id)
      expect(updated.teams[0].slots[1].type).toBe('open')
    })

    test('a controller handoff is published even for slots that stay in place', async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TeamMelee,
        gameSubType: 2,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
      await joinLobby(joiner, id)

      // Bring the joiner into the host's team (which empties the joiner's old team)
      let lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)
      const controlledSlot = lobby.teams[0].slots.find(slot => slot.type === 'controlledOpen')!
      lobbyService.moveSlot({
        client: host.client,
        lobbyId: id,
        fromSlotId: joinerSlot!.id,
        toSlotId: controlledSlot.id,
      })

      // The host leaves for the empty team, handing their team's controlled slots to the joiner.
      // The slots that outlive the move keep their ids (the host's own slot gets recreated).
      lobby = lobbyService.lobbies.get(id)!
      const joinerSlotId = findSlotByUserId(lobby, JOINER_USER.id)[2]!.id
      const keptControlledIds = lobby.teams[0].slots
        .filter(slot => slot.type === 'controlledOpen')
        .map(slot => slot.id)
      expect(keptControlledIds.length).toBeGreaterThan(0)
      fakeNydus.publish.mockClear()
      lobbyService.moveSlot({
        client: host.client,
        lobbyId: id,
        fromSlotId: lobby.host.id,
        toSlotId: lobby.teams[1].slots[0].id,
      })

      // The handoff changes nothing about a kept slot but its controller, and clients decide who
      // gets the race picker from it, so it must still be part of the published diff
      for (const slotId of keptControlledIds) {
        expect(diffEvents(id)).toContainEqual(
          expect.objectContaining({
            type: 'slotChange',
            player: expect.objectContaining({ id: slotId, controlledBy: joinerSlotId }),
          }),
        )
      }
    })

    test('moving a computer into a controlled slot is rejected', async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TeamMelee,
        gameSubType: 2,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
      let lobby = lobbyService.lobbies.get(id)!
      // Filling the empty second team with computers, the only way computers exist in team melee
      lobbyService.addComputer({ client: host.client, slotId: lobby.teams[1].slots[0].id })

      lobby = lobbyService.lobbies.get(id)!
      expect(lobby.teams[1].slots.every(slot => slot.type === 'computer')).toBe(true)
      const controlledSlot = lobby.teams[0].slots[1]
      expect(controlledSlot.type).toBe('controlledOpen')

      // A lone computer can't leave its team (removing one blanks the whole team), and a controlled
      // team only takes humans
      expect(() =>
        lobbyService.moveSlot({
          client: host.client,
          lobbyId: id,
          fromSlotId: lobby.teams[1].slots[0].id,
          toSlotId: controlledSlot.id,
        }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.InvalidSlotType }))

      // The computer team must not have been dissolved by the rejected move
      const after = lobbyService.lobbies.get(id)!
      expect(after.teams[1].slots.every(slot => slot.type === 'computer')).toBe(true)
    })

    test('the host can move a player onto a controlled slot the host closed', async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TeamMelee,
        gameSubType: 2,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
      let lobby = lobbyService.lobbies.get(id)!
      lobbyService.closeSlot({ client: host.client, slotId: lobby.teams[0].slots[1].id })
      lobby = lobbyService.lobbies.get(id)!
      const controlledClosedSlot = lobby.teams[0].slots[1]
      expect(controlledClosedSlot.type).toBe('controlledClosed')

      // The second team is still empty, so the joiner lands there rather than in the first team's
      // remaining controlled slot
      await joinLobby(joiner, id)
      lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)

      lobbyService.moveSlot({
        client: host.client,
        lobbyId: id,
        fromSlotId: joinerSlot!.id,
        toSlotId: controlledClosedSlot.id,
      })

      const updated = lobbyService.lobbies.get(id)!
      expect(updated.teams[0].slots[1].type).toBe('human')
      expect(updated.teams[0].slots[1].userId).toBe(JOINER_USER.id)
    })

    test('moving a computer onto a controlled slot the host closed is rejected', async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TeamMelee,
        gameSubType: 2,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
      let lobby = lobbyService.lobbies.get(id)!
      lobbyService.closeSlot({ client: host.client, slotId: lobby.teams[0].slots[1].id })
      lobby = lobbyService.lobbies.get(id)!
      const controlledClosedSlot = lobby.teams[0].slots[1]
      expect(controlledClosedSlot.type).toBe('controlledClosed')

      // Filling the empty second team with computers, the only way computers exist in team melee
      lobbyService.addComputer({ client: host.client, slotId: lobby.teams[1].slots[0].id })
      lobby = lobbyService.lobbies.get(id)!

      expect(() =>
        lobbyService.moveSlot({
          client: host.client,
          lobbyId: id,
          fromSlotId: lobby.teams[1].slots[0].id,
          toSlotId: controlledClosedSlot.id,
        }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.InvalidSlotType }))

      // The destination must still be closed, and the computer team intact
      const after = lobbyService.lobbies.get(id)!
      expect(after.teams[0].slots[1].type).toBe('controlledClosed')
      expect(after.teams[1].slots.every(slot => slot.type === 'computer')).toBe(true)
    })

    test('the host can move a player onto a closed observer slot, making them an observer', async () => {
      const { id } = await createLobby(host, 'Obs lobby', 'listed', true)
      await joinLobby(joiner, id)
      const lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)
      const [obsTeamIndex, obsTeam] = getObserverTeam(lobby)
      const obsSlot = obsTeam!.slots[0]
      expect(obsSlot.type).toBe('closed')

      lobbyService.moveSlot({
        client: host.client,
        lobbyId: id,
        fromSlotId: joinerSlot!.id,
        toSlotId: obsSlot.id,
      })

      const updated = lobbyService.lobbies.get(id)!
      expect(updated.teams[obsTeamIndex!].slots[0].type).toBe('observer')
      expect(updated.teams[obsTeamIndex!].slots[0].userId).toBe(JOINER_USER.id)
      expect(updated.teams[0].slots[1].type).toBe('open')
    })

    test('moving a computer onto a closed observer slot is rejected', async () => {
      const { id } = await createLobby(host, 'Obs lobby', 'listed', true)
      let lobby = lobbyService.lobbies.get(id)!
      lobbyService.addComputer({ client: host.client, slotId: lobby.teams[0].slots[1].id })

      lobby = lobbyService.lobbies.get(id)!
      const [, obsTeam] = getObserverTeam(lobby)
      const obsSlot = obsTeam!.slots[0]
      expect(obsSlot.type).toBe('closed')

      expect(() =>
        lobbyService.moveSlot({
          client: host.client,
          lobbyId: id,
          fromSlotId: lobby.teams[0].slots[1].id,
          toSlotId: obsSlot.id,
        }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.ComputerInObserverSlot }))
    })

    test('the host can move an observer into a controlled team', async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TeamMelee,
        gameSubType: 2,
        visibility: 'listed',
        allowObservers: true,
        user: host.user,
        client: host.client,
      })
      await joinLobby(joiner, id)
      let lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)
      lobbyService.makeObserver({ client: host.client, slotId: joinerSlot!.id })

      lobby = lobbyService.lobbies.get(id)!
      const [obsTeamIndex] = getObserverTeam(lobby)
      const [, , observerSlot] = findSlotByUserId(lobby, JOINER_USER.id)
      const controlledSlot = lobby.teams[0].slots[1]
      expect(controlledSlot.type).toBe('controlledOpen')

      // An observer is a person the team can be built around, exactly like the player they would be
      // if they picked this slot themselves
      lobbyService.moveSlot({
        client: host.client,
        lobbyId: id,
        fromSlotId: observerSlot!.id,
        toSlotId: controlledSlot.id,
      })

      const updated = lobbyService.lobbies.get(id)!
      expect(updated.teams[0].slots[1].type).toBe('human')
      expect(updated.teams[0].slots[1].userId).toBe(JOINER_USER.id)
      // The host is still the one controlling the team's remaining slots
      expect(updated.teams[0].slots.slice(2).every(s => s.controlledBy === updated.host.id)).toBe(
        true,
      )
      expect(updated.teams[obsTeamIndex!].slots.every(s => s.type !== 'observer')).toBe(true)
    })

    test('the host can swap an observer with a player of a controlled team', async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TeamMelee,
        gameSubType: 2,
        visibility: 'listed',
        allowObservers: true,
        user: host.user,
        client: host.client,
      })
      await joinLobby(joiner, id)
      let lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)
      lobbyService.makeObserver({ client: host.client, slotId: joinerSlot!.id })

      lobby = lobbyService.lobbies.get(id)!
      const [obsTeamIndex] = getObserverTeam(lobby)
      const [, , observerSlot] = findSlotByUserId(lobby, JOINER_USER.id)

      lobbyService.moveSlot({
        client: host.client,
        lobbyId: id,
        fromSlotId: observerSlot!.id,
        toSlotId: lobby.teams[0].slots[0].id,
      })

      const updated = lobbyService.lobbies.get(id)!
      const seated = updated.teams[0].slots[0]
      expect(seated.type).toBe('human')
      expect(seated.userId).toBe(JOINER_USER.id)
      expect(updated.teams[obsTeamIndex!].slots[0].type).toBe('observer')
      expect(updated.teams[obsTeamIndex!].slots[0].userId).toBe(HOST_USER.id)
      // Control of the team's slots follows the swap to whoever is sitting in it now
      expect(updated.teams[0].slots.slice(1).every(s => s.controlledBy === seated.id)).toBe(true)
    })

    test('swapping a computer with a player of a controlled team is rejected', async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TeamMelee,
        gameSubType: 2,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
      let lobby = lobbyService.lobbies.get(id)!
      // Filling the empty second team with computers, the only way computers exist in team melee
      lobbyService.addComputer({ client: host.client, slotId: lobby.teams[1].slots[0].id })
      lobby = lobbyService.lobbies.get(id)!

      expect(() =>
        lobbyService.moveSlot({
          client: host.client,
          lobbyId: id,
          fromSlotId: lobby.teams[1].slots[0].id,
          toSlotId: lobby.teams[0].slots[0].id,
        }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.InvalidSlotType }))
    })

    test('only the host can move slots around', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      const lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)

      expect(() =>
        lobbyService.moveSlot({
          client: joiner.client,
          lobbyId: id,
          fromSlotId: joinerSlot!.id,
          toSlotId: lobby.teams[0].slots[4].id,
        }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.NotHost }))
    })
  })

  describe('lobby id assertion', () => {
    test('an operation naming a different lobby than the client is in is rejected', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      const lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)

      expect(() =>
        lobbyService.kickPlayer({
          client: host.client,
          lobbyId: 'some-other-lobby' as SbLobbyId,
          slotId: joinerSlot!.id,
        }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.NotInLobby }))

      // The operation must not have gone through against the lobby the client is actually in.
      expect(findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)[2]).toBeDefined()
    })

    test('leaving binds to the requesting client, not the last active one', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      // Another signed-in client of the same user that is in no lobby, e.g. a stale tab.
      const secondClient = connect(HOST_USER, 'SECOND_HOST_CLIENT')

      expect(() => lobbyService.leaveLobby({ client: secondClient.client, lobbyId: id })).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.NotInLobby }),
      )

      // The client that is actually seated must not have been removed.
      expect(findSlotByUserId(lobbyService.lobbies.get(id)!, HOST_USER.id)[2]).toBeDefined()
    })

    test('an operation naming the lobby the client is in is allowed', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      const lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)

      lobbyService.kickPlayer({
        client: host.client,
        lobbyId: id,
        slotId: joinerSlot!.id,
      })

      expect(findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)[2]).toBeUndefined()
    })
  })

  describe('closeSlot', () => {
    test("closing the last seated member's slot is rejected", async () => {
      const { id } = await createLobby(host, 'Solo lobby', 'listed')

      // Removing the last seated member by closing their slot would either close the lobby out
      // from under the host or, with members on the bench, strand it with nobody seated
      expect(() =>
        lobbyService.closeSlot({
          client: host.client,
          slotId: lobbyService.lobbies.get(id)!.host.id,
        }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.InvalidSlotOperation }))
      expect(lobbyService.lobbies.get(id)).toBeDefined()
    })

    test('closing an occupied observer slot kicks the occupant and leaves the slot closed', async () => {
      const { id } = await createLobby(host, 'Obs lobby', 'listed', true)
      await joinLobby(joiner, id)

      let lobby = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)
      lobbyService.makeObserver({ client: host.client, slotId: joinerSlot!.id })

      lobby = lobbyService.lobbies.get(id)!
      const [obsTeamIndex, obsTeam] = getObserverTeam(lobby)
      const obsSlot = obsTeam!.slots[0]
      expect(obsSlot.type).toBe('observer')

      // Closing an occupied slot kicks the occupant and then closes whatever their removal left
      // behind, in one request
      lobbyService.closeSlot({ client: host.client, slotId: obsSlot.id })

      lobby = lobbyService.lobbies.get(id)!
      expect(lobby.teams[obsTeamIndex!].slots[0].type).toBe('closed')
      expect(findSlotByUserId(lobby, JOINER_USER.id)[2]).toBeUndefined()
    })

    test('closing an occupied slot does not hand it to a member waiting for a seat', async () => {
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      await joinLobby(joiner, id)
      // Every seat is taken, so this join waits
      await joinLobby(otherHost, id)
      expect(lobbyService.lobbies.get(id)!.bench).toHaveLength(1)

      const [, , joinerSlot] = findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)
      // The point of the request is to take the slot out of the lobby, so the seat it frees is not
      // a seat anyone gets to take -- not the occupant's replacement, and not the one waiting
      lobbyService.closeSlot({ client: host.client, slotId: joinerSlot!.id })

      const lobby = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(lobby, JOINER_USER.id)[2]).toBeUndefined()
      expect(findSlotByUserId(lobby, OTHER_HOST_USER.id)[2]).toBeUndefined()
      expect(lobby.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])
      expect(lobby.teams[0].slots[1].type).toBe('closed')
    })
  })

  describe('changeSlot', () => {
    test('a member cannot change their own seat onto a closed slot', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      const lobby = lobbyService.lobbies.get(id)!
      lobbyService.closeSlot({ client: host.client, slotId: lobby.teams[0].slots[4].id })
      const closedSlot = lobbyService.lobbies.get(id)!.teams[0].slots[4]

      // Closed slots are host-reserved; only the host's move-slot flow can seat someone onto one
      expect(() =>
        lobbyService.changeSlot({ client: joiner.client, slotId: closedSlot.id }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.InvalidSlotType }))
    })
  })

  describe('summaries', () => {
    test('a counting-down lobby reports its summary, as counting down', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      // Counting down is a few seconds of a lobby's life. Withholding the summary would tell every
      // reader that the lobby is gone, which outlives the countdown by the length of the game.
      lobbyService.startCountdown({ client: host.client, force: true })

      expect(getLobbySummary(id)).toEqual(
        expect.objectContaining({ id, lifecycle: 'countingDown' }),
      )
    })

    test('a lobby that never exists is still reported as gone', () => {
      expect(getLobbySummary(makeSbLobbyId('not-a-real-lobby'))).toBeUndefined()
    })

    test('a lobby starting a game still previews', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      lobbyService.startCountdown({ client: host.client, force: true })

      // A launch is a few seconds of a lobby's life that a join waits out on the bench, so the
      // preview behind an invite link has to show the lobby rather than report it gone.
      expect(lobbyService.getPreview(id)).toEqual(
        expect.objectContaining({ id, lifecycle: 'countingDown' }),
      )
    })

    test('a preview is withheld only for a lobby that does not exist', () => {
      expect(lobbyService.getPreview(makeSbLobbyId('not-a-real-lobby'))).toBeUndefined()
    })

    test('a lobby with a game in progress reports its summary', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      await runCountdown(host)

      // Someone following an invite link mid-game still gets the lobby, since they can join its
      // bench and play the next game with everyone else.
      expect(getLobbySummary(id)).toEqual(expect.objectContaining({ id, lifecycle: 'inGame' }))
    })
  })

  describe('join codes', () => {
    test('a created lobby gets a resolvable, well-formed join code', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')

      const code = getLobbyJoinCode(id)
      expect(code).toBeDefined()
      expect(isValidJoinCode(code!)).toBe(true)
      expect(getLobbyIdByJoinCode(code!)).toBe(id)
    })

    test('lobbies created in the same run get distinct join codes', async () => {
      const { id: idA } = await createLobby(host, 'Lobby A', 'listed')
      const { id: idB } = await createLobby(otherHost, 'Lobby B', 'listed')

      expect(getLobbyJoinCode(idA)).not.toBe(getLobbyJoinCode(idB))
    })

    test('the join code stops resolving once the last player leaves', async () => {
      const { id } = await createLobby(host, 'Solo lobby', 'listed')
      const code = getLobbyJoinCode(id)!

      lobbyService.leaveLobby({ client: host.client })

      expect(getLobbyJoinCode(id)).toBeUndefined()
      expect(getLobbyIdByJoinCode(code)).toBeUndefined()
    })

    test('the join code outlives a game and stops resolving once the lobby is torn down', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      const code = getLobbyJoinCode(id)!

      await runCountdown(host)

      // The lobby persists through its game, and so does the way in to it
      expect(getLobbyJoinCode(id)).toBe(code)
      expect(getLobbyIdByJoinCode(code)).toBe(id)

      lobbyService.leaveLobby({ client: joiner.client })
      lobbyService.leaveLobby({ client: host.client })

      expect(getLobbyJoinCode(id)).toBeUndefined()
      expect(getLobbyIdByJoinCode(code)).toBeUndefined()
    })
  })

  describe('sendChat', () => {
    test('publishes an action line with the emote flag', async () => {
      const { id } = await createLobby(host, 'Chatty lobby')

      await lobbyService.sendChat({ client: host.client, text: 'waves', emote: true })

      expect(chatPublishes(id)[0].message).toMatchObject({ text: 'waves', emote: true })
    })

    test('carries no emote key at all for an ordinary message', async () => {
      const { id } = await createLobby(host, 'Chatty lobby')

      await lobbyService.sendChat({ client: host.client, text: 'hello' })

      expect(chatPublishes(id)[0].message).not.toHaveProperty('emote')
    })

    test('throws when the user is chat restricted', async () => {
      const { id } = await createLobby(host, 'Chatty lobby')
      isChatRestricted = true

      await expect(
        lobbyService.sendChat({ client: host.client, text: 'hello' }),
      ).rejects.toThrowErrorMatchingInlineSnapshot(
        `[Error: You are currently restricted from sending chat messages]`,
      )
      expect(chatPublishes(id)).toHaveLength(0)
    })
  })

  describe('sendOutcome', () => {
    const ROLL: RolledOutcome = { kind: 'roll', max: 6, value: 4 }
    const rollOutcomeMock = asMockedFunction(rollOutcome)

    beforeEach(() => {
      rollOutcomeMock.mockReturnValue(ROLL)
    })

    test('publishes an action line carrying the settled outcome', async () => {
      const { id } = await createLobby(host, 'Chatty lobby')

      await lobbyService.sendOutcome({ client: host.client, request: { kind: 'roll', max: 6 } })

      expect(rollOutcomeMock).toHaveBeenCalledWith({ kind: 'roll', max: 6 })
      expect(chatPublishes(id)[0]).toMatchObject({
        message: { from: HOST_USER.id, text: '', emote: true, outcome: ROLL },
        mentions: [],
        channelMentions: [],
      })
    })

    test('leaves the text empty for a coin flip', async () => {
      const flip: RolledOutcome = { kind: 'flip', result: 'heads' }
      rollOutcomeMock.mockReturnValue(flip)
      const { id } = await createLobby(host, 'Chatty lobby')

      await lobbyService.sendOutcome({ client: host.client, request: { kind: 'flip' } })

      expect(chatPublishes(id)[0].message).toMatchObject({ text: '', outcome: flip })
    })

    test("carries the 8-ball's question as the text, unprocessed for mentions", async () => {
      const answer: RolledOutcome = { kind: 'eightBall', answer: 'itIsCertain' }
      const question = `should @${JOINER_USER.name} pick the map?`
      rollOutcomeMock.mockReturnValue(answer)
      const { id } = await createLobby(host, 'Chatty lobby')

      await lobbyService.sendOutcome({
        client: host.client,
        request: { kind: 'eightBall', question },
      })

      expect(chatPublishes(id)[0]).toMatchObject({
        message: { text: question, emote: true, outcome: answer },
        mentions: [],
      })
    })

    test('throws when the client is in no lobby', async () => {
      await expect(
        lobbyService.sendOutcome({ client: host.client, request: { kind: 'roll' } }),
      ).rejects.toThrowErrorMatchingInlineSnapshot(`[Error: must be in a lobby]`)
    })

    test('throws when the user is chat restricted', async () => {
      const { id } = await createLobby(host, 'Chatty lobby')
      isChatRestricted = true

      await expect(
        lobbyService.sendOutcome({ client: host.client, request: { kind: 'roll' } }),
      ).rejects.toThrowErrorMatchingInlineSnapshot(
        `[Error: You are currently restricted from sending chat messages]`,
      )
      expect(chatPublishes(id)).toHaveLength(0)
    })
  })

  describe('game config', () => {
    test('records visibility and an empty observers list for a listed lobby with no observers', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      await runCountdown(host)

      expect(loadGameRequests).toHaveLength(1)
      expect(loadGameRequests[0].gameConfig.gameSourceExtra).toMatchObject({
        visibility: 'listed',
      })
      expect(loadGameRequests[0].gameConfig.observers).toEqual([])
    })

    test('records StarCraft-compatible replays as on by default', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      await runCountdown(host)

      expect(loadGameRequests).toHaveLength(1)
      expect(loadGameRequests[0].gameConfig.gameSourceExtra).toMatchObject({
        starcraftCompatibleReplays: true,
      })
    })

    test('records StarCraft-compatible replays as off when the host created the lobby without them', async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Tournament lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.Melee,
        starcraftCompatibleReplays: false,
        user: host.user,
        client: host.client,
      })
      await joinLobby(joiner, id)

      await runCountdown(host)

      expect(loadGameRequests).toHaveLength(1)
      expect(loadGameRequests[0].gameConfig.gameSourceExtra).toMatchObject({
        starcraftCompatibleReplays: false,
      })
    })

    test('records StarCraft-compatible replays as off when the host turned them off', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        starcraftCompatibleReplays: false,
      })
      await joinLobby(joiner, id)

      await runCountdown(host)

      expect(loadGameRequests).toHaveLength(1)
      expect(loadGameRequests[0].gameConfig.gameSourceExtra).toMatchObject({
        starcraftCompatibleReplays: false,
      })
    })

    test('leaves alliances unlocked by default', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      await runCountdown(host)

      expect(loadGameRequests).toHaveLength(1)
      expect(loadGameRequests[0].gameConfig.lockedAlliances).toBe(false)
    })

    test('locks alliances when the host created the lobby with them locked', async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Locked lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.Melee,
        lockedAlliances: true,
        user: host.user,
        client: host.client,
      })
      await joinLobby(joiner, id)

      await runCountdown(host)

      expect(loadGameRequests).toHaveLength(1)
      expect(loadGameRequests[0].gameConfig.lockedAlliances).toBe(true)
    })

    test('locks alliances when the host turned the lock on', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await lobbyService.updateSettings({ client: host.client, lobbyId: id, lockedAlliances: true })
      await joinLobby(joiner, id)

      await runCountdown(host)

      expect(loadGameRequests).toHaveLength(1)
      expect(loadGameRequests[0].gameConfig.lockedAlliances).toBe(true)
    })

    test("ignores the lock for a game type whose alliances can't change in-game", async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        gameType: GameType.FreeForAll,
        lockedAlliances: true,
      })
      await joinLobby(joiner, id)

      await runCountdown(host)

      expect(lobbyService.lobbies.get(id)!.lockedAlliances).toBe(true)
      expect(loadGameRequests).toHaveLength(1)
      expect(loadGameRequests[0].gameConfig.lockedAlliances).toBe(false)
    })

    test('records visibility for an unlisted lobby', async () => {
      const { id } = await createLobby(otherHost, 'Unlisted lobby', 'unlisted')
      await joinLobby(lister, id)

      await runCountdown(otherHost)

      expect(loadGameRequests).toHaveLength(1)
      expect(loadGameRequests[0].gameConfig.gameSourceExtra).toMatchObject({
        visibility: 'unlisted',
      })
    })

    test('records seated observers in the observers list', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed', true)
      await joinLobby(joiner, id)
      await joinLobby(lister, id)

      const lobby = lobbyService.lobbies.get(id)!
      const [, , listerSlot] = findSlotByUserId(lobby, LISTER_USER.id)
      lobbyService.makeObserver({ client: host.client, slotId: listerSlot!.id })

      await runCountdown(host)

      expect(loadGameRequests).toHaveLength(1)
      expect(loadGameRequests[0].gameConfig.observers).toEqual([LISTER_USER.id])
      // The observer must not appear as a participant in any team
      expect(loadGameRequests[0].gameConfig.teams.flat()).not.toContainEqual(
        expect.objectContaining({ id: LISTER_USER.id }),
      )
    })
  })

  describe('running a game', () => {
    /** Creates a lobby with `host` and `joiner` seated, and runs it into a started game. */
    async function createLobbyInGame() {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      await runCountdown(host)
      return id
    }

    /**
     * The initial data a socket was handed when it was subscribed to a lobby's own channel, which
     * is everything a client needs to render the lobby it just (re)joined.
     */
    async function lobbyInitFor(socket: InspectableNydusClient, id: SbLobbyId) {
      const call = fakeNydus.subscribeClient.mock.calls.find(
        ([client, path]) => client === socket && path === `/lobbies/${id}`,
      )
      return await call?.[2]
    }

    /**
     * Creates a lobby with `host` and `joiner` seated and runs its countdown, with the game load
     * held open until the returned `finishLoad` is called.
     */
    async function createLobbyLoading() {
      let finishLoad!: () => void
      loadGameMock.mockImplementationOnce(async (request: GameLoadRequest) => {
        loadGameRequests.push(request)
        await new Promise<void>(resolve => {
          finishLoad = resolve
        })
        return Result.ok({ gameId: 'test-game-id' })
      })
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      await runCountdown(host)
      return {
        id,
        finishLoad: async () => {
          finishLoad()
          await flushAsync()
        },
      }
    }

    test('a game whose every member ended before the load finished leaves no run state', async () => {
      const { id, finishLoad } = await createLobbyLoading()
      endGameFor(host)
      endGameFor(joiner)

      await finishLoad()

      expect(lobbyService.runStates.has(id)).toBe(false)
      expect(lobbyPublishes(id)).toContainEqual({
        type: 'regroup',
        game: expect.objectContaining({ gameId: 'test-game-id' }),
      })
    })

    test('a game that ended as a whole before the load finished leaves no run state', async () => {
      const { id, finishLoad } = await createLobbyLoading()
      gameLifecycleEvents.emit('gameEnded', { gameId: 'test-game-id' })

      await finishLoad()

      expect(lobbyService.runStates.has(id)).toBe(false)
    })

    test('a member who ended before the load finished is left out of the run state', async () => {
      const { id, finishLoad } = await createLobbyLoading()
      endGameFor(joiner)

      await finishLoad()

      expect([...lobbyService.runStates.get(id)!.inGameUsers]).toEqual([HOST_USER.id])
      expect(lobbyPublishes(id)).toContainEqual({
        type: 'memberGameEnded',
        userId: JOINER_USER.id,
      })
    })

    test('a started game keeps the lobby, with everyone in it and in their activity', async () => {
      const id = await createLobbyInGame()

      expect(lobbyService.lobbies.has(id)).toBe(true)
      expect(lobbyPublishes(id)).toContainEqual({
        type: 'gameStarted',
        runState: {
          gameId: 'test-game-id',
          inGameUsers: [HOST_USER.id, JOINER_USER.id],
          elapsedMs: expect.any(Number),
        },
      })
      // Holding the activity through the game is what keeps everyone out of matchmaking and other
      // lobbies until this one is done with them.
      expect(activityRegistry.getClientForUser(HOST_USER.id)).toBe(host.client)
      expect(activityRegistry.getClientForUser(JOINER_USER.id)).toBe(joiner.client)
      expect(lobbyService.lobbyClients.get(host.client)).toBe(id)
    })

    test('a started lobby goes back on the list marked as being in a game', async () => {
      const id = await createLobbyInGame()

      expect(listPublishes().at(-1)).toEqual({
        action: 'add',
        payload: expect.objectContaining({ id, lifecycle: 'inGame' }),
      })
      expect(lobbyService.getListedSummaries().map(l => l.lifecycle)).toEqual(['inGame'])
    })

    test('a member whose game ends is announced and dropped from the run state', async () => {
      const id = await createLobbyInGame()
      fakeNydus.publish.mockClear()

      endGameFor(joiner)

      expect(lobbyPublishes(id)).toEqual([{ type: 'memberGameEnded', userId: JOINER_USER.id }])
      expect([...lobbyService.runStates.get(id)!.inGameUsers]).toEqual([HOST_USER.id])
    })

    test('a member is in the lobby again once their game is reported over', async () => {
      const id = await createLobbyInGame()
      // Everyone is marked as playing once the game is actually running.
      activityStatusService.setInGame(JOINER_USER.id, 'test-game-id', joiner.client)
      expect(activityStatusService.getStatus(JOINER_USER.id)).toBe(FriendActivityStatus.InGame)

      // A client reporting its game as finished clears the in-game state and ends the game for
      // that member, in that order.
      activityStatusService.clearInGame(JOINER_USER.id, 'test-game-id')
      endGameFor(joiner)

      expect(activityStatusService.getStatusEvent(JOINER_USER.id)).toEqual({
        userId: JOINER_USER.id,
        status: FriendActivityStatus.InLobby,
        lobby: { id, name: 'Listed lobby' },
      })
    })

    test('a member is in the lobby again when only a result ends their game', async () => {
      await createLobbyInGame()
      activityStatusService.setInGame(JOINER_USER.id, 'test-game-id', joiner.client)

      // A result report ends the game without the client ever reporting its own status.
      endGameFor(joiner)

      expect(activityStatusService.getStatus(JOINER_USER.id)).toBe(FriendActivityStatus.InLobby)
    })

    test('a whole-game end puts everyone back in the lobby', async () => {
      await createLobbyInGame()
      activityStatusService.setInGame(HOST_USER.id, 'test-game-id', host.client)
      activityStatusService.setInGame(JOINER_USER.id, 'test-game-id', joiner.client)

      gameLifecycleEvents.emit('gameEnded', { gameId: 'test-game-id' })

      expect(activityStatusService.getStatus(HOST_USER.id)).toBe(FriendActivityStatus.InLobby)
      expect(activityStatusService.getStatus(JOINER_USER.id)).toBe(FriendActivityStatus.InLobby)
    })

    test('a member who leaves after their game is done is no longer in a lobby', async () => {
      await createLobbyInGame()
      activityStatusService.setInGame(JOINER_USER.id, 'test-game-id', joiner.client)
      endGameFor(joiner)

      lobbyService.leaveLobby({ client: joiner.client })

      expect(activityStatusService.getStatus(JOINER_USER.id)).toBe(FriendActivityStatus.Online)
    })

    test('a whole-game end signal regroups everyone still marked as playing', async () => {
      const id = await createLobbyInGame()
      fakeNydus.publish.mockClear()

      // Nobody reported individually - e.g. both apps crashed - but the relay session closing
      // fired the authoritative whole-game signal.
      gameLifecycleEvents.emit('gameEnded', { gameId: 'test-game-id' })

      expect(lobbyService.runStates.has(id)).toBe(false)
      expect(lobbyPublishes(id)).toEqual([
        { type: 'regroup', game: expect.objectContaining({ gameId: 'test-game-id' }) },
      ])
    })

    test('a game that never signals its end is regrouped at the deadline', async () => {
      const id = await createLobbyInGame()
      activityStatusService.setInGame(HOST_USER.id, 'test-game-id', host.client)
      activityStatusService.setInGame(JOINER_USER.id, 'test-game-id', joiner.client)
      fakeNydus.publish.mockClear()

      // A game with nothing to report its end - no relay session, no surviving client - leaves the
      // deadline as the only thing that will ever move the lobby on.
      await clock.runTimeoutsUntil({ criteria: StopCriteria.EmptyQueue })

      expect(lobbyService.runStates.has(id)).toBe(false)
      expect(lobbyPublishes(id)).toContainEqual({
        type: 'regroup',
        game: expect.objectContaining({ gameId: 'test-game-id' }),
      })
      expect(activityStatusService.getStatus(HOST_USER.id)).toBe(FriendActivityStatus.InLobby)
      expect(activityStatusService.getStatus(JOINER_USER.id)).toBe(FriendActivityStatus.InLobby)
    })

    test('a lobby that already regrouped is untouched when its deadline comes around', async () => {
      const id = await createLobbyInGame()
      endGameFor(host)
      endGameFor(joiner)
      fakeNydus.publish.mockClear()

      await clock.runTimeoutsUntil({ criteria: StopCriteria.EmptyQueue })

      expect(lobbyPublishes(id).filter(data => data?.type === 'regroup')).toEqual([])
    })

    test('a whole-game end for a game no lobby is running is ignored', async () => {
      const id = await createLobbyInGame()
      fakeNydus.publish.mockClear()

      gameLifecycleEvents.emit('gameEnded', { gameId: 'a-different-game' })

      expect(lobbyService.runStates.has(id)).toBe(true)
      expect(lobbyPublishes(id)).toEqual([])
    })

    test('a repeated signal for a member who is already out is ignored', async () => {
      const id = await createLobbyInGame()
      fakeNydus.publish.mockClear()

      // A status report and a result report both arrive for the same player and game.
      endGameFor(joiner)
      endGameFor(joiner)

      expect(lobbyPublishes(id)).toEqual([{ type: 'memberGameEnded', userId: JOINER_USER.id }])
    })

    test('a signal naming a game the lobby is not running is ignored', async () => {
      const id = await createLobbyInGame()
      fakeNydus.publish.mockClear()

      endGameFor(joiner, 'a-different-game')

      expect(lobbyPublishes(id)).toEqual([])
      expect([...lobbyService.runStates.get(id)!.inGameUsers]).toEqual([
        HOST_USER.id,
        JOINER_USER.id,
      ])
    })

    test('the lobby regroups with its seats and races once everyone is done', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      const [, , joinerSlot] = findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)
      lobbyService.setRace({ client: joiner.client, slotId: joinerSlot!.id, race: 'z' })
      await runCountdown(host)
      fakeNydus.publish.mockClear()

      endGameFor(host)
      endGameFor(joiner)

      expect(lobbyService.runStates.has(id)).toBe(false)
      expect(lobbyPublishes(id)).toContainEqual({
        type: 'regroup',
        game: expect.objectContaining({ gameId: 'test-game-id' }),
      })
      const lobby = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(lobby, HOST_USER.id)[2]).toBeDefined()
      expect(findSlotByUserId(lobby, JOINER_USER.id)[2]!.race).toBe('z')
      expect(getLobbySummary(id)!.lifecycle).toBe('gathering')
      expect(listPublishes().at(-1)).toEqual({
        action: 'update',
        payload: expect.objectContaining({ id, lifecycle: 'gathering' }),
      })
    })

    test('joining while a game is running lands on the bench even with seats open', async () => {
      const id = await createLobbyInGame()
      // The seats that are still open belong to a game in progress, not to whoever shows up next.
      expect(openSlotCount(lobbyService.lobbies.get(id)!)).toBeGreaterThan(0)
      fakeNydus.publish.mockClear()

      await joinLobby(otherHost, id)

      const lobby = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(lobby, OTHER_HOST_USER.id)[2]).toBeUndefined()
      expect(lobby.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])
      expect(diffEvents(id)).toContainEqual({
        type: 'benchAdd',
        user: expect.objectContaining({ userId: OTHER_HOST_USER.id }),
      })
    })

    test('joining a lobby that is loading its game puts the joiner on the bench', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      lobbyService.loadingLobbies.set(id, new AbortController())

      await joinLobby(otherHost, id)

      const lobby = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(lobby, OTHER_HOST_USER.id)[2]).toBeUndefined()
      expect(lobby.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])
    })

    test('a member who joined during a countdown is seated when the host calls it off', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      lobbyService.startCountdown({ client: host.client, force: true })
      await joinLobby(otherHost, id)

      lobbyService.cancelCountdown({ client: host.client, lobbyId: id })

      // The lobby's seats are its own again, so nobody is left waiting behind an open one.
      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.bench).toEqual([])
      expect(findSlotByUserId(lobby, OTHER_HOST_USER.id)[2]).toBeDefined()
    })

    test('a member who joined during the game is seated when the lobby regroups', async () => {
      const id = await createLobbyInGame()
      await joinLobby(otherHost, id)

      endGameFor(host)
      endGameFor(joiner)

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.bench).toHaveLength(0)
      expect(findSlotByUserId(lobby, OTHER_HOST_USER.id)[2]!.type).toBe('human')
    })

    test('slot operations, settings changes, and a new countdown are rejected', async () => {
      const id = await createLobbyInGame()
      const openSlot = lobbyService.lobbies.get(id)!.teams[0].slots[2]
      const [, , hostSlot] = findSlotByUserId(lobbyService.lobbies.get(id)!, HOST_USER.id)

      expect(() => lobbyService.closeSlot({ client: host.client, slotId: openSlot.id })).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.GameInProgress }),
      )
      expect(() =>
        lobbyService.setRace({ client: host.client, slotId: hostSlot!.id, race: 'z' }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.GameInProgress }))
      await expect(
        lobbyService.updateSettings({ client: host.client, lobbyId: id, useLegacyLimits: true }),
      ).rejects.toMatchObject({ code: LobbyServiceErrorCode.GameInProgress })
      expect(() => lobbyService.startCountdown({ client: host.client, force: true })).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.GameInProgress }),
      )
    })

    test('a member on the bench cannot take a seat until the game is over', async () => {
      const id = await createLobbyInGame()
      await joinLobby(otherHost, id)
      const openSlot = lobbyService.lobbies.get(id)!.teams[0].slots[2]

      expect(() =>
        lobbyService.changeSlot({ client: otherHost.client, slotId: openSlot.id }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.GameInProgress }))
    })

    test('the host can kick a benched member during a game but not a seated one', async () => {
      const id = await createLobbyInGame()
      await joinLobby(otherHost, id)
      const [, , joinerSlot] = findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)

      expect(() =>
        lobbyService.kickPlayer({ client: host.client, slotId: joinerSlot!.id }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.GameInProgress }))

      // Someone waiting for a seat has no slot, so the host names them by their user id
      lobbyService.kickPlayer({ client: host.client, slotId: String(OTHER_HOST_USER.id) })

      expect(lobbyService.lobbies.get(id)!.bench).toHaveLength(0)
      expect(lobbyService.lobbyClients.has(otherHost.client)).toBe(false)
    })

    test('kicking or banning an id that names nobody reports an unknown slot', async () => {
      await createLobbyInGame()

      expect(() =>
        lobbyService.kickPlayer({ client: host.client, slotId: 'no-such-slot' }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.InvalidSlotId }))
      expect(() => lobbyService.banPlayer({ client: host.client, slotId: 'no-such-slot' })).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.InvalidSlotId }),
      )
    })

    test('a member leaving during a game leaves the lobby and can regroup it', async () => {
      const id = await createLobbyInGame()
      endGameFor(joiner)
      fakeNydus.publish.mockClear()

      lobbyService.leaveLobby({ client: host.client })

      expect(lobbyService.runStates.has(id)).toBe(false)
      expect(lobbyPublishes(id)).toContainEqual({
        type: 'regroup',
        game: expect.objectContaining({ gameId: 'test-game-id' }),
      })
      const lobby = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(lobby, HOST_USER.id)[2]).toBeUndefined()
      expect(lobby.host.userId).toBe(JOINER_USER.id)
    })

    test('a socket drop during the game keeps the member seated', async () => {
      const id = await createLobbyInGame()
      await joinLobby(otherHost, id)
      fakeNydus.publish.mockClear()

      joiner.socket.disconnect()

      expect([...lobbyService.runStates.get(id)!.inGameUsers]).toEqual([
        HOST_USER.id,
        JOINER_USER.id,
      ])
      expect(findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)[2]).toBeDefined()
      expect(lobbyService.lobbyClients.get(joiner.client)).toBe(id)
      // Nothing about the lobby changed, so its occupants are told nothing.
      expect(lobbyPublishes(id)).toEqual([])
    })

    test('a socket drop that outlasts the grace period removes the member', async () => {
      const id = await createLobbyInGame()
      await joinLobby(otherHost, id)
      endGameFor(host)
      fakeNydus.publish.mockClear()

      // An app that dies mid-game never reports anything; only its socket closing says it is gone.
      joiner.socket.disconnect()
      await advanceClockBy(IN_GAME_DISCONNECT_GRACE_MS)

      expect(lobbyService.runStates.has(id)).toBe(false)
      expect(lobbyPublishes(id)).toContainEqual({
        type: 'regroup',
        game: expect.objectContaining({ gameId: 'test-game-id' }),
      })
      const lobby = lobbyService.lobbies.get(id)!
      expect(findSlotByUserId(lobby, JOINER_USER.id)[2]).toBeUndefined()
      expect(findSlotByUserId(lobby, OTHER_HOST_USER.id)[2]!.type).toBe('human')
    })

    test('the same client reconnecting within the grace period takes its seat back', async () => {
      const id = await createLobbyInGame()
      joiner.socket.disconnect()

      const reconnected = connect(JOINER_USER, 'JOINER_CLIENT')

      expect(lobbyService.lobbyClients.get(reconnected.client)).toBe(id)
      expect(lobbyService.lobbyClients.has(joiner.client)).toBe(false)
      expect(activityRegistry.getClientForUser(JOINER_USER.id)).toBe(reconnected.client)
      expect(findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)[2]).toBeDefined()
      expect([...lobbyService.runStates.get(id)!.inGameUsers]).toEqual([
        HOST_USER.id,
        JOINER_USER.id,
      ])
      // The reconnected client knows nothing about the lobby until it is sent the whole thing.
      await expect(lobbyInitFor(reconnected.socket, id)).resolves.toMatchObject({
        type: 'init',
        lobby: expect.objectContaining({ id }),
        runState: expect.objectContaining({ gameId: 'test-game-id' }),
      })

      await advanceClockBy(IN_GAME_DISCONNECT_GRACE_MS)

      expect(lobbyService.lobbyClients.get(reconnected.client)).toBe(id)
      expect(findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)[2]).toBeDefined()
    })

    test('a reconnect under a different client id leaves the held seat alone', async () => {
      const id = await createLobbyInGame()
      joiner.socket.disconnect()

      // Another app instance of the same user is not the client that was playing the game.
      const secondClient = connectSecondClient(JOINER_USER)

      expect(lobbyService.lobbyClients.has(secondClient.client)).toBe(false)
      expect(lobbyService.lobbyClients.get(joiner.client)).toBe(id)

      await advanceClockBy(IN_GAME_DISCONNECT_GRACE_MS)

      expect(lobbyService.lobbyClients.has(joiner.client)).toBe(false)
      expect(findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)[2]).toBeUndefined()
    })

    test('a socket drop with no game to be in removes the member right away', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      joiner.socket.disconnect()

      expect(findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)[2]).toBeUndefined()
      expect(lobbyService.lobbyClients.has(joiner.client)).toBe(false)
    })

    test("a socket drop after the member's own game ended removes them right away", async () => {
      const id = await createLobbyInGame()
      endGameFor(joiner)

      joiner.socket.disconnect()

      expect(findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)[2]).toBeUndefined()
      expect(lobbyService.lobbyClients.has(joiner.client)).toBe(false)
    })

    test('a lobby that empties during its game drops its run state', async () => {
      const id = await createLobbyInGame()

      lobbyService.leaveLobby({ client: host.client })
      lobbyService.leaveLobby({ client: joiner.client })

      expect(lobbyService.lobbies.has(id)).toBe(false)
      expect(lobbyService.runStates.has(id)).toBe(false)
    })

    test('the lobby can start another game once it has regrouped', async () => {
      const id = await createLobbyInGame()
      endGameFor(host)
      endGameFor(joiner)
      // Every game has its own id, and an end on record for one game says nothing about the next.
      loadGameMock.mockImplementationOnce(async (request: GameLoadRequest) => {
        loadGameRequests.push(request)
        return Result.ok({ gameId: 'second-game-id' })
      })

      await runCountdown(host)

      expect(loadGameRequests).toHaveLength(2)
      expect(lobbyService.runStates.get(id)!.gameId).toBe('second-game-id')
      expect(lobbyPublishes(id).filter(data => data?.type === 'gameStarted')).toHaveLength(2)
    })
  })

  describe('ready', () => {
    function setReady(sockets: Sockets, id: SbLobbyId, isReady: boolean) {
      lobbyService.setReady({ client: sockets.client, lobbyId: id, isReady })
    }

    test('marking ready is announced, and is in the init payload of whoever joins next', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      fakeNydus.publish.mockClear()

      setReady(joiner, id, true)

      expect(lobbyPublishes(id)).toEqual([
        { type: 'readyChange', userId: JOINER_USER.id, isReady: true },
      ])

      await joinLobby(otherHost, id)

      expect((await initPayload(otherHost, id)).readyUsers).toEqual([JOINER_USER.id])
    })

    test('ready calls from the host are no-ops', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      // A host can inherit this mark after another member transfers the host role to them. The
      // host cannot change it through the ready endpoint.
      lobbyService.readyUsers.set(id, new Set([HOST_USER.id]))
      fakeNydus.publish.mockClear()

      setReady(host, id, true)
      setReady(host, id, false)

      expect(lobbyPublishes(id)).toEqual([])
      expect(lobbyService.readyUsers.get(id)).toEqual(new Set([HOST_USER.id]))
    })

    test('setting the value a member already holds announces nothing', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      setReady(joiner, id, true)
      fakeNydus.publish.mockClear()

      setReady(joiner, id, true)
      // Repeating either value is a no-op.
      setReady(joiner, id, false)
      setReady(joiner, id, false)

      expect(lobbyPublishes(id)).toEqual([
        { type: 'readyChange', userId: JOINER_USER.id, isReady: false },
      ])
    })

    test('an observer readies up like anyone else holding a slot', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed', true)
      await joinLobby(joiner, id)
      const [, , joinerSlot] = findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)
      lobbyService.makeObserver({ client: host.client, slotId: joinerSlot!.id })

      setReady(joiner, id, true)

      expect([...lobbyService.readyUsers.get(id)!]).toEqual([JOINER_USER.id])
    })

    test('a member waiting on the bench has nothing to be ready for', async () => {
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      await joinLobby(joiner, id)
      await joinLobby(otherHost, id)
      expect(lobbyService.lobbies.get(id)!.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])

      expect(() => setReady(otherHost, id, true)).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.NotSeated }),
      )
    })

    test('ready marks cannot be changed once the lobby is counting down', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      lobbyService.startCountdown({ client: host.client, force: true })

      expect(() => setReady(joiner, id, true)).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.CountingDown }),
      )
    })

    test('a settings change that alters more than the name clears who is ready', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      setReady(joiner, id, true)

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, useLegacyLimits: true })

      // Everyone was ready for a different game than the one they are now looking at
      expect(lobbyService.readyUsers.get(id)?.size ?? 0).toBe(0)
    })

    test('renaming the lobby leaves who is ready alone', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      setReady(joiner, id, true)

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, name: 'Renamed lobby' })

      expect([...lobbyService.readyUsers.get(id)!]).toEqual([JOINER_USER.id])
    })

    test('a started game consumes the ready marks', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      setReady(joiner, id, true)

      await runCountdown(host)

      expect(lobbyService.runStates.has(id)).toBe(true)
      expect(lobbyService.readyUsers.get(id)?.size ?? 0).toBe(0)
    })

    test('a member leaving takes only their own ready mark with them', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      await joinLobby(otherHost, id)
      setReady(joiner, id, true)
      setReady(otherHost, id, true)

      lobbyService.leaveLobby({ client: joiner.client })

      expect([...lobbyService.readyUsers.get(id)!]).toEqual([OTHER_HOST_USER.id])
    })

    test('host transfers clear outgoing ready marks and retain incoming marks until they transfer away', async () => {
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      await joinLobby(joiner, id)
      const lobby = lobbyService.lobbies.get(id)!
      const hostSlot = lobby.host
      const [, , joinerSlot] = findSlotByUserId(lobby, JOINER_USER.id)

      // The incoming host chose to be ready before taking over, while the outgoing host carries a
      // mark that must no longer count once they are another seated member.
      lobbyService.readyUsers.set(id, new Set([HOST_USER.id, JOINER_USER.id]))
      const transferred = { ...lobby, host: joinerSlot! }
      fakeNydus.publish.mockClear()
      lobbyService.lobbies.set(id, transferred)
      lobbyService._publishLobbyDiff(lobby, transferred)

      expect(lobbyService.lobbies.get(id)!.host.userId).toBe(JOINER_USER.id)
      expect(lobbyService.readyUsers.get(id)).toEqual(new Set([JOINER_USER.id]))
      expect(diffEvents(id)).toContainEqual(
        expect.objectContaining({
          type: 'hostChange',
          host: expect.objectContaining({ userId: JOINER_USER.id }),
        }),
      )
      expect(() => lobbyService.startCountdown({ client: joiner.client, lobbyId: id })).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.NotEveryoneReady }),
      )

      // Once the former host marks ready, the new host can transfer back. That transfer consumes
      // the ready mark the now-former host chose before their first promotion.
      setReady(host, id, true)
      const returned = { ...transferred, host: hostSlot }
      lobbyService.lobbies.set(id, returned)
      lobbyService._publishLobbyDiff(transferred, returned)

      expect(lobbyService.lobbies.get(id)!.host.userId).toBe(HOST_USER.id)
      expect(lobbyService.readyUsers.get(id)).toEqual(new Set([HOST_USER.id]))
    })

    test('a closed lobby takes its ready marks with it', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      lobbyService.readyUsers.set(id, new Set([HOST_USER.id]))

      lobbyService.leaveLobby({ client: host.client })

      expect(lobbyService.lobbies.has(id)).toBe(false)
      expect(lobbyService.readyUsers.has(id)).toBe(false)
    })
  })

  describe('starting a game with a ready check', () => {
    test('the host can start when every other seated member is ready', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      lobbyService.setReady({ client: joiner.client, lobbyId: id, isReady: true })

      lobbyService.startCountdown({ client: host.client, lobbyId: id })

      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
    })

    test('the host can start alone with a computer without a ready mark', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      const openSlot = lobbyService.lobbies.get(id)!.teams[0].slots[1]
      lobbyService.addComputer({ client: host.client, slotId: openSlot.id })

      lobbyService.startCountdown({ client: host.client, lobbyId: id })

      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
    })

    test('observers are waited on as well', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed', true)
      await joinLobby(joiner, id)
      await joinLobby(lister, id)
      const [, , listerSlot] = findSlotByUserId(lobbyService.lobbies.get(id)!, LISTER_USER.id)
      lobbyService.makeObserver({ client: host.client, slotId: listerSlot!.id })
      lobbyService.setReady({ client: joiner.client, lobbyId: id, isReady: true })

      expect(() => lobbyService.startCountdown({ client: host.client, lobbyId: id })).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.NotEveryoneReady }),
      )

      lobbyService.setReady({ client: lister.client, lobbyId: id, isReady: true })
      lobbyService.startCountdown({ client: host.client, lobbyId: id })

      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
    })

    test('the host can start a lobby that is not ready by forcing it', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      lobbyService.startCountdown({ client: host.client, lobbyId: id, force: true })

      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
      expect(lobbyPublishes(id)).toContainEqual({
        type: 'startCountdown',
        countdown: { remainingMs: 5000 },
      })
    })
  })

  describe('map statuses', () => {
    function setMapStatus(
      sockets: Sockets,
      id: SbLobbyId,
      status: LobbyMapStatus,
      mapId = BIG_GAME_HUNTERS.id,
    ) {
      lobbyService.setMapStatus({ client: sockets.client, lobbyId: id, mapId, status })
    }

    /** Makes map lookups find exactly the maps asked for, out of `maps`. */
    function mockMaps(...maps: MapInfo[]) {
      asMockedFunction(getMapInfos).mockImplementation(async ids =>
        maps.filter(map => ids.includes(map.id)),
      )
      asMockedFunction(reparseMapsAsNeeded).mockImplementation(async found => [...found])
    }

    test('a report is announced, and is in the init payload of whoever joins next', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      fakeNydus.publish.mockClear()

      setMapStatus(joiner, id, 'downloading')

      expect(lobbyPublishes(id)).toEqual([
        { type: 'mapStatusChange', userId: JOINER_USER.id, status: 'downloading' },
      ])

      await joinLobby(otherHost, id)

      expect((await initPayload(otherHost, id)).mapStatuses).toEqual([
        { userId: JOINER_USER.id, status: 'downloading' },
      ])
    })

    test('reporting what the lobby already records announces nothing', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      fakeNydus.publish.mockClear()

      // Nothing is recorded for a member who has the map, so `ready` from them changes nothing
      setMapStatus(joiner, id, 'ready')
      setMapStatus(joiner, id, 'downloading')
      setMapStatus(joiner, id, 'downloading')
      setMapStatus(joiner, id, 'failed')
      setMapStatus(joiner, id, 'ready')
      setMapStatus(joiner, id, 'ready')

      expect(lobbyPublishes(id)).toEqual([
        { type: 'mapStatusChange', userId: JOINER_USER.id, status: 'downloading' },
        { type: 'mapStatusChange', userId: JOINER_USER.id, status: 'failed' },
        { type: 'mapStatusChange', userId: JOINER_USER.id, status: 'ready' },
      ])
      expect(lobbyService.mapStatuses.get(id)?.size ?? 0).toBe(0)
    })

    test('a member who never reports has the map as far as starting goes', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      lobbyService.setReady({ client: joiner.client, lobbyId: id, isReady: true })

      lobbyService.startCountdown({ client: host.client, lobbyId: id })

      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
    })

    test.each<LobbyMapStatus>(['downloading', 'failed'])(
      'a seated member who is %s blocks the start, even a forced one',
      async status => {
        const { id } = await createLobby(host, 'Listed lobby', 'listed')
        await joinLobby(joiner, id)
        lobbyService.setReady({ client: joiner.client, lobbyId: id, isReady: true })
        setMapStatus(joiner, id, status)

        expect(() => lobbyService.startCountdown({ client: host.client, lobbyId: id })).toThrow(
          expect.objectContaining({ code: LobbyServiceErrorCode.MapNotDownloaded }),
        )
        expect(() =>
          lobbyService.startCountdown({ client: host.client, lobbyId: id, force: true }),
        ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.MapNotDownloaded }))
        expect(lobbyService.lobbyCountdowns.has(id)).toBe(false)

        setMapStatus(joiner, id, 'ready')
        lobbyService.startCountdown({ client: host.client, lobbyId: id })

        expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
      },
    )

    test('the host and observers have to have the map too', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed', true)
      await joinLobby(joiner, id)
      await joinLobby(lister, id)
      const [, , listerSlot] = findSlotByUserId(lobbyService.lobbies.get(id)!, LISTER_USER.id)
      lobbyService.makeObserver({ client: host.client, slotId: listerSlot!.id })

      setMapStatus(lister, id, 'downloading')
      expect(() =>
        lobbyService.startCountdown({ client: host.client, lobbyId: id, force: true }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.MapNotDownloaded }))

      setMapStatus(lister, id, 'ready')
      setMapStatus(host, id, 'failed')
      expect(() =>
        lobbyService.startCountdown({ client: host.client, lobbyId: id, force: true }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.MapNotDownloaded }))
    })

    test('a bench member still downloading does not hold up the game they are not in', async () => {
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      await joinLobby(joiner, id)
      await joinLobby(otherHost, id)
      expect(lobbyService.lobbies.get(id)!.bench.map(b => b.userId)).toEqual([OTHER_HOST_USER.id])

      setMapStatus(otherHost, id, 'downloading')
      lobbyService.startCountdown({ client: host.client, lobbyId: id, force: true })

      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
    })

    test('a report about a map the lobby is not on is ignored', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      fakeNydus.publish.mockClear()

      setMapStatus(joiner, id, 'failed', TWO_SLOT_MAP.id)

      expect(lobbyPublishes(id)).toEqual([])
      expect(lobbyService.mapStatuses.has(id)).toBe(false)
    })

    test('changing the map forgets every status, and stale reports about the old map stay out', async () => {
      mockMaps(BIG_GAME_HUNTERS, TWO_SLOT_MAP)
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      setMapStatus(joiner, id, 'failed')
      setMapStatus(host, id, 'downloading')

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, map: TWO_SLOT_MAP.id })

      expect(lobbyService.mapStatuses.has(id)).toBe(false)

      // A download of the old map that was still in flight when the host changed it
      setMapStatus(joiner, id, 'failed', BIG_GAME_HUNTERS.id)
      expect(lobbyService.mapStatuses.has(id)).toBe(false)

      setMapStatus(joiner, id, 'downloading', TWO_SLOT_MAP.id)
      expect([...lobbyService.mapStatuses.get(id)!]).toEqual([[JOINER_USER.id, 'downloading']])
    })

    test('a settings change that keeps the map keeps every status', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      setMapStatus(joiner, id, 'downloading')

      await lobbyService.updateSettings({ client: host.client, lobbyId: id, useLegacyLimits: true })

      expect([...lobbyService.mapStatuses.get(id)!]).toEqual([[JOINER_USER.id, 'downloading']])
    })

    test('moving on to a different queued map after a game forgets every status', async () => {
      mockMaps(BIG_GAME_HUNTERS, TWO_SLOT_MAP)
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      await lobbyService.updateSettings({
        client: host.client,
        lobbyId: id,
        mapQueue: [TWO_SLOT_MAP.id],
      })
      await runCountdown(host)
      // A member who joined the bench mid-game, whose download is still running
      await joinLobby(otherHost, id)
      setMapStatus(otherHost, id, 'downloading')

      gameLifecycleEvents.emit('gameEnded', { gameId: 'test-game-id' })

      expect(lobbyService.lobbies.get(id)!.map!.id).toBe(TWO_SLOT_MAP.id)
      expect(lobbyService.mapStatuses.has(id)).toBe(false)
    })

    test('a member leaving or being kicked takes only their own status with them', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      await joinLobby(otherHost, id)
      await joinLobby(lister, id)
      setMapStatus(joiner, id, 'downloading')
      setMapStatus(otherHost, id, 'failed')
      setMapStatus(lister, id, 'downloading')

      lobbyService.leaveLobby({ client: joiner.client })
      const [, , otherHostSlot] = findSlotByUserId(
        lobbyService.lobbies.get(id)!,
        OTHER_HOST_USER.id,
      )
      lobbyService.kickPlayer({ client: host.client, slotId: otherHostSlot!.id })

      expect([...lobbyService.mapStatuses.get(id)!]).toEqual([[LISTER_USER.id, 'downloading']])
    })

    test('a closed lobby takes its statuses with it', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      setMapStatus(host, id, 'failed')

      lobbyService.leaveLobby({ client: host.client })

      expect(lobbyService.lobbies.has(id)).toBe(false)
      expect(lobbyService.mapStatuses.has(id)).toBe(false)
    })

    test('a client that is not in the lobby cannot report', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')

      expect(() => setMapStatus(joiner, id, 'failed')).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.NotInLobby }),
      )
    })
  })

  describe('map URLs', () => {
    const FRESH_URL = 'https://maps.example/deadbeef?signature=fresh'

    test('a member gets a freshly signed URL for the lobby map', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      asMockedFunction(getMapInfos).mockResolvedValue([{ ...BIG_GAME_HUNTERS, mapUrl: FRESH_URL }])

      await expect(
        lobbyService.getMapUrl({
          client: joiner.client,
          lobbyId: id,
          mapId: BIG_GAME_HUNTERS.id,
        }),
      ).resolves.toBe(FRESH_URL)
      expect(getMapInfos).toHaveBeenLastCalledWith([BIG_GAME_HUNTERS.id])
    })

    test("asking about a map that isn't the lobby's current one gets nothing", async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      const callsBefore = asMockedFunction(getMapInfos).mock.calls.length

      await expect(
        lobbyService.getMapUrl({ client: host.client, lobbyId: id, mapId: TWO_SLOT_MAP.id }),
      ).resolves.toBeUndefined()
      expect(asMockedFunction(getMapInfos).mock.calls.length).toBe(callsBefore)
    })

    test('a client that is not in the lobby cannot get one', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')

      await expect(
        lobbyService.getMapUrl({
          client: joiner.client,
          lobbyId: id,
          mapId: BIG_GAME_HUNTERS.id,
        }),
      ).rejects.toMatchObject({ code: LobbyServiceErrorCode.NotInLobby })
    })
  })

  describe('transferHost', () => {
    function slotOf(id: SbLobbyId, userId: SbUserId) {
      return findSlotByUserId(lobbyService.lobbies.get(id)!, userId)[2]!
    }

    test('only the host can hand over the host role', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      expect(() =>
        lobbyService.transferHost({
          client: joiner.client,
          slotId: slotOf(id, JOINER_USER.id).id,
        }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.NotHost }))
      expect(lobbyService.lobbies.get(id)!.host.userId).toBe(HOST_USER.id)
    })

    test('a slot id that names no slot is refused', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)

      expect(() =>
        lobbyService.transferHost({ client: host.client, slotId: 'no-such-slot' }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.InvalidSlotId }))
    })

    test('a member waiting on the bench cannot be made host', async () => {
      const { id } = await createLobby(host, 'Full lobby', 'listed', undefined, GameType.OneVsOne)
      await joinLobby(joiner, id)
      await joinLobby(otherHost, id)

      expect(() =>
        lobbyService.transferHost({ client: host.client, slotId: String(OTHER_HOST_USER.id) }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.InvalidSlotId }))
    })

    test('a slot that holds nobody is refused', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      const openSlot = lobbyService.lobbies.get(id)!.teams[0].slots.find(s => s.type === 'open')!
      lobbyService.addComputer({ client: host.client, slotId: openSlot.id })
      const slots = lobbyService.lobbies.get(id)!.teams[0].slots
      const computerSlot = slots.find(s => s.type === 'computer')!
      const stillOpen = slots.find(s => s.type === 'open')!
      expect(computerSlot).toBeDefined()
      expect(stillOpen).toBeDefined()

      for (const slot of [stillOpen, computerSlot]) {
        expect(() => lobbyService.transferHost({ client: host.client, slotId: slot.id })).toThrow(
          expect.objectContaining({ code: LobbyServiceErrorCode.InvalidSlotType }),
        )
      }
    })

    test('the host role stays put while the lobby is counting down', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      lobbyService.startCountdown({ client: host.client, force: true })

      expect(() =>
        lobbyService.transferHost({
          client: host.client,
          slotId: slotOf(id, JOINER_USER.id).id,
        }),
      ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.CountingDown }))
      expect(lobbyService.lobbies.get(id)!.host.userId).toBe(HOST_USER.id)
    })

    test('hands the role over, keeping the former host seated and clearing their ready mark', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      // A host's own ready mark is only possible to hold through an earlier transfer, so it is
      // set directly.
      lobbyService.readyUsers.set(id, new Set([HOST_USER.id]))
      const joinerSlot = slotOf(id, JOINER_USER.id)
      fakeNydus.publish.mockClear()

      lobbyService.transferHost({ client: host.client, slotId: joinerSlot.id })

      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.host.userId).toBe(JOINER_USER.id)
      expect(slotOf(id, HOST_USER.id).type).toBe('human')
      expect(lobbyService.readyUsers.get(id)?.has(HOST_USER.id) ?? false).toBe(false)
      expect(diffEvents(id)).toContainEqual(
        expect.objectContaining({
          type: 'hostChange',
          host: expect.objectContaining({ id: joinerSlot.id, userId: JOINER_USER.id }),
        }),
      )
    })

    test('an observer can be made host', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed', true)
      await joinLobby(joiner, id)
      lobbyService.makeObserver({ client: host.client, slotId: slotOf(id, JOINER_USER.id).id })
      const observerSlot = slotOf(id, JOINER_USER.id)
      expect(observerSlot.type).toBe('observer')

      lobbyService.transferHost({ client: host.client, slotId: observerSlot.id })

      expect(lobbyService.lobbies.get(id)!.host.userId).toBe(JOINER_USER.id)
    })

    test("naming the host's own slot changes and publishes nothing", async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      fakeNydus.publish.mockClear()

      lobbyService.transferHost({ client: host.client, slotId: slotOf(id, HOST_USER.id).id })

      expect(lobbyService.lobbies.get(id)!.host.userId).toBe(HOST_USER.id)
      expect(fakeNydus.publish).not.toHaveBeenCalled()
    })

    test('works while a game is running', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      await runCountdown(host)
      expect(lobbyService.runStates.has(id)).toBe(true)

      lobbyService.transferHost({ client: host.client, slotId: slotOf(id, JOINER_USER.id).id })

      expect(lobbyService.lobbies.get(id)!.host.userId).toBe(JOINER_USER.id)
    })
  })

  describe('cancelCountdown', () => {
    test('the host can call off a countdown, leaving the ready marks as they were', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      lobbyService.setReady({ client: joiner.client, lobbyId: id, isReady: true })
      lobbyService.startCountdown({ client: host.client, lobbyId: id })
      fakeNydus.publish.mockClear()

      lobbyService.cancelCountdown({ client: host.client, lobbyId: id })

      expect(lobbyService.lobbyCountdowns.has(id)).toBe(false)
      expect(lobbyPublishes(id)).toEqual([{ type: 'cancelCountdown' }])
      // The lobby left the list when it started counting down, and belongs back on it now
      expect(listPublishes()).toEqual([{ action: 'add', payload: expect.objectContaining({ id }) }])
      expect([...lobbyService.readyUsers.get(id)!]).toEqual([JOINER_USER.id])

      // The countdown must not go on to load a game after being called off
      await advanceClockBy(5000)
      expect(loadGameRequests).toEqual([])
    })

    test('only the host can call off a countdown', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      lobbyService.startCountdown({ client: host.client, lobbyId: id, force: true })

      expect(() => lobbyService.cancelCountdown({ client: joiner.client, lobbyId: id })).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.NotHost }),
      )
      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
    })

    test('there is nothing to call off in a lobby that is still gathering', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')

      expect(() => lobbyService.cancelCountdown({ client: host.client, lobbyId: id })).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.NotCountingDown }),
      )
    })

    test('a game that is already loading cannot be called off this way', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      lobbyService.loadingLobbies.set(id, new AbortController())

      expect(() => lobbyService.cancelCountdown({ client: host.client, lobbyId: id })).toThrow(
        expect.objectContaining({ code: LobbyServiceErrorCode.NotCountingDown }),
      )
    })
  })

  describe('team arrangement', () => {
    /** Creates a lobby whose player slots are split into two equally sized teams. */
    async function createTeamLobby(gameSubType = 4) {
      return await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TopVsBottom,
        gameSubType,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
    }

    /** Returns the [teamIndex, slotIndex] a user is seated at. */
    function seatOf(id: SbLobbyId, userId: SbUserId): [teamIndex: number, slotIndex: number] {
      const [teamIndex, slotIndex] = findSlotByUserId(lobbyService.lobbies.get(id)!, userId)
      return [teamIndex!, slotIndex!]
    }

    describe('swapTeams', () => {
      test('every occupant ends up in the same seat of the other team', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)
        const [, , joinerSlot] = findSlotByUserId(lobbyService.lobbies.get(id)!, JOINER_USER.id)
        lobbyService.setRace({ client: joiner.client, slotId: joinerSlot!.id, race: 'z' })
        const computerSeat = lobbyService.lobbies.get(id)!.teams[0].slots[3]
        lobbyService.addComputer({ client: host.client, slotId: computerSeat.id })
        const [hostTeam, hostSlot] = seatOf(id, HOST_USER.id)
        const [joinerTeam, joinerSlotIndex] = seatOf(id, JOINER_USER.id)

        lobbyService.swapTeams({ client: host.client, lobbyId: id })

        expect(seatOf(id, HOST_USER.id)).toEqual([1 - hostTeam, hostSlot])
        expect(seatOf(id, JOINER_USER.id)).toEqual([1 - joinerTeam, joinerSlotIndex])
        const lobby = lobbyService.lobbies.get(id)!
        expect(findSlotByUserId(lobby, JOINER_USER.id)[2]!.race).toBe('z')
        expect(lobby.teams[1].slots[3].type).toBe('computer')
        // The host is a copy of their own slot, so it has to follow them across
        expect(lobby.host.id).toBe(findSlotByUserId(lobby, HOST_USER.id)[2]!.id)
      })

      test('the whole rearrangement is published as one diff', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)
        fakeNydus.publish.mockClear()

        lobbyService.swapTeams({ client: host.client, lobbyId: id })

        const published = lobbyPublishes(id)
        expect(published).toHaveLength(1)
        expect(published[0].type).toBe('diff')
        // Every slot of both teams kept its identity and moved, so each is described in place
        expect(published[0].diffEvents.every((event: any) => event.type === 'slotChange')).toBe(
          true,
        )
      })

      test('teams that are not the same size have no seats to swap between', async () => {
        const { id } = await createTeamLobby(3)

        expect(() => lobbyService.swapTeams({ client: host.client, lobbyId: id })).toThrow(
          expect.objectContaining({ code: LobbyServiceErrorCode.InvalidTeamLayout }),
        )
      })

      test('a lobby with a single team has nothing to swap', async () => {
        const { id } = await createLobby(host, 'Listed lobby', 'listed')

        expect(() => lobbyService.swapTeams({ client: host.client, lobbyId: id })).toThrow(
          expect.objectContaining({ code: LobbyServiceErrorCode.InvalidTeamLayout }),
        )
      })

      test('only the host can swap the teams', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)

        expect(() => lobbyService.swapTeams({ client: joiner.client, lobbyId: id })).toThrow(
          expect.objectContaining({ code: LobbyServiceErrorCode.NotHost }),
        )
      })
    })

    describe('shuffleSlots', () => {
      /** Deals the occupants out back to front, so a test knows exactly where everyone lands. */
      const reversed = (occupants: SlotPosition[]) => [...occupants].reverse()
      /** Deals the occupants out in the order they already sit in. */
      const inPlace = (occupants: SlotPosition[]) => occupants

      /** Returns how many people each of a lobby's player teams holds, in layout order. */
      function humansPerTeam(id: SbLobbyId): number[] {
        return lobbyService.lobbies
          .get(id)!
          .teams.filter(team => !team.isObserver)
          .map(team => team.slots.filter(slot => slot.type === 'human').length)
      }

      test('every occupant is dealt a seat, and closed slots stay closed', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)
        await joinLobby(otherHost, id)
        const closedSeat = lobbyService.lobbies.get(id)!.teams[1].slots[3]
        lobbyService.closeSlot({ client: host.client, slotId: closedSeat.id })
        const computerSeat = lobbyService.lobbies.get(id)!.teams[1].slots[2]
        lobbyService.addComputer({ client: host.client, slotId: computerSeat.id })

        const before = lobbyService.lobbies.get(id)!
        const occupantIds = getPlayerSlotPositions(before)
          .map(([teamIndex, slotIndex]) => before.teams[teamIndex].slots[slotIndex])
          .filter(slot => slot.type === 'human' || slot.type === 'computer')
          .map(slot => slot.id)
        // Computers are dealt out along with the people
        expect(occupantIds).toHaveLength(4)

        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })

        // Dealt back to front into the seats taken a team at a time in turn: the first team's
        // first seat, the second team's first, the first team's second, and so on.
        const landings: Array<[occupantId: string, seat: SlotPosition]> = [
          [occupantIds[3], [0, 0]],
          [occupantIds[2], [1, 0]],
          [occupantIds[1], [0, 1]],
          [occupantIds[0], [1, 1]],
        ]
        const after = lobbyService.lobbies.get(id)!
        for (const [occupantId, [teamIndex, slotIndex]] of landings) {
          expect(after.teams[teamIndex].slots[slotIndex].id).toBe(occupantId)
        }
        // The seat the host took out of the lobby is not one of the seats being dealt
        expect(after.teams[1].slots[3].type).toBe('closed')
        expect(getHumanSlots(after)).toHaveLength(3)
        expect(after.bench).toEqual([])
      })

      test.each([
        ['back to front', reversed],
        ['in place', inPlace],
      ])('two people dealt %s still end up on opposing sides', async (_order, shuffleFn) => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)

        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn })

        const [hostTeamIndex] = seatOf(id, HOST_USER.id)
        const [joinerTeamIndex] = seatOf(id, JOINER_USER.id)
        expect(hostTeamIndex).not.toBe(joinerTeamIndex)
        expect(hasOpposingSides(lobbyService.lobbies.get(id)!)).toBe(true)
      })

      test('two people in a team melee lobby end up on opposing teams', async () => {
        const { id } = await lobbyService.createLobby({
          name: 'Team melee lobby',
          map: BIG_GAME_HUNTERS.id,
          gameType: GameType.TeamMelee,
          gameSubType: 2,
          visibility: 'listed',
          user: host.user,
          client: host.client,
        })
        await joinLobby(joiner, id)

        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })

        const [hostTeamIndex] = seatOf(id, HOST_USER.id)
        const [joinerTeamIndex] = seatOf(id, JOINER_USER.id)
        expect(hostTeamIndex).not.toBe(joinerTeamIndex)
        expect(hasOpposingSides(lobbyService.lobbies.get(id)!)).toBe(true)
      })

      test("a UMS lobby deals across the map's forces and leaves its computers alone", async () => {
        asMockedFunction(getMapInfos).mockResolvedValue([UMS_MAP])
        asMockedFunction(reparseMapsAsNeeded).mockResolvedValue([UMS_MAP])
        const { id } = await lobbyService.createLobby({
          name: 'UMS lobby',
          map: UMS_MAP.id,
          gameType: GameType.UseMapSettings,
          visibility: 'listed',
          user: host.user,
          client: host.client,
        })
        await joinLobby(joiner, id)
        const computerSlot = lobbyService.lobbies.get(id)!.teams[2].slots[0]
        expect(computerSlot.type).toBe('umsComputer')

        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })

        const [hostTeamIndex] = seatOf(id, HOST_USER.id)
        const [joinerTeamIndex] = seatOf(id, JOINER_USER.id)
        expect(hostTeamIndex).not.toBe(joinerTeamIndex)
        // The map places its own computers, so they are not seats anyone can be dealt into
        expect(lobbyService.lobbies.get(id)!.teams[2].slots).toEqual([computerSlot])
      })

      test('three people over two teams come out split 2 and 1', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)
        await joinLobby(otherHost, id)

        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })

        expect(humansPerTeam(id).sort()).toEqual([1, 2])
      })

      test('the shuffle is published as one diff', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)
        fakeNydus.publish.mockClear()

        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })

        expect(lobbyPublishes(id).filter(data => data?.type === 'diff')).toHaveLength(1)
      })

      test('a lobby with a single team has nothing to shuffle between', async () => {
        const { id } = await createLobby(host, 'Listed lobby', 'listed')

        expect(() =>
          lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed }),
        ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.InvalidTeamLayout }))
      })

      test('only the host can shuffle', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)

        expect(() =>
          lobbyService.shuffleSlots({ client: joiner.client, lobbyId: id, shuffleFn: reversed }),
        ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.NotHost }))
      })

      /** Returns the shuffle counts the lobby has published, in order. */
      function publishedShuffleCounts(id: SbLobbyId): number[] {
        return lobbyPublishes(id)
          .filter(data => data?.type === 'teamsShuffled')
          .map(data => data.shuffleCount)
      }

      test('each shuffle publishes a running count that later arrivals are told', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)
        fakeNydus.publish.mockClear()

        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })
        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })
        // Dealing everyone back into the same seats is still a shuffle
        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: inPlace })

        expect(publishedShuffleCounts(id)).toEqual([1, 2, 3])
        expect(lobbyService.shuffleCounts.get(id)).toBe(3)

        await joinLobby(otherHost, id)
        await expect(initPayload(otherHost, id)).resolves.toMatchObject({ shuffleCount: 3 })
      })

      test('the shuffle event follows the slot changes of the shuffle', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)
        fakeNydus.publish.mockClear()

        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })

        expect(lobbyPublishes(id).map(data => data?.type)).toEqual(['diff', 'teamsShuffled'])
      })

      test('a lobby that was never shuffled starts its arrivals at zero', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)

        await expect(initPayload(joiner, id)).resolves.toMatchObject({ shuffleCount: 0 })
      })

      test('a rejected shuffle leaves the count alone', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)
        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })
        fakeNydus.publish.mockClear()

        expect(() =>
          lobbyService.shuffleSlots({ client: joiner.client, lobbyId: id, shuffleFn: reversed }),
        ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.NotHost }))

        expect(lobbyService.shuffleCounts.get(id)).toBe(1)
        expect(publishedShuffleCounts(id)).toEqual([])
      })

      test('a single team layout rejects without counting', async () => {
        const single = await createLobby(host, 'Listed lobby', 'listed')

        expect(() =>
          lobbyService.shuffleSlots({
            client: host.client,
            lobbyId: single.id,
            shuffleFn: reversed,
          }),
        ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.InvalidTeamLayout }))
        expect(lobbyService.shuffleCounts.has(single.id)).toBe(false)
      })

      test('computers in a controlled-opens game type reject without counting', async () => {
        const { id } = await lobbyService.createLobby({
          name: 'Controlled lobby',
          map: BIG_GAME_HUNTERS.id,
          gameType: GameType.TeamMelee,
          gameSubType: 2,
          visibility: 'listed',
          user: host.user,
          client: host.client,
        })
        // Fills the empty second team with computers, the only way they exist in team melee
        lobbyService.addComputer({
          client: host.client,
          slotId: lobbyService.lobbies.get(id)!.teams[1].slots[0].id,
        })
        fakeNydus.publish.mockClear()

        expect(() =>
          lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed }),
        ).toThrow(expect.objectContaining({ code: LobbyServiceErrorCode.InvalidTeamLayout }))

        expect(lobbyService.shuffleCounts.has(id)).toBe(false)
        expect(publishedShuffleCounts(id)).toEqual([])
      })

      test('swapping teams does not count as a shuffle', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)
        fakeNydus.publish.mockClear()

        lobbyService.swapTeams({ client: host.client, lobbyId: id })

        expect(lobbyService.shuffleCounts.has(id)).toBe(false)
        expect(publishedShuffleCounts(id)).toEqual([])
      })

      test('the count starts over once a game starts from the lobby', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)
        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })
        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })
        expect(lobbyService.shuffleCounts.get(id)).toBe(2)

        await runCountdown(host)
        expect(lobbyService.shuffleCounts.has(id)).toBe(false)
        endGameFor(host)
        endGameFor(joiner)
        fakeNydus.publish.mockClear()

        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })

        expect(publishedShuffleCounts(id)).toEqual([1])
      })

      test('neither team tool touches who is ready or counts as a settings change', async () => {
        const { id } = await createTeamLobby()
        await joinLobby(joiner, id)
        lobbyService.setReady({ client: joiner.client, lobbyId: id, isReady: true })
        fakeNydus.publish.mockClear()

        lobbyService.swapTeams({ client: host.client, lobbyId: id })
        lobbyService.shuffleSlots({ client: host.client, lobbyId: id, shuffleFn: reversed })

        expect([...lobbyService.readyUsers.get(id)!]).toEqual([JOINER_USER.id])
        expect(lobbyPublishes(id).some(data => data?.type === 'settingsChange')).toBe(false)
      })
    })
  })

  describe('series history', () => {
    const GAME_ID = 'test-game-id'

    /** A game's record as the games code leaves it once its results have been reconciled. */
    function reconciledRecord(
      results: Array<[SbUserId, ReconciledResult]>,
      gameLength: number | null = 480000,
    ): GameRecord {
      return {
        id: GAME_ID,
        gameLength,
        results: results.map(([userId, result]): [SbUserId, ReconciledPlayerResult] => [
          userId,
          { result, race: 'p', apm: 100 },
        ]),
      } as GameRecord
    }

    /** Creates a lobby with two teams, seats the host and joiner in it, and plays a game. */
    async function playGame() {
      const { id } = await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TopVsBottom,
        gameSubType: 4,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
      await joinLobby(joiner, id)
      await runCountdown(host)
      return id
    }

    /** Ends the game `playGame` started for everyone in it, regrouping the lobby. */
    async function endGame() {
      endGameFor(host)
      endGameFor(joiner)
      await flushAsync()
    }

    /** Returns everything published on a lobby's channel about the games it has played. */
    function seriesUpdates(id: SbLobbyId): any[] {
      return lobbyPublishes(id).filter(data => data?.type === 'seriesGameUpdated')
    }

    test('a launched game records the sides that played it, and nothing else', async () => {
      const { id } = await lobbyService.createLobby({
        name: 'Team lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TopVsBottom,
        gameSubType: 4,
        allowObservers: true,
        visibility: 'listed',
        user: host.user,
        client: host.client,
      })
      await joinLobby(joiner, id)
      await joinLobby(lister, id)
      const seated = lobbyService.lobbies.get(id)!
      const [, , joinerSlot] = findSlotByUserId(seated, JOINER_USER.id)
      lobbyService.setRace({ client: joiner.client, slotId: joinerSlot!.id, race: 'z' })
      const [, , listerSlot] = findSlotByUserId(seated, LISTER_USER.id)
      lobbyService.makeObserver({ client: host.client, slotId: listerSlot!.id })
      const [hostTeamIndex] = findSlotByUserId(lobbyService.lobbies.get(id)!, HOST_USER.id)
      const computerSeat = lobbyService.lobbies.get(id)!.teams[hostTeamIndex!].slots[3]
      lobbyService.addComputer({ client: host.client, slotId: computerSeat.id })

      await runCountdown(host)

      const { teams } = lobbyService.runStates.get(id)!
      // Both sides, with only the seats someone is actually in: the observer is on nobody's side,
      // and the open seats have nobody to record.
      expect(teams).toEqual([
        {
          teamId: 1,
          name: 'Top',
          players: [
            { type: 'human', userId: HOST_USER.id, race: 'r' },
            { type: 'computer', race: 'r' },
          ],
        },
        {
          teamId: 2,
          name: 'Bottom',
          players: [{ type: 'human', userId: JOINER_USER.id, race: 'z' }],
        },
      ])
      expect(lobbyService.runStates.get(id)!.mapId).toBe(BIG_GAME_HUNTERS.id)
    })

    test("a computer is recorded as one of its team's players", async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      const openSeat = lobbyService.lobbies.get(id)!.teams[0].slots[1]
      lobbyService.addComputer({ client: host.client, slotId: openSeat.id })
      const computerSlot = lobbyService.lobbies.get(id)!.teams[0].slots[1]
      lobbyService.setRace({ client: host.client, slotId: computerSlot.id, race: 't' })

      await runCountdown(host)

      expect(lobbyService.runStates.get(id)!.teams).toEqual([
        {
          teamId: 0,
          players: [
            { type: 'human', userId: HOST_USER.id, race: 'r' },
            { type: 'computer', race: 't' },
          ],
        },
      ])
    })

    test('regrouping records the finished game and hands it to the lobby', async () => {
      const id = await playGame()
      fakeNydus.publish.mockClear()

      await endGame()

      const expected = {
        gameId: GAME_ID,
        mapId: BIG_GAME_HUNTERS.id,
        teams: [
          {
            teamId: 1,
            name: 'Top',
            players: [{ type: 'human', userId: HOST_USER.id, race: 'r' }],
          },
          {
            teamId: 2,
            name: 'Bottom',
            players: [{ type: 'human', userId: JOINER_USER.id, race: 'r' }],
          },
        ],
      }
      // No outcome yet: the game's results are settled after it ends, if they ever are
      expect(lobbyService.series.get(id)).toEqual([expected])
      expect(lobbyPublishes(id)).toContainEqual({ type: 'regroup', game: expected })
      expect(seriesUpdates(id)).toEqual([])
    })

    test('a lobby hands its whole history to whoever joins it', async () => {
      const id = await playGame()
      await endGame()

      await joinLobby(otherHost, id)

      expect((await initPayload(otherHost, id)).series).toEqual([
        expect.objectContaining({ gameId: GAME_ID }),
      ])
    })

    test('a reconciled game records how everyone fared and is announced to the lobby', async () => {
      const id = await playGame()
      const [hostTeamIndex] = findSlotByUserId(lobbyService.lobbies.get(id)!, HOST_USER.id)
      const hostTeamId = lobbyService.lobbies.get(id)!.teams[hostTeamIndex!].teamId
      await endGame()
      fakeNydus.publish.mockClear()
      asMockedFunction(getGameRecord).mockResolvedValue(
        reconciledRecord([
          [HOST_USER.id, 'win'],
          [JOINER_USER.id, 'loss'],
        ]),
      )

      gameLifecycleEvents.emit('gameReconciled', { gameId: GAME_ID })
      await flushAsync()

      const result = {
        outcomes: [
          { userId: HOST_USER.id, result: 'win' },
          { userId: JOINER_USER.id, result: 'loss' },
        ],
        durationMs: 480000,
      }
      expect(lobbyPublishes(id)).toEqual([{ type: 'seriesGameUpdated', gameId: GAME_ID, result }])
      expect(lobbyService.series.get(id)![0].result).toEqual(result)
      expect(findSeriesGameWinner(lobbyService.series.get(id)![0])).toEqual({
        kind: 'team',
        teamId: hostTeamId,
        name: 'Top',
      })
      // Nothing is waiting on this game any more
      expect(lobbyService.seriesGameLobbies.has(GAME_ID)).toBe(false)
    })

    test('a melee game names the player who won it', async () => {
      const { id } = await createLobby(host, 'Listed lobby', 'listed')
      await joinLobby(joiner, id)
      await runCountdown(host)
      await endGame()
      asMockedFunction(getGameRecord).mockResolvedValue(
        reconciledRecord([
          [HOST_USER.id, 'win'],
          [JOINER_USER.id, 'loss'],
        ]),
      )

      gameLifecycleEvents.emit('gameReconciled', { gameId: GAME_ID })
      await flushAsync()

      // A melee lobby seats everyone on one side, so the win belongs to a person rather than to
      // the side they all sit on
      expect(lobbyService.series.get(id)![0].teams).toHaveLength(1)
      expect(lobbyService.series.get(id)![0].result!.outcomes).toEqual([
        { userId: HOST_USER.id, result: 'win' },
        { userId: JOINER_USER.id, result: 'loss' },
      ])
      expect(findSeriesGameWinner(lobbyService.series.get(id)![0])).toEqual({
        kind: 'player',
        userId: HOST_USER.id,
      })
    })

    test('a game no seated player won has no winner', async () => {
      const id = await playGame()
      await endGame()
      fakeNydus.publish.mockClear()
      // The winner was a computer, or someone who has since left: nobody the lobby recorded won it
      asMockedFunction(getGameRecord).mockResolvedValue(
        reconciledRecord([
          [HOST_USER.id, 'loss'],
          [JOINER_USER.id, 'loss'],
        ]),
      )

      gameLifecycleEvents.emit('gameReconciled', { gameId: GAME_ID })
      await flushAsync()

      expect(lobbyService.series.get(id)![0].result).toEqual({
        outcomes: [
          { userId: HOST_USER.id, result: 'loss' },
          { userId: JOINER_USER.id, result: 'loss' },
        ],
        durationMs: 480000,
      })
      expect(findSeriesGameWinner(lobbyService.series.get(id)![0])).toBeUndefined()
      expect(seriesUpdates(id)).toHaveLength(1)
    })

    test('winners on both sides leave the winner unknown', async () => {
      const id = await playGame()
      await endGame()
      asMockedFunction(getGameRecord).mockResolvedValue(
        reconciledRecord([
          [HOST_USER.id, 'win'],
          [JOINER_USER.id, 'win'],
        ]),
      )

      gameLifecycleEvents.emit('gameReconciled', { gameId: GAME_ID })
      await flushAsync()

      expect(lobbyService.series.get(id)![0].result!.durationMs).toBe(480000)
      expect(findSeriesGameWinner(lobbyService.series.get(id)![0])).toBeUndefined()
    })

    test('a game whose results have not settled keeps no outcome', async () => {
      const id = await playGame()
      await endGame()

      // The record exists but nothing has reconciled it yet
      asMockedFunction(getGameRecord).mockResolvedValue(reconciledRecord([], null))
      gameLifecycleEvents.emit('gameReconciled', { gameId: GAME_ID })
      await flushAsync()

      expect(lobbyService.series.get(id)![0].result).toBeUndefined()
      expect(seriesUpdates(id)).toEqual([])
      // The lobby is still waiting on it
      expect(lobbyService.seriesGameLobbies.get(GAME_ID)).toBe(id)
    })

    test('a game that reconciled before the lobby regrouped is filled in without a signal', async () => {
      const id = await playGame()
      asMockedFunction(getGameRecord).mockResolvedValue(
        reconciledRecord([
          [HOST_USER.id, 'win'],
          [JOINER_USER.id, 'loss'],
        ]),
      )

      await endGame()

      expect(lobbyService.series.get(id)![0].result).toEqual({
        outcomes: [
          { userId: HOST_USER.id, result: 'win' },
          { userId: JOINER_USER.id, result: 'loss' },
        ],
        durationMs: 480000,
      })
      expect(seriesUpdates(id)).toHaveLength(1)
    })

    test('an outcome that is already recorded is never announced twice', async () => {
      const id = await playGame()
      await endGame()
      asMockedFunction(getGameRecord).mockResolvedValue(
        reconciledRecord([
          [HOST_USER.id, 'win'],
          [JOINER_USER.id, 'loss'],
        ]),
      )
      gameLifecycleEvents.emit('gameReconciled', { gameId: GAME_ID })
      await flushAsync()
      expect(seriesUpdates(id)).toHaveLength(1)
      fakeNydus.publish.mockClear()

      // A game can be offered here twice - the regroup looks it up, and reconciliation announces it
      lobbyService.seriesGameLobbies.set(GAME_ID, id)
      gameLifecycleEvents.emit('gameReconciled', { gameId: GAME_ID })
      await flushAsync()

      expect(seriesUpdates(id)).toEqual([])
      expect(lobbyService.seriesGameLobbies.has(GAME_ID)).toBe(false)
    })

    test('a reconciled game no lobby is waiting on is ignored', async () => {
      const id = await playGame()
      await endGame()
      fakeNydus.publish.mockClear()

      gameLifecycleEvents.emit('gameReconciled', { gameId: 'a-different-game' })
      await flushAsync()

      expect(lobbyPublishes(id)).toEqual([])
    })

    test('a closed lobby forgets the games it played and the ones it was waiting on', async () => {
      const id = await playGame()
      await endGame()
      expect(lobbyService.series.get(id)).toHaveLength(1)
      expect(lobbyService.seriesGameLobbies.get(GAME_ID)).toBe(id)

      lobbyService.leaveLobby({ client: host.client })
      lobbyService.leaveLobby({ client: joiner.client })

      expect(lobbyService.lobbies.has(id)).toBe(false)
      expect(lobbyService.series.has(id)).toBe(false)
      expect(lobbyService.seriesGameLobbies.has(GAME_ID)).toBe(false)
    })
  })

  describe('best-of series', () => {
    const H = HOST_USER.id
    const J = JOINER_USER.id
    const OH = OTHER_HOST_USER.id
    /** Who plays each game of a lobby with the host on top and the joiner on the bottom. */
    const PLAYED: [SbUserId[], SbUserId[]] = [[H], [J]]

    /** The record each game reconciles to, once a test has settled it. */
    let records: Map<string, GameRecord>
    let gameCount: number

    beforeEach(() => {
      records = new Map()
      gameCount = 0
      loadGameMock.mockImplementation(async request => {
        loadGameRequests.push(request)
        gameCount += 1
        return Result.ok({ gameId: `game-${gameCount}` })
      })
      asMockedFunction(getGameRecord).mockImplementation(async gameId => records.get(gameId))
    })

    function codeError(code: LobbyServiceErrorCode) {
      return expect.objectContaining({ code })
    }

    /** Creates a top vs bottom lobby with the host on top and the joiner on the bottom. */
    async function createTeamLobby() {
      const { id } = await lobbyService.createLobby({
        name: 'Best-of lobby',
        map: BIG_GAME_HUNTERS.id,
        gameType: GameType.TopVsBottom,
        gameSubType: 4,
        allowObservers: true,
        user: host.user,
        client: host.client,
      })
      await joinLobby(joiner, id)
      return id
    }

    function startBestOf(
      sides: [SbUserId[], SbUserId[]] = [[H], [J]],
      {
        length = 3,
        title,
        playAll,
      }: { length?: number | null; title?: string; playAll?: boolean } = {},
    ) {
      lobbyService.startBestOf({ client: host.client, length, title, sides, playAll })
    }

    /** Runs the countdown and launches the lobby's next game, returning its id. */
    async function launchGame(id: SbLobbyId): Promise<string> {
      await runCountdown(host)
      return lobbyService.runStates.get(id)!.gameId
    }

    /** Ends a game for everyone who played it, regrouping the lobby. */
    async function endGame(gameId: string, players = [host, joiner]) {
      for (const player of players) {
        endGameFor(player, gameId)
      }
      await flushAsync()
    }

    /** Settles a game's results the way reconciliation does once it is done. */
    async function settle(gameId: string, results: Array<[SbUserId, ReconciledResult]>) {
      records.set(gameId, {
        id: gameId,
        gameLength: 480000,
        results: results.map(([userId, result]): [SbUserId, ReconciledPlayerResult] => [
          userId,
          { result, race: 'p', apm: 100 },
        ]),
      } as GameRecord)
      gameLifecycleEvents.emit('gameReconciled', { gameId })
      await flushAsync()
    }

    /** Plays a whole game between `players`, won by `winner` (or by nobody). */
    async function playGame(id: SbLobbyId, winner?: SbUserId, players = [host, joiner]) {
      const gameId = await launchGame(id)
      await endGame(gameId, players)
      await settle(
        gameId,
        players.map(({ user }) => [user.userId, user.userId === winner ? 'win' : 'loss']),
      )
      return gameId
    }

    function bestOfEvents(id: SbLobbyId): any[] {
      return lobbyPublishes(id).filter(data => String(data?.type).startsWith('bestOf'))
    }

    function runningBestOf(id: SbLobbyId) {
      return lobbyService.bestOfs.get(id)!.at(-1)!
    }

    function lastLoadRequest(): GameLoadRequest {
      return loadGameRequests.at(-1)!
    }

    function forceStart() {
      lobbyService.startCountdown({ client: host.client, force: true })
    }

    test('starting one refuses a bad length, title, or sides', async () => {
      const id = await createTeamLobby()
      const start = (length: number, title: string | undefined, sides: [SbUserId[], SbUserId[]]) =>
        lobbyService.startBestOf({ client: host.client, lobbyId: id, length, title, sides })
      const invalid = codeError(LobbyServiceErrorCode.InvalidBestOf)

      for (const length of [0, 100, 101, 1.5, -1]) {
        expect(() => start(length, undefined, [[H], [J]])).toThrow(invalid)
      }
      expect(() => start(3, 'x'.repeat(51), [[H], [J]])).toThrow(invalid)
      expect(() => start(3, undefined, [[], [J]])).toThrow(invalid)
      expect(() =>
        start(3, undefined, [[H, ...[10, 11, 12, 13, 14, 15, 16, 17].map(makeSbUserId)], [J]]),
      ).toThrow(invalid)
      expect(() => start(3, undefined, [[H, H], [J]])).toThrow(invalid)
      expect(() => start(3, undefined, [[H], [J, H]])).toThrow(invalid)
      // Everyone on a side has to be in the lobby
      expect(() => start(3, undefined, [[H], [OH]])).toThrow(invalid)

      expect(lobbyService.bestOfs.get(id) ?? []).toEqual([])
      expect(bestOfEvents(id)).toEqual([])
    })

    test('starting one tells the lobby, and anyone joining later is handed it', async () => {
      const id = await createTeamLobby()
      await joinLobby(lister, id)
      fakeNydus.publish.mockClear()

      startBestOf([[H], [J, LISTER_USER.id]], { length: 5, title: '  Grand final  ' })

      const expected = {
        id: expect.any(String),
        title: 'Grand final',
        length: 5,
        sides: [[H], [J, LISTER_USER.id]],
        games: [],
      }
      expect(bestOfEvents(id)).toEqual([{ type: 'bestOfStarted', bestOf: expected }])

      await joinLobby(otherHost, id)
      expect((await initPayload(otherHost, id)).bestOfs).toEqual([expected])
    })

    test('a blank title is no title', async () => {
      const id = await createTeamLobby()

      startBestOf([[H], [J]], { title: '   ' })

      expect(runningBestOf(id)).not.toHaveProperty('title')
    })

    test("starting one keeps its caster overlay's lines trimmed, and blank ones as none", async () => {
      const id = await createTeamLobby()
      const logo = { url: 'https://cdn.example.com/logo.png', fileName: 'brand.svg' }

      lobbyService.startBestOf({
        client: host.client,
        length: 3,
        sides: [[H], [J]],
        line1: '   ',
        line2: '  Casters  Alice & Bob  ',
        logo,
      })

      expect(runningBestOf(id).overlay).toEqual({ line2: 'Casters  Alice & Bob', logo })
      expect(bestOfEvents(id)).toEqual([
        {
          type: 'bestOfStarted',
          bestOf: expect.objectContaining({ overlay: { line2: 'Casters  Alice & Bob', logo } }),
        },
      ])
      await launchGame(id)
      expect(lastLoadRequest().bestOf).toEqual(
        expect.objectContaining({ lines: ['Casters  Alice & Bob'], logoUrl: logo.url }),
      )
    })

    test('a series with no caster overlay has none, and launches without one', async () => {
      const id = await createTeamLobby()

      lobbyService.startBestOf({
        client: host.client,
        length: 3,
        sides: [[H], [J]],
        line1: '',
        line2: ' ',
      })

      expect(runningBestOf(id)).not.toHaveProperty('overlay')
      await launchGame(id)
      expect(lastLoadRequest().bestOf).not.toHaveProperty('lines')
      expect(lastLoadRequest().bestOf).not.toHaveProperty('logoUrl')
    })

    test('starting or changing one refuses a caster overlay line over the limit', async () => {
      const id = await createTeamLobby()
      const invalid = codeError(LobbyServiceErrorCode.InvalidBestOf)
      const tooLong = 'x'.repeat(61)
      const start = (line1?: string, line2?: string) =>
        lobbyService.startBestOf({
          client: host.client,
          length: 3,
          sides: [[H], [J]],
          line1,
          line2,
        })

      expect(() => start(tooLong)).toThrow(invalid)
      expect(() => start(undefined, tooLong)).toThrow(invalid)
      expect(() =>
        lobbyService.checkStartBestOf({
          client: host.client,
          length: 3,
          sides: [[H], [J]],
          line1: tooLong,
        }),
      ).toThrow(invalid)
      expect(lobbyService.bestOfs.get(id) ?? []).toEqual([])

      // Trimming happens before the limit applies
      start(`  ${'x'.repeat(60)}  `)
      expect(runningBestOf(id).overlay).toEqual({ line1: 'x'.repeat(60) })

      expect(() => lobbyService.updateBestOf({ client: host.client, line2: tooLong })).toThrow(
        invalid,
      )
      expect(runningBestOf(id).overlay).toEqual({ line1: 'x'.repeat(60) })
    })

    test("starting or changing one refuses a title or line with characters it can't have", async () => {
      const id = await createTeamLobby()
      const invalid = codeError(LobbyServiceErrorCode.InvalidBestOf)
      const cp = (codePoint: number) => String.fromCodePoint(codePoint)
      const refused = [
        ['a lone surrogate', `Grand${cp(0xd83c)} final`],
        ['a control character', `Grand${cp(0x07)} final`],
        ['a line break', `Grand${cp(0x0a)}final`],
        ['a bidi override', `Grand${cp(0x202e)} final`],
      ]
      const start = (params: { title?: string; line1?: string; line2?: string }) =>
        lobbyService.startBestOf({ client: host.client, length: 3, sides: [[H], [J]], ...params })

      for (const [what, text] of refused) {
        expect(() => start({ title: text }), `title with ${what}`).toThrow(invalid)
        expect(() => start({ line1: text }), `line 1 with ${what}`).toThrow(invalid)
        expect(() => start({ line2: text }), `line 2 with ${what}`).toThrow(invalid)
      }
      expect(lobbyService.bestOfs.get(id) ?? []).toEqual([])

      // A title and lines of emoji are counted in code points, up to their limits
      expect(() => start({ title: '🏆'.repeat(51) })).toThrow(invalid)
      expect(() => start({ line1: '🎙'.repeat(61) })).toThrow(invalid)
      start({ title: '🏆'.repeat(50), line1: '🎙'.repeat(60) })
      expect(runningBestOf(id).title).toBe('🏆'.repeat(50))
      expect(runningBestOf(id).overlay).toEqual({ line1: '🎙'.repeat(60) })

      for (const [what, text] of refused) {
        expect(
          () => lobbyService.updateBestOf({ client: host.client, title: text }),
          `new title with ${what}`,
        ).toThrow(invalid)
        expect(
          () => lobbyService.updateBestOf({ client: host.client, line2: text }),
          `new line 2 with ${what}`,
        ).toThrow(invalid)
      }
      expect(runningBestOf(id).title).toBe('🏆'.repeat(50))
      expect(runningBestOf(id).overlay).toEqual({ line1: '🎙'.repeat(60) })
    })

    test("the host can change the caster overlay's lines and logo, leaving the rest", async () => {
      const id = await createTeamLobby()
      const logo = { url: 'https://cdn.example.com/a.png', fileName: 'a.png' }
      lobbyService.startBestOf({
        client: host.client,
        length: 3,
        title: 'Final',
        sides: [[H], [J]],
        line1: 'Casters  Alice',
        line2: 'Observer  Carol',
      })
      fakeNydus.publish.mockClear()

      lobbyService.updateBestOf({ client: host.client, line1: '  Casters  Bob ', logo })
      expect(runningBestOf(id).overlay).toEqual({
        line1: 'Casters  Bob',
        line2: 'Observer  Carol',
        logo,
      })
      expect(bestOfEvents(id)).toEqual([
        {
          type: 'bestOfUpdated',
          bestOf: expect.objectContaining({
            title: 'Final',
            overlay: { line1: 'Casters  Bob', line2: 'Observer  Carol', logo },
          }),
        },
      ])

      lobbyService.updateBestOf({ client: host.client, line1: null, line2: '' })
      expect(runningBestOf(id).overlay).toEqual({ logo })

      lobbyService.updateBestOf({ client: host.client, logo: null })
      expect(runningBestOf(id)).not.toHaveProperty('overlay')
      expect(runningBestOf(id).title).toBe('Final')
    })

    test('replacing a logo moves every series showing it to the new one', async () => {
      const id = await createTeamLobby()
      const oldLogo = { url: 'https://cdn.example.com/old.png', fileName: 'old.png' }
      const newLogo = { url: 'https://cdn.example.com/new.png', fileName: 'new.png' }
      lobbyService.startBestOf({
        client: host.client,
        length: 1,
        sides: [[H], [J]],
        line1: 'Line',
        logo: oldLogo,
      })
      await playGame(id, H)
      lobbyService.startBestOf({ client: host.client, length: 3, sides: [[H], [J]], logo: oldLogo })
      fakeNydus.publish.mockClear()

      lobbyService.replaceBestOfLogo(oldLogo.url, newLogo)

      const [ended, running] = lobbyService.bestOfs.get(id)!
      expect(ended.overlay).toEqual({ line1: 'Line', logo: newLogo })
      expect(running.overlay).toEqual({ logo: newLogo })
      // Only the running one is announced
      expect(bestOfEvents(id)).toEqual([
        { type: 'bestOfUpdated', bestOf: expect.objectContaining({ overlay: { logo: newLogo } }) },
      ])

      lobbyService.replaceBestOfLogo(newLogo.url, undefined)
      expect(lobbyService.bestOfs.get(id)![0].overlay).toEqual({ line1: 'Line' })
      expect(runningBestOf(id)).not.toHaveProperty('overlay')
    })

    test('only one can run at a time', async () => {
      const id = await createTeamLobby()
      startBestOf()

      expect(() => startBestOf()).toThrow(codeError(LobbyServiceErrorCode.BestOfAlreadyRunning))
      expect(lobbyService.bestOfs.get(id)).toHaveLength(1)
    })

    test('a game launched during one belongs to it, and its load says where it stands', async () => {
      const id = await createTeamLobby()
      startBestOf([[H], [J]], { title: 'Final' })

      const first = await playGame(id, J)
      expect(loadGameRequests[0].bestOf).toEqual({
        title: 'Final',
        length: 3,
        gameNumber: 1,
        sides: [
          { players: [H], score: 0 },
          { players: [J], score: 0 },
        ],
      })
      fakeNydus.publish.mockClear()

      const second = await launchGame(id)

      expect(lastLoadRequest().bestOf).toEqual({
        title: 'Final',
        length: 3,
        gameNumber: 2,
        sides: [
          { players: [H], score: 0 },
          { players: [J], score: 1 },
        ],
      })
      expect(runningBestOf(id).games).toEqual([
        { gameId: first, players: PLAYED, status: 'won', winner: 1 },
        { gameId: second, players: PLAYED, status: 'pending' },
      ])
      expect(
        lobbyPublishes(id)
          .filter(data => data?.type === 'gameStarted' || data?.type === 'bestOfUpdated')
          .map(data => data.type),
      ).toEqual(['gameStarted', 'bestOfUpdated'])
    })

    test('games with no best-of running are left alone', async () => {
      const id = await createTeamLobby()

      await playGame(id, H)
      expect(loadGameRequests[0]).not.toHaveProperty('bestOf')

      // A game from before the series whose results settle once it has started doesn't join it
      const earlier = await launchGame(id)
      await endGame(earlier)
      startBestOf()
      await settle(earlier, [
        [H, 'win'],
        [J, 'loss'],
      ])

      expect(runningBestOf(id).games).toEqual([])
      expect(bestOfEvents(id).map(event => event.type)).toEqual(['bestOfStarted'])
    })

    test("a game can't start while the seats don't hold the sides", async () => {
      const id = await createTeamLobby()
      startBestOf()
      const mismatch = codeError(LobbyServiceErrorCode.BestOfRosterMismatch)

      // Someone on neither side is seated as a player
      await joinLobby(otherHost, id)
      expect(forceStart).toThrow(mismatch)
      lobbyService.leaveLobby({ client: otherHost.client })

      // A side's only member observing instead of playing, which a computer doesn't stand in for
      const seated = lobbyService.lobbies.get(id)!
      const [joinerTeamIndex, , joinerSlot] = findSlotByUserId(seated, J)
      const computerSeat = seated.teams[joinerTeamIndex!].slots.find(slot => slot.type === 'open')!
      lobbyService.addComputer({ client: host.client, slotId: computerSeat.id })
      lobbyService.makeObserver({ client: host.client, slotId: joinerSlot!.id })
      expect(forceStart).toThrow(rosterError('Team 2 has nobody seated'))
      expect(lobbyService.lobbyCountdowns.has(id)).toBe(false)

      // With every person on one team, any split of them between the sides is a game between them
      const observing = lobbyService.lobbies.get(id)!
      const [hostTeamIndex] = findSlotByUserId(observing, H)
      const [, , observerSlot] = findSlotByUserId(observing, J)
      const topSeat = observing.teams[hostTeamIndex!].slots.find(slot => slot.type === 'open')!
      lobbyService.moveSlot({
        client: host.client,
        fromSlotId: observerSlot!.id,
        toSlotId: topSeat.id,
      })
      forceStart()
      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
    })

    test("a game can't start with both sides' players on one team of several", async () => {
      const id = await createTeamLobby()
      await joinLobby(otherHost, id)
      await joinLobby(lister, id)
      const lobby = lobbyService.lobbies.get(id)!
      const [hostTeamIndex] = findSlotByUserId(lobby, H)
      const teammate = lobby.teams[hostTeamIndex!].slots.find(
        slot => slot.type === 'human' && slot.userId !== H,
      )!.userId!
      const opponents = [J, OH, LISTER_USER.id].filter(userId => userId !== teammate)

      startBestOf([
        [H, opponents[0]],
        [teammate, opponents[1]],
      ])
      expect(forceStart).toThrow(codeError(LobbyServiceErrorCode.BestOfRosterMismatch))

      lobbyService.endBestOf({ client: host.client })
      startBestOf([[H, teammate], opponents])
      forceStart()
      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
    })

    test("a game can't start while the one before it has no result", async () => {
      const id = await createTeamLobby()
      startBestOf()
      const first = await launchGame(id)
      await endGame(first)

      expect(forceStart).toThrow(codeError(LobbyServiceErrorCode.BestOfGamePending))

      await settle(first, [
        [H, 'win'],
        [J, 'loss'],
      ])
      forceStart()
      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
    })

    test('a side winning a majority of its games ends it', async () => {
      const id = await createTeamLobby()
      startBestOf()
      const first = await playGame(id, H)
      const second = await launchGame(id)
      await endGame(second)
      fakeNydus.publish.mockClear()

      await settle(second, [
        [H, 'win'],
        [J, 'loss'],
      ])

      expect(lobbyPublishes(id).map(data => data.type)).toEqual([
        'seriesGameUpdated',
        'bestOfEnded',
      ])
      expect(bestOfEvents(id)).toEqual([
        {
          type: 'bestOfEnded',
          bestOf: expect.objectContaining({
            games: [
              { gameId: first, players: PLAYED, status: 'won', winner: 0 },
              { gameId: second, players: PLAYED, status: 'won', winner: 0 },
            ],
            outcome: { kind: 'won', winner: 0 },
          }),
        },
      ])

      // The lobby's games are its own again
      await launchGame(id)
      expect(lastLoadRequest()).not.toHaveProperty('bestOf')
      expect(lobbyService.bestOfs.get(id)![0].games).toHaveLength(2)
    })

    test('a game neither side (or both) won counts for nobody', async () => {
      const id = await createTeamLobby()
      startBestOf()
      const first = await playGame(id)
      expect(bestOfEvents(id).at(-1)).toEqual({
        type: 'bestOfUpdated',
        bestOf: expect.objectContaining({
          games: [{ gameId: first, players: PLAYED, status: 'noWinner' }],
        }),
      })

      const second = await launchGame(id)
      await endGame(second)
      await settle(second, [
        [H, 'win'],
        [J, 'win'],
      ])

      expect(runningBestOf(id).games).toEqual([
        { gameId: first, players: PLAYED, status: 'noWinner' },
        { gameId: second, players: PLAYED, status: 'noWinner' },
      ])
      expect(runningBestOf(id).outcome).toBeUndefined()
      // The game is replayed under the same number
      await launchGame(id)
      expect(lastLoadRequest().bestOf).toMatchObject({
        gameNumber: 1,
        sides: [{ score: 0 }, { score: 0 }],
      })
    })

    test('the host can stop counting a game with no result, and the series goes on', async () => {
      const id = await createTeamLobby()
      startBestOf()
      const first = await launchGame(id)
      await endGame(first)
      fakeNydus.publish.mockClear()

      const notCounted = { status: 'notCounted' } as const
      lobbyService.setBestOfGameResult({ client: host.client, gameId: first, result: notCounted })

      expect(bestOfEvents(id)).toEqual([
        {
          type: 'bestOfCorrected',
          bestOf: expect.objectContaining({
            games: [{ gameId: first, players: PLAYED, status: 'notCounted' }],
          }),
          correction: { kind: 'gameResult', gameId: first, result: notCounted },
          reopened: false,
        },
      ])
      expect(lobbyService.bestOfLaunchSides.has(first)).toBe(false)
      expect(() =>
        lobbyService.setBestOfGameResult({
          client: host.client,
          gameId: first,
          result: notCounted,
        }),
      ).toThrow(codeError(LobbyServiceErrorCode.InvalidBestOf))
      expect(() =>
        lobbyService.setBestOfGameResult({
          client: host.client,
          gameId: 'some-other-game',
          result: notCounted,
        }),
      ).toThrow(codeError(LobbyServiceErrorCode.BestOfResultNotFound))

      // A result that turns up afterwards changes nothing
      fakeNydus.publish.mockClear()
      await settle(first, [
        [H, 'win'],
        [J, 'loss'],
      ])
      expect(lobbyService.series.get(id)![0].result).toBeDefined()
      expect(bestOfEvents(id)).toEqual([])
      expect(runningBestOf(id).games).toEqual([
        { gameId: first, players: PLAYED, status: 'notCounted' },
      ])

      const second = await launchGame(id)
      expect(lastLoadRequest().bestOf).toMatchObject({ gameNumber: 1 })
      expect(runningBestOf(id).games).toEqual([
        { gameId: first, players: PLAYED, status: 'notCounted' },
        { gameId: second, players: PLAYED, status: 'pending' },
      ])
    })

    test('the host can end it early, which stops counting its unsettled games', async () => {
      const id = await createTeamLobby()
      startBestOf()
      const first = await playGame(id, J)
      const second = await launchGame(id)
      await endGame(second)
      fakeNydus.publish.mockClear()

      lobbyService.endBestOf({ client: host.client })

      expect(bestOfEvents(id)).toEqual([
        {
          type: 'bestOfEnded',
          bestOf: expect.objectContaining({
            games: [
              { gameId: first, players: PLAYED, status: 'won', winner: 1 },
              { gameId: second, players: PLAYED, status: 'notCounted' },
            ],
            outcome: { kind: 'unfinished' },
          }),
        },
      ])

      const noneRunning = codeError(LobbyServiceErrorCode.NoBestOfRunning)
      expect(() => lobbyService.endBestOf({ client: host.client })).toThrow(noneRunning)
      expect(() => lobbyService.updateBestOf({ client: host.client, title: 'x' })).toThrow(
        noneRunning,
      )

      // The game it was waiting on no longer holds up the next one, and its result changes nothing
      fakeNydus.publish.mockClear()
      await settle(second, [
        [H, 'win'],
        [J, 'loss'],
      ])
      expect(bestOfEvents(id)).toEqual([])
      forceStart()
      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
    })

    test('the host can retitle it and substitute a player, and the score stays with the side', async () => {
      const id = await createTeamLobby()
      startBestOf([[H], [J]], { title: 'Final' })
      await playGame(id, J)
      fakeNydus.publish.mockClear()

      lobbyService.updateBestOf({ client: host.client, title: 'Grand final' })
      expect(bestOfEvents(id)).toEqual([
        {
          type: 'bestOfUpdated',
          bestOf: expect.objectContaining({ title: 'Grand final', sides: [[H], [J]] }),
        },
      ])
      lobbyService.updateBestOf({ client: host.client, title: null })
      expect(runningBestOf(id)).not.toHaveProperty('title')
      expect(() => lobbyService.updateBestOf({ client: host.client })).toThrow(
        codeError(LobbyServiceErrorCode.InvalidBestOf),
      )

      lobbyService.leaveLobby({ client: joiner.client })
      await joinLobby(otherHost, id)
      // Someone already on a side can stay on it after leaving, but anyone added must be here
      lobbyService.updateBestOf({ client: host.client, sides: [[H], [J]] })
      expect(() =>
        lobbyService.updateBestOf({ client: host.client, sides: [[H], [LISTER_USER.id]] }),
      ).toThrow(codeError(LobbyServiceErrorCode.InvalidBestOf))
      expect(forceStart).toThrow(codeError(LobbyServiceErrorCode.BestOfRosterMismatch))

      lobbyService.updateBestOf({ client: host.client, sides: [[H], [OH]] })
      expect(runningBestOf(id).sides).toEqual([[H], [OH]])
      expect(runningBestOf(id).length).toBe(3)

      const second = await launchGame(id)
      expect(lastLoadRequest().bestOf).toEqual({
        length: 3,
        gameNumber: 2,
        sides: [
          { players: [H], score: 0 },
          { players: [OH], score: 1 },
        ],
      })
      await endGame(second, [host, otherHost])
      await settle(second, [
        [H, 'loss'],
        [OH, 'win'],
      ])

      expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 1 })
    })

    test('a game counts for the sides it launched with, however they were changed since', async () => {
      const id = await createTeamLobby()
      startBestOf()
      const first = await launchGame(id)
      await endGame(first)

      lobbyService.updateBestOf({ client: host.client, sides: [[J], [H]] })
      await settle(first, [
        [H, 'win'],
        [J, 'loss'],
      ])

      expect(runningBestOf(id).games).toEqual([
        { gameId: first, players: PLAYED, status: 'won', winner: 0 },
      ])
    })

    /** Moves a member seated as a player to an observer seat. */
    function moveToObservers(id: SbLobbyId, userId: SbUserId) {
      const [, , slot] = findSlotByUserId(lobbyService.lobbies.get(id)!, userId)
      lobbyService.makeObserver({ client: host.client, slotId: slot!.id })
    }

    /** Moves an observing member into an open player seat of the team at `teamIndex`. */
    function moveToTeam(id: SbLobbyId, userId: SbUserId, teamIndex: number) {
      const lobby = lobbyService.lobbies.get(id)!
      const [, , slot] = findSlotByUserId(lobby, userId)
      const seat = lobby.teams[teamIndex].slots.find(s => s.type === 'open')!
      lobbyService.moveSlot({ client: host.client, fromSlotId: slot!.id, toSlotId: seat.id })
    }

    function rosterError(message: string) {
      return expect.objectContaining({ code: LobbyServiceErrorCode.BestOfRosterMismatch, message })
    }

    test('a side holds up to 8 people, seated or not', async () => {
      const id = await createTeamLobby()
      const extras: SbUserId[] = []
      for (let i = 0; i < 8; i++) {
        const extra = connectExtra(100 + i)
        await joinLobby(extra, id)
        extras.push(extra.user.userId)
      }
      // 10 members for 8 seats, so 2 wait on the bench
      expect(lobbyService.lobbies.get(id)!.bench).toHaveLength(2)

      expect(() => startBestOf([[H, ...extras], [J]])).toThrow(
        expect.objectContaining({
          code: LobbyServiceErrorCode.InvalidBestOf,
          message: 'each side of a best-of needs 1 to 8 players',
        }),
      )

      startBestOf([
        [H, ...extras.slice(0, 7)],
        [J, extras[7]],
      ])
      expect(runningBestOf(id).sides).toEqual([
        [H, ...extras.slice(0, 7)],
        [J, extras[7]],
      ])
    })

    test('starting one keeps its side names and display names, trimmed', async () => {
      const id = await createTeamLobby()
      await joinLobby(lister, id)
      const L = LISTER_USER.id
      fakeNydus.publish.mockClear()

      lobbyService.startBestOf({
        client: host.client,
        length: 3,
        sides: [[H, L], [J]],
        sideNames: ['  Ironclad  ', '   '],
        displayNames: [
          { userId: J, name: ' 이영호 ' },
          { userId: L, name: '' },
          { userId: H, name: 'Host 🐙' },
        ],
      })

      const expected = {
        id: expect.any(String),
        length: 3,
        sides: [[H, L], [J]],
        sideNames: ['Ironclad', null],
        // In side order, with the cleared one left out
        displayNames: [
          { userId: H, name: 'Host 🐙' },
          { userId: J, name: '이영호' },
        ],
        games: [],
      }
      expect(runningBestOf(id)).toEqual(expected)
      expect(bestOfEvents(id)).toEqual([{ type: 'bestOfStarted', bestOf: expected }])
    })

    test('a series with no side names or display names has neither', async () => {
      const id = await createTeamLobby()

      lobbyService.startBestOf({
        client: host.client,
        length: 3,
        sides: [[H], [J]],
        sideNames: ['', null],
        displayNames: [{ userId: J, name: '  ' }],
      })

      expect(runningBestOf(id)).toEqual({
        id: expect.any(String),
        length: 3,
        sides: [[H], [J]],
        games: [],
      })
    })

    test("starting or changing one refuses names it can't use", async () => {
      const id = await createTeamLobby()
      const invalid = codeError(LobbyServiceErrorCode.InvalidBestOf)
      const start = (
        sideNames?: [string | null, string | null],
        displayNames?: Array<{ userId: SbUserId; name: string | null }>,
      ) =>
        lobbyService.startBestOf({
          client: host.client,
          length: 3,
          sides: [[H], [J]],
          sideNames,
          displayNames,
        })

      expect(() => start(['x'.repeat(25), null])).toThrow(invalid)
      expect(() => start([null, '팀'.repeat(25)])).toThrow(invalid)
      expect(() => start(['Two\nlines', null])).toThrow(invalid)
      // A right-to-left override
      expect(() => start([`Evil${String.fromCodePoint(0x202e)}x`, null])).toThrow(invalid)
      expect(() => start(undefined, [{ userId: J, name: 'x'.repeat(17) }])).toThrow(invalid)
      expect(() => start(undefined, [{ userId: J, name: '🐙'.repeat(17) }])).toThrow(invalid)
      expect(() => start(undefined, [{ userId: J, name: 'Tab\tname' }])).toThrow(invalid)
      // Only for someone on a side, and once each
      expect(() => start(undefined, [{ userId: OH, name: 'Nobody' }])).toThrow(invalid)
      expect(() =>
        start(undefined, [
          { userId: J, name: 'One' },
          { userId: J, name: 'Two' },
        ]),
      ).toThrow(invalid)
      expect(lobbyService.bestOfs.get(id) ?? []).toEqual([])

      // The limits count code points, after trimming
      start(
        [` ${'팀'.repeat(24)} `, '🐙'.repeat(24)],
        [
          { userId: H, name: '이영호'.repeat(5) + '이' },
          { userId: J, name: '🐙'.repeat(16) },
        ],
      )
      expect(runningBestOf(id).sideNames).toEqual(['팀'.repeat(24), '🐙'.repeat(24)])
      expect(runningBestOf(id).displayNames).toEqual([
        { userId: H, name: '이영호'.repeat(5) + '이' },
        { userId: J, name: '🐙'.repeat(16) },
      ])

      expect(() =>
        lobbyService.updateBestOf({ client: host.client, sideNames: ['x'.repeat(25), null] }),
      ).toThrow(invalid)
      expect(() =>
        lobbyService.updateBestOf({
          client: host.client,
          displayNames: [{ userId: OH, name: 'Nobody' }],
        }),
      ).toThrow(invalid)
      expect(runningBestOf(id).sideNames).toEqual(['팀'.repeat(24), '🐙'.repeat(24)])
    })

    test('the host can rename the sides and change display names, leaving the rest', async () => {
      const id = await createTeamLobby()
      await joinLobby(lister, id)
      const L = LISTER_USER.id
      lobbyService.startBestOf({
        client: host.client,
        length: 3,
        title: 'Final',
        sides: [[H, L], [J]],
        sideNames: ['Ironclad', 'Zerg Rush'],
        displayNames: [
          { userId: H, name: 'Host' },
          { userId: L, name: 'Lister' },
        ],
      })
      fakeNydus.publish.mockClear()

      // Renaming one side and clearing the other
      lobbyService.updateBestOf({ client: host.client, sideNames: [' Iron ', ''] })
      expect(runningBestOf(id)).toEqual(
        expect.objectContaining({
          title: 'Final',
          sideNames: ['Iron', null],
          displayNames: [
            { userId: H, name: 'Host' },
            { userId: L, name: 'Lister' },
          ],
        }),
      )
      expect(bestOfEvents(id)).toEqual([
        {
          type: 'bestOfUpdated',
          bestOf: expect.objectContaining({ sideNames: ['Iron', null] }),
        },
      ])

      // Display names change only for the people listed
      lobbyService.updateBestOf({
        client: host.client,
        displayNames: [
          { userId: J, name: 'Joiner' },
          { userId: H, name: null },
        ],
      })
      expect(runningBestOf(id).displayNames).toEqual([
        { userId: L, name: 'Lister' },
        { userId: J, name: 'Joiner' },
      ])
      expect(runningBestOf(id).sideNames).toEqual(['Iron', null])

      // Someone taken off the sides loses theirs; a change about them in the same request is refused
      expect(() =>
        lobbyService.updateBestOf({
          client: host.client,
          sides: [[H], [J]],
          displayNames: [{ userId: L, name: 'Lister' }],
        }),
      ).toThrow(codeError(LobbyServiceErrorCode.InvalidBestOf))
      lobbyService.updateBestOf({ client: host.client, sides: [[H], [J]] })
      expect(runningBestOf(id).displayNames).toEqual([{ userId: J, name: 'Joiner' }])
      // Putting them back doesn't bring it back
      lobbyService.updateBestOf({ client: host.client, sides: [[H, L], [J]] })
      expect(runningBestOf(id).displayNames).toEqual([{ userId: J, name: 'Joiner' }])

      // Clearing everything leaves neither
      lobbyService.updateBestOf({
        client: host.client,
        sideNames: [null, null],
        displayNames: [{ userId: J, name: '' }],
      })
      expect(runningBestOf(id)).not.toHaveProperty('sideNames')
      expect(runningBestOf(id)).not.toHaveProperty('displayNames')
      expect(runningBestOf(id).title).toBe('Final')
    })

    test('a game starts with side members observing or on the bench', async () => {
      const id = await createTeamLobby()
      await joinLobby(lister, id)
      const L = LISTER_USER.id
      moveToObservers(id, L)
      for (let i = 0; i < 6; i++) {
        await joinLobby(connectExtra(200 + i), id)
      }
      // Every player seat is taken, so the next to join waits on the bench
      const benched = connectExtra(100)
      await joinLobby(benched, id)
      const lobby = lobbyService.lobbies.get(id)!
      expect(lobby.bench.map(b => b.userId)).toEqual([benched.user.userId])
      const [top, bottom] = lobby.teams
        .filter(team => !team.isObserver)
        .map(team => team.slots.filter(slot => slot.type === 'human').map(slot => slot.userId!))

      startBestOf([
        [...top, benched.user.userId],
        [L, ...bottom],
      ])
      forceStart()
      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
    })

    describe("a launched game's players", () => {
      /** Creates a lobby with a series whose second side holds an observing member. */
      async function createSeriesWithObserver() {
        const id = await createTeamLobby()
        await joinLobby(lister, id)
        const L = LISTER_USER.id
        moveToObservers(id, L)
        startBestOf([[H], [J, L]])
        return { id, L }
      }

      /** The people seated as players in each player team of a lobby. */
      function seatedByTeam(id: SbLobbyId): SbUserId[][] {
        return lobbyService.lobbies
          .get(id)!
          .teams.filter(team => !team.isObserver)
          .map(team => team.slots.filter(slot => slot.type === 'human').map(slot => slot.userId!))
      }

      /** Plays a game of the series, which its observing member is in as well. */
      function playSeriesGame(id: SbLobbyId, winner?: SbUserId) {
        return playGame(id, winner, [host, joiner, lister])
      }

      /** The players of the series' games, in launch order. */
      function playersOf(id: SbLobbyId) {
        return runningBestOf(id).games.map(game => ('players' in game ? game.players : undefined))
      }

      test('lists only the side members seated as players', async () => {
        const { id } = await createSeriesWithObserver()
        fakeNydus.publish.mockClear()

        const first = await launchGame(id)

        expect(runningBestOf(id).games).toEqual([
          { gameId: first, players: [[H], [J]], status: 'pending' },
        ])
        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfUpdated',
            bestOf: expect.objectContaining({
              games: [{ gameId: first, players: [[H], [J]], status: 'pending' }],
            }),
          },
        ])
      })

      test('leaves out a side member waiting on the bench', async () => {
        const id = await createTeamLobby()
        for (let i = 0; i < 6; i++) {
          await joinLobby(connectExtra(200 + i), id)
        }
        const benched = connectExtra(100)
        await joinLobby(benched, id)
        expect(lobbyService.lobbies.get(id)!.bench.map(b => b.userId)).toEqual([
          benched.user.userId,
        ])
        const [top, bottom] = seatedByTeam(id)
        startBestOf([[...top, benched.user.userId], bottom])

        const first = await launchGame(id)

        expect(runningBestOf(id).games).toEqual([
          { gameId: first, players: [top, bottom], status: 'pending' },
        ])
      })

      test('is unchanged once the result settles, whoever won or if nobody did', async () => {
        const { id } = await createSeriesWithObserver()
        const first = await playSeriesGame(id, J)
        const second = await playSeriesGame(id)

        expect(runningBestOf(id).games).toEqual([
          { gameId: first, players: [[H], [J]], status: 'won', winner: 1 },
          { gameId: second, players: [[H], [J]], status: 'noWinner' },
        ])
      })

      test('is unchanged when the host sets or discards its result', async () => {
        const { id } = await createSeriesWithObserver()
        const first = await playSeriesGame(id, J)
        const set = (gameId: string, result: BestOfHostResult) =>
          lobbyService.setBestOfGameResult({ client: host.client, gameId, result })
        set(first, { status: 'won', winner: 0 })

        // The host can discard a game whose result hasn't settled, and one that has
        const second = await launchGame(id)
        await endGame(second, [host, joiner, lister])
        set(second, { status: 'notCounted' })
        const third = await playSeriesGame(id, H)
        set(third, { status: 'notCounted' })

        expect(runningBestOf(id).games).toEqual([
          { gameId: first, players: [[H], [J]], status: 'won', winner: 0, setByHost: true },
          { gameId: second, players: [[H], [J]], status: 'notCounted' },
          { gameId: third, players: [[H], [J]], status: 'notCounted' },
        ])

        set(second, { status: 'won', winner: 1 })
        expect(playersOf(id)).toEqual([
          [[H], [J]],
          [[H], [J]],
          [[H], [J]],
        ])
      })

      test('is unchanged when ending the series discards a pending game', async () => {
        const { id } = await createSeriesWithObserver()
        const first = await launchGame(id)
        await endGame(first, [host, joiner, lister])
        lobbyService.endBestOf({ client: host.client })

        expect(runningBestOf(id).games).toEqual([
          { gameId: first, players: [[H], [J]], status: 'notCounted' },
        ])
      })

      test('is unchanged when starting another series stops counting a pending game', async () => {
        const { id, L } = await createSeriesWithObserver()
        await playSeriesGame(id, H)
        const second = await launchGame(id)
        await endGame(second, [host, joiner, lister])
        lobbyService.addBestOfResult({ client: host.client, winner: 0 })
        lobbyService.addBestOfResult({ client: host.client, winner: 0 })
        expect(lobbyService.bestOfs.get(id)![0].outcome).toEqual({ kind: 'won', winner: 0 })

        startBestOf([[J, L], [H]])

        const [previous] = lobbyService.bestOfs.get(id)!
        expect(previous.games[1]).toEqual({
          gameId: second,
          players: [[H], [J]],
          status: 'notCounted',
        })
      })

      test('is unchanged by the host changing the sides after the launch', async () => {
        const { id, L } = await createSeriesWithObserver()
        const first = await launchGame(id)
        await endGame(first, [host, joiner, lister])

        lobbyService.updateBestOf({ client: host.client, sides: [[J], [H, L]] })
        expect(playersOf(id)).toEqual([[[H], [J]]])

        await settle(first, [
          [H, 'win'],
          [J, 'loss'],
        ])
        lobbyService.updateBestOf({ client: host.client, sides: [[H, J], [L]] })

        expect(runningBestOf(id).games).toEqual([
          // Its winner is the side that held the winner when it launched, not the one that holds
          // them now
          { gameId: first, players: [[H], [J]], status: 'won', winner: 0 },
        ])
      })

      test('lists the members seated for each game, as the sides stood at its launch', async () => {
        const { id, L } = await createSeriesWithObserver()
        const first = await playSeriesGame(id, H)

        const [joinerTeam] = findSlotByUserId(lobbyService.lobbies.get(id)!, J)
        moveToObservers(id, J)
        moveToTeam(id, L, joinerTeam!)
        const second = await launchGame(id)

        expect(runningBestOf(id).games).toEqual([
          { gameId: first, players: [[H], [J]], status: 'won', winner: 0 },
          { gameId: second, players: [[H], [L]], status: 'pending' },
        ])
      })
    })

    test('a game is refused while a side has nobody seated, naming the side', async () => {
      const id = await createTeamLobby()
      await joinLobby(lister, id)
      const L = LISTER_USER.id
      moveToObservers(id, L)
      const [joinerTeam] = findSlotByUserId(lobbyService.lobbies.get(id)!, J)
      moveToObservers(id, J)
      // A computer keeps the game between opposing sides, but plays for neither
      const computerSeat = lobbyService.lobbies
        .get(id)!
        .teams[joinerTeam!].slots.find(slot => slot.type === 'open')!
      lobbyService.addComputer({ client: host.client, slotId: computerSeat.id })

      lobbyService.startBestOf({
        client: host.client,
        length: 3,
        sides: [[H], [J, L]],
        sideNames: [null, 'Ironclad'],
      })
      expect(forceStart).toThrow(rosterError('Ironclad has nobody seated'))
      // What the client is told names the side by its index, not its name
      expect(forceStart).toThrow(
        expect.objectContaining({ data: { unseatedSides: [1], extra: [], mixedTeams: false } }),
      )

      lobbyService.updateBestOf({ client: host.client, sideNames: [null, null] })
      expect(forceStart).toThrow(rosterError('Team 2 has nobody seated'))
      expect(lobbyService.lobbyCountdowns.has(id)).toBe(false)

      moveToTeam(id, L, joinerTeam!)
      forceStart()
      expect(lobbyService.lobbyCountdowns.has(id)).toBe(true)
    })

    test('a game is refused while someone seated is on neither side', async () => {
      const id = await createTeamLobby()
      await joinLobby(lister, id)
      startBestOf([[H], [J]])

      expect(forceStart).toThrow(
        rosterError("someone seated as a player isn't on either side of the best-of"),
      )
      expect(forceStart).toThrow(
        expect.objectContaining({
          data: { unseatedSides: [], extra: [LISTER_USER.id], mixedTeams: false },
        }),
      )
    })

    test("a game's load lists the seated members, the side names and their display names", async () => {
      const id = await createTeamLobby()
      await joinLobby(lister, id)
      const L = LISTER_USER.id
      moveToObservers(id, L)
      lobbyService.startBestOf({
        client: host.client,
        length: 3,
        title: 'Final',
        sides: [[L, H], [J]],
        sideNames: ['Ironclad', null],
        displayNames: [
          { userId: L, name: 'Observing' },
          { userId: J, name: '이영호' },
        ],
      })

      await launchGame(id)

      expect(lastLoadRequest().bestOf).toEqual({
        title: 'Final',
        length: 3,
        gameNumber: 1,
        sides: [
          { players: [H], score: 0, name: 'Ironclad' },
          { players: [J], score: 0 },
        ],
        displayNames: [{ userId: J, name: '이영호' }],
      })
    })

    test('a win counts for the side whichever of its members played it', async () => {
      const id = await createTeamLobby()
      await joinLobby(lister, id)
      const L = LISTER_USER.id
      moveToObservers(id, L)
      startBestOf([[J, L], [H]], { length: 3 })

      const first = await launchGame(id)
      await endGame(first, [host, joiner, lister])
      await settle(first, [
        [H, 'loss'],
        [J, 'win'],
      ])

      // The substitute takes the seat of the side's first player
      const [joinerTeam] = findSlotByUserId(lobbyService.lobbies.get(id)!, J)
      moveToObservers(id, J)
      moveToTeam(id, L, joinerTeam!)
      const second = await launchGame(id)
      expect(lastLoadRequest().bestOf?.sides.map(side => side.players)).toEqual([[L], [H]])
      await endGame(second, [host, joiner, lister])
      await settle(second, [
        [H, 'loss'],
        [L, 'win'],
      ])

      expect(runningBestOf(id).games).toEqual([
        { gameId: first, players: [[J], [H]], status: 'won', winner: 0 },
        { gameId: second, players: [[L], [H]], status: 'won', winner: 0 },
      ])
      expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 0 })
    })

    test('another one started after the first ended starts from nothing', async () => {
      const id = await createTeamLobby()
      startBestOf([[H], [J]], { length: 1 })
      await playGame(id, H)
      expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 0 })
      fakeNydus.publish.mockClear()

      startBestOf([[J], [H]], { length: 3 })

      const [first, second] = lobbyService.bestOfs.get(id)!
      expect(first.outcome).toEqual({ kind: 'won', winner: 0 })
      expect(second.id).not.toBe(first.id)
      expect(second).toEqual({ id: second.id, length: 3, sides: [[J], [H]], games: [] })
      expect(bestOfEvents(id)).toEqual([{ type: 'bestOfStarted', bestOf: second }])

      await launchGame(id)
      expect(lastLoadRequest().bestOf).toEqual({
        length: 3,
        gameNumber: 1,
        sides: [
          { players: [J], score: 0 },
          { players: [H], score: 0 },
        ],
      })

      await joinLobby(otherHost, id)
      expect((await initPayload(otherHost, id)).bestOfs).toEqual([
        expect.objectContaining({ id: first.id, outcome: { kind: 'won', winner: 0 } }),
        expect.objectContaining({
          id: second.id,
          games: [expect.objectContaining({ status: 'pending' })],
        }),
      ])
    })

    test('another one started after the first ended with nothing played holds the next game', async () => {
      const id = await createTeamLobby()
      startBestOf()
      lobbyService.endBestOf({ client: host.client })
      const ended = runningBestOf(id)
      expect(ended).toMatchObject({ games: [], outcome: { kind: 'unfinished' } })

      startBestOf()
      const game = await playGame(id, H)

      const [first, second] = lobbyService.bestOfs.get(id)!
      expect(first).toEqual(ended)
      expect(second.id).not.toBe(first.id)
      expect(second.games).toEqual([{ gameId: game, players: PLAYED, status: 'won', winner: 0 }])
      expect(second.outcome).toBeUndefined()
      expect(lobbyService.bestOfs.get(id)).toHaveLength(2)
    })

    test('another one started after the first ended with its game pending holds the next game', async () => {
      const id = await createTeamLobby()
      startBestOf()
      const pending = await launchGame(id)
      await endGame(pending)
      lobbyService.endBestOf({ client: host.client })
      const ended = runningBestOf(id)
      expect(ended).toMatchObject({
        games: [{ gameId: pending, players: PLAYED, status: 'notCounted' }],
        outcome: { kind: 'unfinished' },
      })

      startBestOf()
      const game = await playGame(id, H)

      const [first, second] = lobbyService.bestOfs.get(id)!
      expect(first).toEqual(ended)
      expect(second.id).not.toBe(first.id)
      expect(second.games).toEqual([{ gameId: game, players: PLAYED, status: 'won', winner: 0 }])
    })

    test('only the host can start or change one', async () => {
      const id = await createTeamLobby()
      startBestOf()
      const notHost = codeError(LobbyServiceErrorCode.NotHost)

      expect(() =>
        lobbyService.startBestOf({ client: joiner.client, length: 3, sides: [[H], [J]] }),
      ).toThrow(notHost)
      expect(() => lobbyService.updateBestOf({ client: joiner.client, title: 'x' })).toThrow(
        notHost,
      )
      expect(() => lobbyService.endBestOf({ client: joiner.client })).toThrow(notHost)
      expect(() =>
        lobbyService.setBestOfGameResult({
          client: joiner.client,
          gameId: 'g',
          result: { status: 'notCounted' },
        }),
      ).toThrow(notHost)
      expect(() => lobbyService.addBestOfResult({ client: joiner.client, winner: 1 })).toThrow(
        notHost,
      )
      expect(() =>
        lobbyService.removeBestOfResult({ client: joiner.client, resultId: 'r' }),
      ).toThrow(notHost)
      expect(() => lobbyService.updateBestOf({ client: joiner.client, length: 5 })).toThrow(notHost)
      expect(runningBestOf(id)).toEqual({
        id: expect.any(String),
        length: 3,
        sides: [[H], [J]],
        games: [],
      })
    })

    test("it can't be started or changed while a game is starting or running", async () => {
      const id = await createTeamLobby()
      startBestOf()
      const attempts = [
        () => lobbyService.startBestOf({ client: host.client, length: 3, sides: [[H], [J]] }),
        () => lobbyService.updateBestOf({ client: host.client, title: 'x' }),
        () => lobbyService.endBestOf({ client: host.client }),
        () => lobbyService.updateBestOf({ client: host.client, length: 5 }),
        () =>
          lobbyService.setBestOfGameResult({
            client: host.client,
            gameId: 'game-1',
            result: { status: 'won', winner: 0 },
          }),
        () => lobbyService.addBestOfResult({ client: host.client, winner: 0 }),
        () => lobbyService.removeBestOfResult({ client: host.client, resultId: 'r' }),
      ]

      forceStart()
      for (const attempt of attempts) {
        expect(attempt).toThrow(codeError(LobbyServiceErrorCode.CountingDown))
      }

      await advanceClockBy(5000)
      expect(lobbyService.runStates.has(id)).toBe(true)
      for (const attempt of attempts) {
        expect(attempt).toThrow(codeError(LobbyServiceErrorCode.GameInProgress))
      }
      expect(runningBestOf(id).games).toEqual([
        { gameId: 'game-1', players: PLAYED, status: 'pending' },
      ])
    })

    test('a closed lobby forgets its best-of series', async () => {
      const id = await createTeamLobby()
      startBestOf()
      const first = await launchGame(id)
      await endGame(first)
      expect(lobbyService.bestOfLaunchSides.has(first)).toBe(true)

      lobbyService.leaveLobby({ client: host.client })
      lobbyService.leaveLobby({ client: joiner.client })

      expect(lobbyService.lobbies.has(id)).toBe(false)
      expect(lobbyService.bestOfs.has(id)).toBe(false)
      expect(lobbyService.bestOfLaunchSides.has(first)).toBe(false)
    })

    describe('lengths and playing every game', () => {
      test('an even length is won by a majority, or drawn once every game counted', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 2 })
        const first = await playGame(id, H)
        expect(runningBestOf(id).outcome).toBeUndefined()
        fakeNydus.publish.mockClear()

        const second = await playGame(id, J)

        expect(bestOfEvents(id).map(event => event.type)).toEqual(['bestOfUpdated', 'bestOfEnded'])
        expect(bestOfEvents(id).at(-1)).toEqual({
          type: 'bestOfEnded',
          bestOf: expect.objectContaining({
            games: [
              { gameId: first, players: PLAYED, status: 'won', winner: 0 },
              { gameId: second, players: PLAYED, status: 'won', winner: 1 },
            ],
            outcome: { kind: 'drawn' },
          }),
        })

        startBestOf([[H], [J]], { length: 4 })
        await playGame(id, J)
        await playGame(id, J)
        await playGame(id, J)
        expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 1 })
        expect(runningBestOf(id).games).toHaveLength(3)
      })

      test('a series that plays every game goes on past a majority', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 3, playAll: true })
        expect(runningBestOf(id).playAll).toBe(true)

        await playGame(id, H)
        await playGame(id, H)
        expect(runningBestOf(id).outcome).toBeUndefined()
        const third = await launchGame(id)
        expect(lastLoadRequest().bestOf).toMatchObject({ length: 3, playAll: true, gameNumber: 3 })
        await endGame(third)
        await settle(third, [
          [H, 'loss'],
          [J, 'win'],
        ])

        expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 0 })
      })

      test('a series that plays every game can end drawn', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 2, playAll: true })
        await playGame(id, H)
        fakeNydus.publish.mockClear()

        await playGame(id, J)

        expect(bestOfEvents(id).at(-1)).toEqual({
          type: 'bestOfEnded',
          bestOf: expect.objectContaining({ outcome: { kind: 'drawn' } }),
        })
      })

      test('a series that ends at a majority has no play-all setting', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { playAll: false })

        expect(runningBestOf(id)).not.toHaveProperty('playAll')
      })

      test('shortening it so a side has a majority ends it at once', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 5 })
        await playGame(id, H)
        await playGame(id, H)
        fakeNydus.publish.mockClear()

        const updated = lobbyService.updateBestOf({ client: host.client, length: 3 })

        expect(updated).toEqual(
          expect.objectContaining({ length: 3, outcome: { kind: 'won', winner: 0 } }),
        )
        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfCorrected',
            bestOf: updated,
            correction: { kind: 'format', length: 3, playAll: false },
            reopened: false,
          },
          { type: 'bestOfEnded', bestOf: updated },
        ])
        // Over, so its format can't be changed any more
        expect(() => lobbyService.updateBestOf({ client: host.client, length: 5 })).toThrow(
          codeError(LobbyServiceErrorCode.NoBestOfRunning),
        )
      })

      test('lengthening it, or making it play every game, keeps it running', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 3 })
        await playGame(id, H)
        fakeNydus.publish.mockClear()

        lobbyService.updateBestOf({ client: host.client, length: 6 })
        lobbyService.updateBestOf({ client: host.client, playAll: true })

        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfCorrected',
            bestOf: expect.objectContaining({ length: 6 }),
            correction: { kind: 'format', length: 6, playAll: false },
            reopened: false,
          },
          {
            type: 'bestOfCorrected',
            bestOf: expect.objectContaining({ length: 6, playAll: true }),
            correction: { kind: 'format', length: 6, playAll: true },
            reopened: false,
          },
        ])
        expect(runningBestOf(id).outcome).toBeUndefined()
        await launchGame(id)
        expect(lastLoadRequest().bestOf).toMatchObject({ length: 6, playAll: true, gameNumber: 2 })
      })

      test('no longer playing every game ends it at once when a side has a majority', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 3, playAll: true })
        await playGame(id, J)
        await playGame(id, J)
        expect(runningBestOf(id).outcome).toBeUndefined()
        fakeNydus.publish.mockClear()

        lobbyService.updateBestOf({ client: host.client, playAll: false })

        expect(bestOfEvents(id).map(event => event.type)).toEqual([
          'bestOfCorrected',
          'bestOfEnded',
        ])
        expect(runningBestOf(id)).not.toHaveProperty('playAll')
        expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 1 })
      })

      test('a length or play-all setting it already has changes nothing', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 3 })
        fakeNydus.publish.mockClear()
        const invalid = codeError(LobbyServiceErrorCode.InvalidBestOf)

        expect(() => lobbyService.updateBestOf({ client: host.client, length: 3 })).toThrow(invalid)
        expect(() => lobbyService.updateBestOf({ client: host.client, playAll: false })).toThrow(
          invalid,
        )
        expect(() =>
          lobbyService.updateBestOf({ client: host.client, length: 3, playAll: false }),
        ).toThrow(invalid)
        for (const length of [0, 100, 2.5]) {
          expect(() => lobbyService.updateBestOf({ client: host.client, length })).toThrow(invalid)
        }
        expect(bestOfEvents(id)).toEqual([])

        // Alongside another change, it is only that change
        lobbyService.updateBestOf({ client: host.client, length: 3, title: 'Final' })
        expect(bestOfEvents(id)).toEqual([
          { type: 'bestOfUpdated', bestOf: expect.objectContaining({ title: 'Final', length: 3 }) },
        ])
      })
    })

    describe('with no set length', () => {
      test('it starts without a length, and its results never end it', async () => {
        const id = await createTeamLobby()
        fakeNydus.publish.mockClear()

        startBestOf([[H], [J]], { length: null })

        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfStarted',
            bestOf: { id: expect.any(String), sides: [[H], [J]], games: [] },
          },
        ])
        for (let i = 0; i < 4; i++) {
          await playGame(id, H)
        }
        expect(runningBestOf(id).outcome).toBeUndefined()
        expect(bestOfEvents(id).map(event => event.type)).not.toContain('bestOfEnded')

        await launchGame(id)
        expect(lastLoadRequest().bestOf).toEqual({
          gameNumber: 5,
          sides: [
            { players: [H], score: 4 },
            { players: [J], score: 0 },
          ],
        })
      })

      test('it is refused played to its full length', async () => {
        const id = await createTeamLobby()
        const invalid = codeError(LobbyServiceErrorCode.InvalidBestOf)

        expect(() => startBestOf([[H], [J]], { length: null, playAll: true })).toThrow(invalid)
        expect(lobbyService.bestOfs.get(id) ?? []).toEqual([])

        startBestOf([[H], [J]], { length: 3 })
        expect(() =>
          lobbyService.updateBestOf({ client: host.client, length: null, playAll: true }),
        ).toThrow(invalid)
        lobbyService.updateBestOf({ client: host.client, length: null })
        expect(() => lobbyService.updateBestOf({ client: host.client, playAll: true })).toThrow(
          invalid,
        )
        expect(() => lobbyService.updateBestOf({ client: host.client, length: null })).toThrow(
          invalid,
        )
        expect(runningBestOf(id)).not.toHaveProperty('length')
        expect(runningBestOf(id)).not.toHaveProperty('playAll')
      })

      test('taking the length away keeps it running and stops it playing every game', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 3, playAll: true })
        await playGame(id, H)
        await playGame(id, H)
        fakeNydus.publish.mockClear()

        const updated = lobbyService.updateBestOf({ client: host.client, length: null })

        expect(updated).not.toHaveProperty('length')
        expect(updated).not.toHaveProperty('playAll')
        expect(updated).not.toHaveProperty('outcome')
        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfCorrected',
            bestOf: updated,
            correction: { kind: 'format', length: null, playAll: false },
            reopened: false,
          },
        ])
      })

      test('giving it a length its results already decide ends it at once', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: null })
        await playGame(id, J)
        await playGame(id, J)
        fakeNydus.publish.mockClear()

        const updated = lobbyService.updateBestOf({ client: host.client, length: 3 })

        expect(updated).toEqual(
          expect.objectContaining({ length: 3, outcome: { kind: 'won', winner: 1 } }),
        )
        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfCorrected',
            bestOf: updated,
            correction: { kind: 'format', length: 3, playAll: false },
            reopened: false,
          },
          { type: 'bestOfEnded', bestOf: updated },
        ])
      })

      test('giving it a length its results do not decide keeps it running', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: null })
        await playGame(id, J)

        lobbyService.updateBestOf({ client: host.client, length: 5, playAll: true })

        expect(runningBestOf(id)).toEqual(expect.objectContaining({ length: 5, playAll: true }))
        expect(runningBestOf(id).outcome).toBeUndefined()
      })

      test('ending it gives it to the side ahead', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: null })
        await playGame(id, H)
        await playGame(id, J)
        await playGame(id, H)
        fakeNydus.publish.mockClear()

        lobbyService.endBestOf({ client: host.client })

        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfEnded',
            bestOf: expect.objectContaining({ outcome: { kind: 'won', winner: 0 } }),
          },
        ])
      })

      test('ending it level draws it, and ending it with no win leaves it unfinished', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: null })
        await playGame(id, H)
        await playGame(id, J)
        lobbyService.endBestOf({ client: host.client })
        expect(runningBestOf(id).outcome).toEqual({ kind: 'drawn' })

        startBestOf([[H], [J]], { length: null })
        await playGame(id)
        lobbyService.endBestOf({ client: host.client })
        expect(runningBestOf(id).outcome).toEqual({ kind: 'unfinished' })
      })

      test('ending it does not count a game still waiting for its result', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: null })
        await playGame(id, H)
        await playGame(id, J)
        const pending = await launchGame(id)
        await endGame(pending)
        fakeNydus.publish.mockClear()

        lobbyService.endBestOf({ client: host.client })

        expect(runningBestOf(id).outcome).toEqual({ kind: 'drawn' })
        expect(runningBestOf(id).games.at(-1)).toEqual({
          gameId: pending,
          players: [[H], [J]],
          status: 'notCounted',
        })

        // Its result settling later changes nothing
        fakeNydus.publish.mockClear()
        await settle(pending, [
          [H, 'win'],
          [J, 'loss'],
        ])
        expect(bestOfEvents(id)).toEqual([])
        expect(runningBestOf(id).outcome).toEqual({ kind: 'drawn' })
      })

      test('a correction after it ended keeps it ended, with the outcome its score gives', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: null })
        const first = await playGame(id, H)
        lobbyService.endBestOf({ client: host.client })
        expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 0 })
        fakeNydus.publish.mockClear()

        const drawn = lobbyService.addBestOfResult({ client: host.client, winner: 1 })

        expect(drawn.outcome).toEqual({ kind: 'drawn' })
        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfCorrected',
            bestOf: drawn,
            correction: { kind: 'resultAdded', winner: 1 },
            reopened: false,
          },
          { type: 'bestOfEnded', bestOf: drawn },
        ])

        const won = lobbyService.setBestOfGameResult({
          client: host.client,
          gameId: first,
          result: { status: 'notCounted' },
        })
        expect(won.outcome).toEqual({ kind: 'won', winner: 1 })

        const resultId = (won.games.find(game => 'resultId' in game) as { resultId: string })
          .resultId
        const unfinished = lobbyService.removeBestOfResult({ client: host.client, resultId })
        expect(unfinished.outcome).toEqual({ kind: 'unfinished' })
      })

      test('a series with a length still ends unfinished, whoever is ahead', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 5 })
        await playGame(id, H)

        lobbyService.endBestOf({ client: host.client })

        expect(runningBestOf(id).outcome).toEqual({ kind: 'unfinished' })
      })
    })

    describe('corrections', () => {
      const won = (winner: 0 | 1) => ({ status: 'won', winner }) as const

      function setResult(gameId: string, result: BestOfHostResult) {
        return lobbyService.setBestOfGameResult({ client: host.client, gameId, result })
      }

      function addResult(winner: 0 | 1) {
        return lobbyService.addBestOfResult({ client: host.client, winner })
      }

      function removeResult(resultId: string) {
        return lobbyService.removeBestOfResult({ client: host.client, resultId })
      }

      /** The id of the hand-added result at `index` of the lobby's latest series. */
      function addedResultId(id: SbLobbyId, index: number): string {
        const entry = runningBestOf(id).games[index]
        if (!('resultId' in entry)) {
          throw new Error(`entry ${index} isn't a hand-added result`)
        }
        return entry.resultId
      }

      test("a pending game's result can be set, and a result that settles later is ignored", async () => {
        const id = await createTeamLobby()
        startBestOf()
        const first = await launchGame(id)
        await endGame(first)
        fakeNydus.publish.mockClear()

        const corrected = setResult(first, won(1))

        const expected = {
          gameId: first,
          players: PLAYED,
          status: 'won',
          winner: 1,
          setByHost: true,
        }
        expect(corrected.games).toEqual([expected])
        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfCorrected',
            bestOf: corrected,
            correction: { kind: 'gameResult', gameId: first, result: won(1) },
            reopened: false,
          },
        ])
        expect(lobbyService.bestOfLaunchSides.has(first)).toBe(false)

        fakeNydus.publish.mockClear()
        await settle(first, [
          [H, 'win'],
          [J, 'loss'],
        ])
        expect(bestOfEvents(id)).toEqual([])
        expect(runningBestOf(id).games).toEqual([expected])

        await launchGame(id)
        expect(lastLoadRequest().bestOf).toMatchObject({
          gameNumber: 2,
          sides: [{ score: 0 }, { score: 1 }],
        })
      })

      test("a settled game's result can be changed, but not to the one it counts as", async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 5 })
        const first = await playGame(id, H)
        const second = await playGame(id)

        setResult(first, won(1))
        setResult(second, won(1))
        expect(runningBestOf(id).games).toEqual([
          { gameId: first, players: PLAYED, status: 'won', winner: 1, setByHost: true },
          { gameId: second, players: PLAYED, status: 'won', winner: 1, setByHost: true },
        ])
        setResult(first, { status: 'notCounted' })
        expect(runningBestOf(id).games[0]).toEqual({
          gameId: first,
          players: PLAYED,
          status: 'notCounted',
        })

        const invalid = codeError(LobbyServiceErrorCode.InvalidBestOf)
        expect(() => setResult(first, { status: 'notCounted' })).toThrow(invalid)
        expect(() => setResult(second, won(1))).toThrow(invalid)
        expect(() => setResult('another-lobbys-game', won(0))).toThrow(
          codeError(LobbyServiceErrorCode.BestOfResultNotFound),
        )

        await launchGame(id)
        expect(lastLoadRequest().bestOf).toMatchObject({
          gameNumber: 2,
          sides: [{ score: 0 }, { score: 1 }],
        })
      })

      test('a result added by hand counts as a game played, and can be removed', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 5 })
        fakeNydus.publish.mockClear()

        const corrected = addResult(0)

        expect(corrected.games).toEqual([
          { resultId: expect.any(String), status: 'won', winner: 0 },
        ])
        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfCorrected',
            bestOf: corrected,
            correction: { kind: 'resultAdded', winner: 0 },
            reopened: false,
          },
        ])

        // A 1-0 head start makes the first game played game 2
        const first = await playGame(id, J)
        expect(loadGameRequests[0].bestOf).toMatchObject({
          gameNumber: 2,
          sides: [{ score: 1 }, { score: 0 }],
        })
        addResult(1)
        const ids = [addedResultId(id, 0), addedResultId(id, 2)]
        expect(new Set(ids).size).toBe(2)

        fakeNydus.publish.mockClear()
        const removed = removeResult(ids[0])
        expect(removed.games).toEqual([
          { gameId: first, players: PLAYED, status: 'won', winner: 1 },
          { resultId: ids[1], status: 'won', winner: 1 },
        ])
        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfCorrected',
            bestOf: removed,
            correction: { kind: 'resultRemoved', winner: 0 },
            reopened: false,
          },
        ])

        const notFound = codeError(LobbyServiceErrorCode.BestOfResultNotFound)
        expect(() => removeResult(ids[0])).toThrow(notFound)
        // A game isn't a hand-added result, nor the other way around
        expect(() => removeResult(first)).toThrow(notFound)
        expect(() => setResult(ids[1], won(0))).toThrow(notFound)
      })

      test('a correction that decides the series ends it after announcing the correction', async () => {
        const id = await createTeamLobby()
        startBestOf()
        await playGame(id, H)
        fakeNydus.publish.mockClear()

        const corrected = addResult(0)

        expect(corrected.outcome).toEqual({ kind: 'won', winner: 0 })
        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfCorrected',
            bestOf: corrected,
            correction: { kind: 'resultAdded', winner: 0 },
            reopened: false,
          },
          { type: 'bestOfEnded', bestOf: corrected },
        ])
        await launchGame(id)
        expect(lastLoadRequest()).not.toHaveProperty('bestOf')
      })

      test("a correction that leaves it ended the same way doesn't announce its end again", async () => {
        const id = await createTeamLobby()
        startBestOf()
        await playGame(id, H)
        await playGame(id, H)
        expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 0 })
        fakeNydus.publish.mockClear()

        addResult(1)

        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfCorrected',
            bestOf: expect.objectContaining({ outcome: { kind: 'won', winner: 0 } }),
            correction: { kind: 'resultAdded', winner: 1 },
            reopened: false,
          },
        ])
      })

      test('a correction that takes the deciding win away reopens it', async () => {
        const id = await createTeamLobby()
        startBestOf()
        await playGame(id, J)
        const second = await playGame(id, H)
        const third = await playGame(id, H)
        expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 0 })
        fakeNydus.publish.mockClear()

        const corrected = setResult(third, { status: 'notCounted' })

        expect(corrected).not.toHaveProperty('outcome')
        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfCorrected',
            bestOf: corrected,
            correction: { kind: 'gameResult', gameId: third, result: { status: 'notCounted' } },
            reopened: true,
          },
        ])
        // Running again, so the next game is one of its games, replaying the one that didn't count
        const fourth = await launchGame(id)
        expect(lastLoadRequest().bestOf).toMatchObject({
          gameNumber: 3,
          sides: [{ score: 1 }, { score: 1 }],
        })
        expect(runningBestOf(id).games.slice(1)).toEqual([
          { gameId: second, players: PLAYED, status: 'won', winner: 0 },
          { gameId: third, players: PLAYED, status: 'notCounted' },
          { gameId: fourth, players: PLAYED, status: 'pending' },
        ])
      })

      test('a correction that gives the win to the other side announces the new end', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 1 })
        const first = await playGame(id, H)
        fakeNydus.publish.mockClear()

        const corrected = setResult(first, won(1))

        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfCorrected',
            bestOf: corrected,
            correction: { kind: 'gameResult', gameId: first, result: won(1) },
            reopened: false,
          },
          {
            type: 'bestOfEnded',
            bestOf: expect.objectContaining({ outcome: { kind: 'won', winner: 1 } }),
          },
        ])
      })

      test('a series the host ended early stays ended until its results decide it', async () => {
        const id = await createTeamLobby()
        startBestOf()
        addResult(0)
        lobbyService.endBestOf({ client: host.client })
        fakeNydus.publish.mockClear()

        addResult(1)
        expect(runningBestOf(id).outcome).toEqual({ kind: 'unfinished' })
        expect(bestOfEvents(id).map(event => event.type)).toEqual(['bestOfCorrected'])

        addResult(0)
        expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 0 })
        expect(bestOfEvents(id).map(event => event.type)).toEqual([
          'bestOfCorrected',
          'bestOfCorrected',
          'bestOfEnded',
        ])
      })

      test('a pending game of a series a correction decided still settles', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 2 })
        await playGame(id, H)
        const second = await launchGame(id)
        await endGame(second)
        addResult(1)
        expect(runningBestOf(id).outcome).toEqual({ kind: 'drawn' })
        fakeNydus.publish.mockClear()

        // Its result decides the series anew
        await settle(second, [
          [H, 'win'],
          [J, 'loss'],
        ])

        expect(lobbyPublishes(id).map(data => data.type)).toEqual([
          'seriesGameUpdated',
          'bestOfEnded',
        ])
        expect(runningBestOf(id).games[1]).toEqual({
          gameId: second,
          players: PLAYED,
          status: 'won',
          winner: 0,
        })
        expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 0 })
      })

      test('a pending game that settles without changing the outcome is an update', async () => {
        const id = await createTeamLobby()
        startBestOf()
        await playGame(id, H)
        const second = await launchGame(id)
        await endGame(second)
        addResult(0)
        expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 0 })
        fakeNydus.publish.mockClear()

        await settle(second, [
          [H, 'loss'],
          [J, 'win'],
        ])

        expect(bestOfEvents(id)).toEqual([
          {
            type: 'bestOfUpdated',
            bestOf: expect.objectContaining({ outcome: { kind: 'won', winner: 0 } }),
          },
        ])
        expect(runningBestOf(id).games[1]).toEqual({
          gameId: second,
          players: PLAYED,
          status: 'won',
          winner: 1,
        })
      })

      test('starting another series stops counting the pending games of the one before', async () => {
        const id = await createTeamLobby()
        startBestOf()
        await playGame(id, H)
        const second = await launchGame(id)
        await endGame(second)
        addResult(0)
        expect(lobbyService.bestOfs.get(id)![0].outcome).toEqual({ kind: 'won', winner: 0 })
        fakeNydus.publish.mockClear()

        startBestOf([[J], [H]])

        const [previous, started] = lobbyService.bestOfs.get(id)!
        expect(previous.games[1]).toEqual({ gameId: second, players: PLAYED, status: 'notCounted' })
        expect(previous.outcome).toEqual({ kind: 'won', winner: 0 })
        expect(lobbyService.bestOfLaunchSides.has(second)).toBe(false)
        expect(bestOfEvents(id)).toEqual([
          { type: 'bestOfUpdated', bestOf: previous },
          { type: 'bestOfStarted', bestOf: started },
        ])

        // A result that settles for it afterwards changes neither series
        fakeNydus.publish.mockClear()
        await settle(second, [
          [H, 'loss'],
          [J, 'win'],
        ])
        expect(bestOfEvents(id)).toEqual([])
        expect(lobbyService.bestOfs.get(id)).toEqual([previous, started])
      })

      test('starting another series after one with no pending game only starts it', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 1 })
        await playGame(id, H)
        const previous = lobbyService.bestOfs.get(id)![0]
        fakeNydus.publish.mockClear()

        startBestOf()

        expect(bestOfEvents(id).map(event => event.type)).toEqual(['bestOfStarted'])
        expect(lobbyService.bestOfs.get(id)![0]).toBe(previous)
      })

      test("only the lobby's latest series can be corrected, ended or not", async () => {
        const id = await createTeamLobby()
        expect(() => addResult(0)).toThrow(codeError(LobbyServiceErrorCode.NoBestOf))
        expect(() => setResult('game-1', won(0))).toThrow(codeError(LobbyServiceErrorCode.NoBestOf))

        startBestOf([[H], [J]], { length: 1 })
        const first = await playGame(id, H)
        // Still correctable once it ended
        setResult(first, won(1))
        expect(lobbyService.bestOfs.get(id)![0].outcome).toEqual({ kind: 'won', winner: 1 })

        startBestOf()
        expect(() => setResult(first, won(0))).toThrow(
          codeError(LobbyServiceErrorCode.BestOfResultNotFound),
        )
        addResult(0)
        expect(lobbyService.bestOfs.get(id)![0].games).toHaveLength(1)
        expect(runningBestOf(id).games).toHaveLength(1)
      })

      test('adding results is refused once the score holds as many wins as a series can', async () => {
        const id = await createTeamLobby()
        startBestOf()
        for (let i = 0; i < BEST_OF_MAX_LENGTH; i++) {
          addResult(i % 2 === 0 ? 0 : 1)
        }

        expect(() => addResult(1)).toThrow(codeError(LobbyServiceErrorCode.InvalidBestOf))
        expect(runningBestOf(id).games).toHaveLength(BEST_OF_MAX_LENGTH)
        // Over-full, and still decided
        expect(runningBestOf(id).outcome).toEqual({ kind: 'won', winner: 0 })
      })

      test('the next game launched carries the corrected score, game number and format', async () => {
        const id = await createTeamLobby()
        startBestOf([[H], [J]], { length: 4, playAll: true })
        const first = await playGame(id, H)
        addResult(1)
        addResult(1)
        setResult(first, { status: 'notCounted' })

        await launchGame(id)

        expect(lastLoadRequest().bestOf).toEqual({
          length: 4,
          playAll: true,
          gameNumber: 3,
          sides: [
            { players: [H], score: 0 },
            { players: [J], score: 2 },
          ],
        })
      })
    })
  })
})
