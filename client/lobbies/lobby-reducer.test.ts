import { describe, expect, test } from 'vitest'
import { GameType } from '../../common/games/game-type'
import { BenchedUser, Lobby } from '../../common/lobbies'
import { LobbyBestOfJson, LobbyBestOfSides } from '../../common/lobbies/lobby-best-of'
import {
  LobbyLaunchJson,
  LobbyMapStatus,
  LobbyMemberMapStatusJson,
  LobbySeriesGameJson,
} from '../../common/lobbies/lobby-network'
import { Slot, SlotType } from '../../common/lobbies/slot'
import { MapInfo, SbMapId } from '../../common/maps'
import { RolledOutcome } from '../../common/rolled-outcomes'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import { MessagingActions } from '../messaging/actions'
import { CommonMessageType, CommonWhisperEchoMessage } from '../messaging/message-records'
import { LobbyActions } from './actions'
import {
  BenchJoinMessage,
  JoinLobbyMessage,
  KickLobbyPlayerMessage,
  LobbyMapQueueAdvanceMessage,
  LobbyMemberGameEndedMessage,
  LobbyMessageType,
  LobbyRegroupMessage,
  SettingsChangeMessage,
} from './lobby-message-records'
import lobbyReducerImport, { CurrentLobbyState, isInLobby } from './lobby-reducer'
import { groupSessionGames } from './room/best-of-display'

// `immerKeyedReducer` accepts any action with a string `type`. These tests only ever feed it lobby
// actions, so narrow the parameter to those, both for the extra checking and so that action objects
// can be written inline without tripping excess property checks.
const lobbyReducer: (
  state: CurrentLobbyState | undefined,
  action: LobbyActions | MessagingActions,
) => CurrentLobbyState = lobbyReducerImport

const HOST_SLOT: Slot = {
  type: SlotType.Human,
  userId: 1 as any,
  race: 'r',
  id: 'host-slot',
  joinedAt: 0,
  hasForcedRace: false,
  playerId: 0,
  typeId: 0,
}

const SLOT_A: Slot = {
  type: SlotType.Human,
  userId: 2 as any,
  race: 'z',
  id: 'slot-a',
  joinedAt: 0,
  hasForcedRace: false,
  playerId: 1,
  typeId: 0,
}

const SLOT_B: Slot = {
  type: SlotType.Open,
  race: 'r',
  id: 'slot-b',
  joinedAt: 0,
  hasForcedRace: false,
  playerId: 2,
  typeId: 0,
}

const LOBBY: Lobby = {
  id: 'lobby-1' as any,
  name: 'Test Lobby',
  map: undefined,
  mapQueue: [],
  gameType: GameType.Melee,
  gameSubType: 0,
  teams: [
    {
      name: 'Team 1',
      teamId: 0,
      isObserver: false,
      slots: [HOST_SLOT, SLOT_A, SLOT_B],
      hiddenSlots: [],
    },
  ],
  bench: [],
  host: HOST_SLOT,
  useLegacyLimits: false,
  starcraftCompatibleReplays: false,
  lockedAlliances: false,
  visibility: 'listed',
  createdAt: 0,
}

const BENCHED_USER: BenchedUser = {
  userId: 4 as any,
  race: 't',
  joinedAt: 0,
}

const SERIES_GAME: LobbySeriesGameJson = {
  gameId: 'game-0',
  mapId: 'map-1' as SbMapId,
  teams: [
    {
      teamId: 1,
      name: 'Team 1',
      players: [{ type: 'human', userId: HOST_SLOT.userId!, race: 'r' }],
    },
    { teamId: 2, name: 'Team 2', players: [{ type: 'computer', race: 'z' }] },
  ],
}

const OBSERVER_OPEN_SLOT: Slot = {
  ...SLOT_B,
  id: 'observer-open-slot',
}

const TEAM_LOBBY: Lobby = {
  ...LOBBY,
  gameType: GameType.TeamMelee,
  teams: [
    { ...LOBBY.teams[0], name: 'Alpha', teamId: 10 },
    {
      name: 'Observers',
      teamId: 99,
      isObserver: true,
      slots: [OBSERVER_OPEN_SLOT],
      hiddenSlots: [],
    },
  ],
}

function lastJoinMessage(state: CurrentLobbyState): JoinLobbyMessage {
  const message = state.chat.findLast(message => message.type === LobbyMessageType.JoinLobby)
  if (!message) throw new Error('Expected a join message')
  return message
}

function initAction(
  extra: Partial<{
    readyUsers: SbUserId[]
    shuffleCount: number
    mapStatuses: LobbyMemberMapStatusJson[]
    series: LobbySeriesGameJson[]
    bestOfs: LobbyBestOfJson[]
  }> = {},
  lobby: Lobby = LOBBY,
): LobbyActions {
  return {
    type: '@lobbies/init',
    payload: {
      type: 'init',
      lobby,
      userInfos: [],
      readyUsers: extra.readyUsers ?? [],
      shuffleCount: extra.shuffleCount ?? 0,
      mapStatuses: extra.mapStatuses ?? [],
      series: extra.series ?? [],
      bestOfs: extra.bestOfs ?? [],
    },
  }
}

/** Who played the games of the best-of fixtures. */
const PLAYERS: LobbyBestOfSides = [[HOST_SLOT.userId!], [SLOT_A.userId!]]

const BEST_OF: LobbyBestOfJson = {
  id: '1',
  length: 3,
  sides: [[HOST_SLOT.userId!], [SLOT_A.userId!]],
  games: [],
}

/** Seeds explicit ready marks, including one the host can retain from before their promotion. */
function readyBoth(state: CurrentLobbyState): CurrentLobbyState {
  let next = lobbyReducer(state, {
    type: '@lobbies/updateReadyChange',
    payload: { type: 'readyChange', userId: HOST_SLOT.userId!, isReady: true },
  })
  next = lobbyReducer(next, {
    type: '@lobbies/updateReadyChange',
    payload: { type: 'readyChange', userId: SLOT_A.userId!, isReady: true },
  })
  return next
}

function chatAction(text: string, emote?: boolean, outcome?: RolledOutcome): LobbyActions {
  return {
    type: '@lobbies/updateChatMessage',
    payload: {
      type: 'chat',
      message: {
        lobbyName: LOBBY.name,
        time: 27,
        from: HOST_SLOT.userId!,
        text,
        ...(emote ? { emote: true } : {}),
        ...(outcome ? { outcome } : {}),
      },
      mentions: [],
      channelMentions: [],
    },
  }
}

/** A message this client puts in the lobby log itself, which is not the lobby talking. */
function echoMessage(id: string): CommonWhisperEchoMessage {
  return {
    id,
    type: CommonMessageType.WhisperEcho,
    time: 27,
    direction: 'incoming',
    counterpartId: makeSbUserId(9),
    text: 'hello from elsewhere',
  }
}

function appendLocalMessageAction(id: string): MessagingActions {
  return {
    type: '@messaging/appendLocalMessage',
    payload: { target: { surface: 'lobby' }, message: echoMessage(id) },
  }
}

describe('client/lobbies/lobby-reducer', () => {
  test('init stores the payload lobby as state.info directly', () => {
    const state = lobbyReducer(undefined, initAction())

    expect(state.info).toBe(LOBBY)
  })

  test('a Melee arrival keeps no subtext after moving into an observer slot', () => {
    let state = lobbyReducer(undefined, initAction({}, { ...TEAM_LOBBY, gameType: GameType.Melee }))
    const arrivingSlot: Slot = {
      ...SLOT_B,
      id: 'arriving-slot',
      type: SlotType.Human,
      userId: makeSbUserId(3),
    }
    state = lobbyReducer(state, {
      type: '@lobbies/updateSlotCreate',
      payload: { type: 'slotCreate', teamIndex: 0, slotIndex: 2, slot: arrivingSlot },
    })
    const arrival = lastJoinMessage(state)

    state = lobbyReducer(state, {
      type: '@lobbies/updateSlotChange',
      payload: { type: 'slotChange', teamIndex: 0, slotIndex: 2, player: SLOT_B },
    })
    state = lobbyReducer(state, {
      type: '@lobbies/updateSlotChange',
      payload: {
        type: 'slotChange',
        teamIndex: 1,
        slotIndex: 0,
        player: { ...arrivingSlot, type: SlotType.Observer },
      },
    })

    expect(lastJoinMessage(state)).toBe(arrival)
    expect(lastJoinMessage(state).arrivalSeat).toBeUndefined()
  })

  test('an observer arrival keeps its observer subtext after becoming a player', () => {
    let state = lobbyReducer(undefined, initAction({}, TEAM_LOBBY))
    const arrivingSlot: Slot = {
      ...OBSERVER_OPEN_SLOT,
      id: 'arriving-slot',
      type: SlotType.Observer,
      userId: makeSbUserId(3),
    }
    state = lobbyReducer(state, {
      type: '@lobbies/updateSlotCreate',
      payload: { type: 'slotCreate', teamIndex: 1, slotIndex: 0, slot: arrivingSlot },
    })
    const arrival = lastJoinMessage(state)

    state = lobbyReducer(state, {
      type: '@lobbies/updateSlotChange',
      payload: { type: 'slotChange', teamIndex: 1, slotIndex: 0, player: OBSERVER_OPEN_SLOT },
    })
    state = lobbyReducer(state, {
      type: '@lobbies/updateSlotChange',
      payload: {
        type: 'slotChange',
        teamIndex: 0,
        slotIndex: 2,
        player: { ...arrivingSlot, type: SlotType.Human },
      },
    })

    expect(lastJoinMessage(state)).toBe(arrival)
    expect(lastJoinMessage(state).arrivalSeat).toEqual({ kind: 'observer' })
  })

  test.each([GameType.TeamMelee, GameType.UseMapSettings])(
    'a team arrival in %s keeps its team snapshot after lobby settings change',
    gameType => {
      let state = lobbyReducer(undefined, initAction({}, { ...TEAM_LOBBY, gameType }))
      const arrivingSlot: Slot = {
        ...SLOT_B,
        id: 'arriving-slot',
        type: SlotType.Human,
        userId: makeSbUserId(3),
      }
      state = lobbyReducer(state, {
        type: '@lobbies/updateSlotCreate',
        payload: { type: 'slotCreate', teamIndex: 0, slotIndex: 2, slot: arrivingSlot },
      })
      const arrival = lastJoinMessage(state)

      state = lobbyReducer(state, {
        type: '@lobbies/updateSettingsChange',
        payload: {
          type: 'settingsChange',
          changedSettings: ['gameType', 'gameSubType'],
          lobby: {
            ...state.info,
            gameType: GameType.Melee,
            teams: [{ ...state.info.teams[0], teamId: 20, name: 'Renamed' }, state.info.teams[1]],
          },
        },
      })

      expect(lastJoinMessage(state)).toBe(arrival)
      expect(lastJoinMessage(state).arrivalSeat).toEqual({
        kind: 'team',
        teamId: 10,
        name: 'Alpha',
      })
    },
  )

  test('slotCreate replaces the targeted slot and leaves the others untouched', () => {
    let state = lobbyReducer(undefined, initAction())

    const newSlot: Slot = {
      type: SlotType.Human,
      userId: 3 as any,
      race: 'p',
      id: 'slot-c',
      joinedAt: 0,
      hasForcedRace: false,
      playerId: 2,
      typeId: 0,
    }
    state = lobbyReducer(state, {
      type: '@lobbies/updateSlotCreate',
      payload: { type: 'slotCreate', teamIndex: 0, slotIndex: 2, slot: newSlot },
    })

    expect(state.info.teams[0].slots[2]).toEqual(newSlot)
    expect(state.info.teams[0].slots[0]).toEqual(HOST_SLOT)
    expect(state.info.teams[0].slots[1]).toEqual(SLOT_A)
  })

  test('raceChange updates just the race of the targeted slot', () => {
    let state = lobbyReducer(undefined, initAction())

    state = lobbyReducer(state, {
      type: '@lobbies/updateRaceChange',
      payload: { type: 'raceChange', teamIndex: 0, slotIndex: 1, newRace: 'p' },
    })

    expect(state.info.teams[0].slots[1]).toEqual({ ...SLOT_A, race: 'p' })
    expect(state.info.teams[0].slots[0]).toEqual(HOST_SLOT)
    expect(state.info.teams[0].slots[2]).toEqual(SLOT_B)
  })

  test('a slotCreate trailing our own kick does not throw and leaves us out of the lobby', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/updateKickSelf' })

    expect(() => {
      state = lobbyReducer(state, {
        type: '@lobbies/updateSlotCreate',
        payload: { type: 'slotCreate', teamIndex: 0, slotIndex: 1, slot: SLOT_A },
      })
    }).not.toThrow()

    expect(state.info.name).toBe('')
    expect(isInLobby(state)).toBe(false)
  })

  test('a raceChange trailing our own leave does not throw and leaves us out of the lobby', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/updateLeaveSelf' })

    expect(() => {
      state = lobbyReducer(state, {
        type: '@lobbies/updateRaceChange',
        payload: { type: 'raceChange', teamIndex: 0, slotIndex: 1, newRace: 'p' },
      })
    }).not.toThrow()

    expect(state.info.name).toBe('')
    expect(isInLobby(state)).toBe(false)
  })

  test('a hostChange trailing our own ban does not throw and leaves us out of the lobby', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/updateBanSelf' })

    expect(() => {
      state = lobbyReducer(state, {
        type: '@lobbies/updateHostChange',
        payload: SLOT_A,
      })
    }).not.toThrow()

    expect(state.info.name).toBe('')
    expect(isInLobby(state)).toBe(false)
  })

  test('chat while activated stays read; leaving with messages in the log queues hasUnread', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/activate' })
    expect(state.activated).toBe(true)
    expect(state.hasUnread).toBe(false)

    state = lobbyReducer(state, chatAction('hey'))
    expect(state.hasUnread).toBe(false)

    state = lobbyReducer(state, { type: '@lobbies/updateLeaveSelf' })
    expect(state.chat).toHaveLength(0)
    expect(state.activated).toBe(false)
    expect(state.hasUnread).toBe(true)
  })

  test('an arriving action line keeps its emote flag', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, chatAction('waves', true))

    expect(state.chat[state.chat.length - 1]).toMatchObject({ emote: true })
  })

  test('an arriving action line keeps its outcome', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, chatAction('', true, { kind: 'roll', max: 100, value: 42 }))

    expect(state.chat[state.chat.length - 1]).toMatchObject({
      outcome: { kind: 'roll', max: 100, value: 42 },
    })
  })

  test('an ordinary chat message carries no outcome', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, chatAction('hey'))

    expect(state.chat[state.chat.length - 1]).not.toHaveProperty('outcome')
  })

  test('chat while deactivated marks unread; activating clears it', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/activate' })
    state = lobbyReducer(state, { type: '@lobbies/deactivate' })

    state = lobbyReducer(state, chatAction('hey'))
    expect(state.hasUnread).toBe(true)

    state = lobbyReducer(state, { type: '@lobbies/activate' })
    expect(state.hasUnread).toBe(false)
  })

  test('actions arriving while out of a lobby leave the state referentially unchanged', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/updateLeaveSelf' })
    // The first out-of-lobby action still settles the hasUnread queued up by leaving
    state = lobbyReducer(state, { type: '@lobbies/deactivate' })

    const settled = lobbyReducer(state, { type: '@lobbies/deactivate' })
    expect(settled).toBe(state)
  })

  test('the chat cap trims at most one entry per push, even for multi-message pushes', () => {
    let state = lobbyReducer(undefined, initAction())
    // The init self-join message plus 199 chat messages fills the log to the 200-message cap
    for (let i = 1; i < 200; i++) {
      state = lobbyReducer(state, chatAction(`msg ${i}`))
    }
    expect(state.chat).toHaveLength(200)

    state = lobbyReducer(state, chatAction('one more'))
    expect(state.chat).toHaveLength(200)

    // The countdown start pushes two messages (started + first tick) but still trims just one
    state = lobbyReducer(state, {
      type: '@lobbies/updateCountdownStart',
      payload: { remainingMs: 5000 },
    })
    expect(state.chat).toHaveLength(201)
  })

  test('a slotCreate naming a team the current layout does not have is dropped', () => {
    let state = lobbyReducer(undefined, initAction())

    expect(() => {
      state = lobbyReducer(state, {
        type: '@lobbies/updateSlotCreate',
        payload: { type: 'slotCreate', teamIndex: 3, slotIndex: 0, slot: SLOT_A },
      })
    }).not.toThrow()

    expect(state.info.teams).toHaveLength(1)
    expect(state.info.teams[0].slots).toEqual([HOST_SLOT, SLOT_A, SLOT_B])
  })

  test('a raceChange naming a slot past the end of its team is dropped', () => {
    let state = lobbyReducer(undefined, initAction())

    expect(() => {
      state = lobbyReducer(state, {
        type: '@lobbies/updateRaceChange',
        payload: { type: 'raceChange', teamIndex: 0, slotIndex: 7, newRace: 'p' },
      })
    }).not.toThrow()

    expect(state.info.teams[0].slots).toEqual([HOST_SLOT, SLOT_A, SLOT_B])
  })

  test('a slotChange naming a slot past the end of its team is dropped', () => {
    let state = lobbyReducer(undefined, initAction())

    expect(() => {
      state = lobbyReducer(state, {
        type: '@lobbies/updateSlotChange',
        payload: { type: 'slotChange', teamIndex: 0, slotIndex: 7, player: SLOT_A },
      })
    }).not.toThrow()

    expect(state.info.teams[0].slots).toEqual([HOST_SLOT, SLOT_A, SLOT_B])
  })

  test('settingsChange replaces state.info with the reconciled lobby and logs a chat message', () => {
    let state = lobbyReducer(undefined, initAction())

    const newLobby: Lobby = { ...LOBBY, useLegacyLimits: true }
    state = lobbyReducer(state, {
      type: '@lobbies/updateSettingsChange',
      payload: { type: 'settingsChange', changedSettings: ['useLegacyLimits'], lobby: newLobby },
    })

    expect(state.info).toBe(newLobby)
    const lastMessage = state.chat[state.chat.length - 1]
    expect(lastMessage.type).toBe(LobbyMessageType.LobbySettingsChange)
    expect((lastMessage as SettingsChangeMessage).changedSettings).toEqual(['useLegacyLimits'])
  })

  test('settingsChange logs a bench-join for a user newly benched by the reconciled lobby', () => {
    let state = lobbyReducer(undefined, initAction())

    const alreadyBenched: BenchedUser = { userId: 5 as any, race: 'z', joinedAt: 0 }
    state = lobbyReducer(state, {
      type: '@lobbies/updateSettingsChange',
      payload: {
        type: 'settingsChange',
        changedSettings: ['gameType'],
        lobby: { ...LOBBY, bench: [alreadyBenched] },
      },
    })
    const chatLengthAfterFirstChange = state.chat.length

    const newlyBenched: BenchedUser = { userId: SLOT_A.userId!, race: SLOT_A.race, joinedAt: 0 }
    state = lobbyReducer(state, {
      type: '@lobbies/updateSettingsChange',
      payload: {
        type: 'settingsChange',
        changedSettings: ['gameSubType'],
        lobby: { ...LOBBY, bench: [alreadyBenched, newlyBenched] },
      },
    })

    // The already-benched user gets no new line, only the newly-displaced one does
    expect(state.chat.length).toBe(chatLengthAfterFirstChange + 2)

    const settingsMessage = state.chat[state.chat.length - 2]
    expect(settingsMessage.type).toBe(LobbyMessageType.LobbySettingsChange)

    const benchMessage = state.chat[state.chat.length - 1]
    expect(benchMessage.type).toBe(LobbyMessageType.LobbyBenchJoin)
    expect((benchMessage as BenchJoinMessage).userId).toBe(newlyBenched.userId)
  })

  test('a settingsChange trailing our own leave does not throw and leaves us out of the lobby', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/updateLeaveSelf' })

    expect(() => {
      state = lobbyReducer(state, {
        type: '@lobbies/updateSettingsChange',
        payload: { type: 'settingsChange', changedSettings: ['gameType'], lobby: { ...LOBBY } },
      })
    }).not.toThrow()

    expect(state.info.name).toBe('')
    expect(isInLobby(state)).toBe(false)
  })

  test('benchAdd pushes the user onto the bench and logs a chat message', () => {
    let state = lobbyReducer(undefined, initAction())

    state = lobbyReducer(state, {
      type: '@lobbies/updateBenchAdd',
      payload: { type: 'benchAdd', user: BENCHED_USER },
    })

    expect(state.info.bench).toEqual([BENCHED_USER])
    const lastMessage = state.chat[state.chat.length - 1]
    expect(lastMessage.type).toBe(LobbyMessageType.LobbyBenchJoin)
    expect((lastMessage as BenchJoinMessage).userId).toBe(BENCHED_USER.userId)
  })

  test('a benchAdd trailing our own kick does not throw and leaves us out of the lobby', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/updateKickSelf' })

    expect(() => {
      state = lobbyReducer(state, {
        type: '@lobbies/updateBenchAdd',
        payload: { type: 'benchAdd', user: BENCHED_USER },
      })
    }).not.toThrow()

    expect(state.info.name).toBe('')
    expect(isInLobby(state)).toBe(false)
  })

  test('a benchRemove without a reason (a seating) logs no chat message', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, {
      type: '@lobbies/updateBenchAdd',
      payload: { type: 'benchAdd', user: BENCHED_USER },
    })
    const chatLengthAfterAdd = state.chat.length

    state = lobbyReducer(state, {
      type: '@lobbies/updateBenchRemove',
      payload: { type: 'benchRemove', userId: BENCHED_USER.userId },
    })

    expect(state.info.bench).toEqual([])
    expect(state.chat.length).toBe(chatLengthAfterAdd)
  })

  test('a benchRemove carrying a departure reason logs the matching chat message', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, {
      type: '@lobbies/updateBenchAdd',
      payload: { type: 'benchAdd', user: BENCHED_USER },
    })

    state = lobbyReducer(state, {
      type: '@lobbies/updateBenchRemove',
      payload: { type: 'benchRemove', userId: BENCHED_USER.userId, reason: 'kicked' },
    })

    expect(state.info.bench).toEqual([])
    const lastMessage = state.chat[state.chat.length - 1]
    expect(lastMessage.type).toBe(LobbyMessageType.KickLobbyPlayer)
    expect((lastMessage as KickLobbyPlayerMessage).userId).toBe(BENCHED_USER.userId)
  })

  test('a benchRemove trailing our own ban does not throw and leaves us out of the lobby', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/updateBanSelf' })

    expect(() => {
      state = lobbyReducer(state, {
        type: '@lobbies/updateBenchRemove',
        payload: { type: 'benchRemove', userId: BENCHED_USER.userId },
      })
    }).not.toThrow()

    expect(state.info.name).toBe('')
    expect(isInLobby(state)).toBe(false)
  })

  test('gameStarted keeps state.info and sets runState', () => {
    let state = lobbyReducer(undefined, initAction())

    state = lobbyReducer(state, {
      type: '@lobbies/updateGameStarted',
      payload: {
        runState: {
          gameId: 'game-1',
          inGameUsers: [HOST_SLOT.userId!, SLOT_A.userId!],
          elapsedMs: 0,
        },
      },
    })

    expect(state.info).toBe(LOBBY)
    expect(state.runState?.gameId).toBe('game-1')
    expect(state.runState?.inGameUsers).toEqual([HOST_SLOT.userId, SLOT_A.userId])
    const lastMessage = state.chat[state.chat.length - 1]
    expect(lastMessage.type).toBe(LobbyMessageType.LobbyGameStarted)
  })

  test('a gameStarted trailing our own leave does not throw and leaves us out of the lobby', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/updateLeaveSelf' })

    expect(() => {
      state = lobbyReducer(state, {
        type: '@lobbies/updateGameStarted',
        payload: {
          runState: { gameId: 'game-1', inGameUsers: [], elapsedMs: 0 },
        },
      })
    }).not.toThrow()

    expect(state.info.name).toBe('')
    expect(state.runState).toBeUndefined()
    expect(isInLobby(state)).toBe(false)
  })

  test('memberGameEnded removes the user from runState.inGameUsers and logs a chat message', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, {
      type: '@lobbies/updateGameStarted',
      payload: {
        runState: {
          gameId: 'game-1',
          inGameUsers: [HOST_SLOT.userId!, SLOT_A.userId!],
          elapsedMs: 0,
        },
      },
    })

    state = lobbyReducer(state, {
      type: '@lobbies/updateMemberGameEnded',
      payload: { type: 'memberGameEnded', userId: HOST_SLOT.userId! },
    })

    expect(state.runState?.inGameUsers).toEqual([SLOT_A.userId])
    const lastMessage = state.chat[state.chat.length - 1]
    expect(lastMessage.type).toBe(LobbyMessageType.LobbyMemberGameEnded)
    expect((lastMessage as LobbyMemberGameEndedMessage).userId).toBe(HOST_SLOT.userId)
  })

  test('a member leaving during the game is no longer counted as in it', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, {
      type: '@lobbies/updateGameStarted',
      payload: {
        runState: {
          gameId: 'game-1',
          inGameUsers: [HOST_SLOT.userId!, SLOT_A.userId!],
          elapsedMs: 0,
        },
      },
    })

    state = lobbyReducer(state, {
      type: '@lobbies/updateLeave',
      payload: { type: 'leave', player: SLOT_A },
    })

    expect(state.runState?.inGameUsers).toEqual([HOST_SLOT.userId])
  })

  test('regroup clears runState and logs the finished game', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, {
      type: '@lobbies/updateGameStarted',
      payload: {
        runState: { gameId: 'game-1', inGameUsers: [], elapsedMs: 0 },
      },
    })

    state = lobbyReducer(state, {
      type: '@lobbies/updateRegroup',
      payload: { type: 'regroup', game: { ...SERIES_GAME, gameId: 'game-1' } },
    })

    expect(state.info).toBe(LOBBY)
    expect(state.runState).toBeUndefined()
    expect(state.series.map(g => g.gameId)).toEqual(['game-1'])
    const lastMessage = state.chat[state.chat.length - 1]
    expect(lastMessage.type).toBe(LobbyMessageType.LobbyRegroup)
    expect((lastMessage as LobbyRegroupMessage).gameId).toBe('game-1')
  })

  describe('map queue advance', () => {
    const FIGHTING_SPIRIT = { id: 'fighting-spirit' as SbMapId, name: 'Fighting Spirit' } as MapInfo
    const CIRCUIT_BREAKER = { id: 'circuit-breaker' as SbMapId, name: 'Circuit Breaker' } as MapInfo
    const POLYPOID = { id: 'polypoid' as SbMapId, name: 'Polypoid' } as MapInfo

    const QUEUED_LOBBY: Lobby = {
      ...LOBBY,
      map: FIGHTING_SPIRIT,
      mapQueue: [POLYPOID, CIRCUIT_BREAKER, FIGHTING_SPIRIT],
    }

    test('takes the new lobby and names the map it moved on to and the ones it skipped', () => {
      let state = lobbyReducer(undefined, initAction({}, QUEUED_LOBBY))
      const advanced: Lobby = { ...QUEUED_LOBBY, map: CIRCUIT_BREAKER, mapQueue: [FIGHTING_SPIRIT] }

      state = lobbyReducer(state, {
        type: '@lobbies/updateMapQueueAdvance',
        payload: { type: 'mapQueueAdvance', skippedMapIds: [POLYPOID.id], lobby: advanced },
      })

      expect(state.info).toBe(advanced)
      const lastMessage = state.chat[state.chat.length - 1] as LobbyMapQueueAdvanceMessage
      expect(lastMessage.type).toBe(LobbyMessageType.LobbyMapQueueAdvance)
      expect(lastMessage.mapName).toBe('Circuit Breaker')
      expect(lastMessage.skippedMapNames).toEqual(['Polypoid'])
    })

    test('names no map when every queued map was skipped', () => {
      const lobby: Lobby = { ...QUEUED_LOBBY, mapQueue: [POLYPOID] }
      let state = lobbyReducer(undefined, initAction({}, lobby))

      state = lobbyReducer(state, {
        type: '@lobbies/updateMapQueueAdvance',
        payload: {
          type: 'mapQueueAdvance',
          skippedMapIds: [POLYPOID.id],
          lobby: { ...lobby, mapQueue: [] },
        },
      })

      const lastMessage = state.chat[state.chat.length - 1] as LobbyMapQueueAdvanceMessage
      expect(lastMessage.mapName).toBeUndefined()
      expect(lastMessage.skippedMapNames).toEqual(['Polypoid'])
    })

    test('announces the members a smaller map puts on the bench', () => {
      let state = lobbyReducer(undefined, initAction({}, QUEUED_LOBBY))
      const benched: BenchedUser = { userId: SLOT_B.userId!, race: 'r', joinedAt: 0 }

      state = lobbyReducer(state, {
        type: '@lobbies/updateMapQueueAdvance',
        payload: {
          type: 'mapQueueAdvance',
          skippedMapIds: [],
          lobby: {
            ...QUEUED_LOBBY,
            map: POLYPOID,
            mapQueue: [CIRCUIT_BREAKER, FIGHTING_SPIRIT],
            bench: [benched],
          },
        },
      })

      const lastMessage = state.chat[state.chat.length - 1] as BenchJoinMessage
      expect(lastMessage.type).toBe(LobbyMessageType.LobbyBenchJoin)
      expect(lastMessage.userId).toBe(SLOT_B.userId)
    })
  })

  test('init stores runState when the event carries one (e.g. joining an in-game lobby)', () => {
    const state = lobbyReducer(undefined, {
      type: '@lobbies/init',
      payload: {
        type: 'init',
        lobby: LOBBY,
        userInfos: [],
        readyUsers: [],
        shuffleCount: 0,
        mapStatuses: [],
        series: [],
        bestOfs: [],
        runState: { gameId: 'game-2', inGameUsers: [HOST_SLOT.userId!], elapsedMs: 0 },
      },
    })

    expect(state.runState?.gameId).toBe('game-2')
    expect(state.runState?.inGameUsers).toEqual([HOST_SLOT.userId])
  })

  test('init picks up a game launch already under way', () => {
    const initDuring = (launch: LobbyLaunchJson) =>
      lobbyReducer(undefined, {
        type: '@lobbies/init',
        payload: {
          type: 'init',
          lobby: LOBBY,
          userInfos: [],
          readyUsers: [],
          shuffleCount: 0,
          mapStatuses: [],
          series: [],
          bestOfs: [],
          launch,
        },
      })

    expect(
      initDuring({ phase: 'countingDown', countdown: { remainingMs: 2500 } }).loadingState,
    ).toEqual({
      isCountingDown: true,
      countdownTimer: 3,
      isLoading: false,
    })
    expect(initDuring({ phase: 'loading' }).loadingState).toEqual({
      isCountingDown: false,
      countdownTimer: -1,
      isLoading: true,
    })
  })

  test('a countdown start shows the seconds the server says are left', () => {
    const startWith = (remainingMs: number) =>
      lobbyReducer(lobbyReducer(undefined, initAction()), {
        type: '@lobbies/updateCountdownStart',
        payload: { remainingMs },
      }).loadingState

    expect(startWith(5000)).toEqual({ isCountingDown: true, countdownTimer: 5, isLoading: false })
    expect(startWith(3000)).toEqual({ isCountingDown: true, countdownTimer: 3, isLoading: false })
    // A countdown that is nearly over still shows its last second rather than zero
    expect(startWith(0)).toEqual({ isCountingDown: true, countdownTimer: 1, isLoading: false })
  })

  test('init seeds the ready members and the games played so far', () => {
    const state = lobbyReducer(
      undefined,
      initAction({ readyUsers: [SLOT_A.userId!], series: [SERIES_GAME] }),
    )

    expect(state.readyUserIds).toEqual([SLOT_A.userId])
    expect(state.series).toEqual([SERIES_GAME])
  })

  test('transferring host clears only the outgoing host ready mark', () => {
    let state = lobbyReducer(
      undefined,
      initAction({ readyUsers: [HOST_SLOT.userId!, SLOT_A.userId!, BENCHED_USER.userId] }),
    )

    state = lobbyReducer(state, {
      type: '@lobbies/updateHostChange',
      payload: SLOT_A,
    })
    expect(state.info.host.userId).toBe(SLOT_A.userId)
    expect(state.readyUserIds).toEqual([SLOT_A.userId, BENCHED_USER.userId])

    state = lobbyReducer(state, {
      type: '@lobbies/updateHostChange',
      payload: HOST_SLOT,
    })
    expect(state.readyUserIds).toEqual([BENCHED_USER.userId])
  })

  test('changing slots without changing the host user preserves ready marks', () => {
    let state = readyBoth(lobbyReducer(undefined, initAction()))

    state = lobbyReducer(state, {
      type: '@lobbies/updateHostChange',
      payload: { ...HOST_SLOT, id: 'observer-host-slot', type: SlotType.Observer },
    })
    expect(state.readyUserIds).toEqual([HOST_SLOT.userId, SLOT_A.userId])
  })

  test('readyChange adds and removes a single member, ignoring repeats', () => {
    let state = lobbyReducer(undefined, initAction())

    state = lobbyReducer(state, {
      type: '@lobbies/updateReadyChange',
      payload: { type: 'readyChange', userId: SLOT_A.userId!, isReady: true },
    })
    state = lobbyReducer(state, {
      type: '@lobbies/updateReadyChange',
      payload: { type: 'readyChange', userId: SLOT_A.userId!, isReady: true },
    })
    expect(state.readyUserIds).toEqual([SLOT_A.userId])

    state = lobbyReducer(state, {
      type: '@lobbies/updateReadyChange',
      payload: { type: 'readyChange', userId: SLOT_A.userId!, isReady: false },
    })
    expect(state.readyUserIds).toEqual([])
  })

  test('a readyChange trailing our own leave does not throw and adds nobody', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/updateLeaveSelf' })

    expect(() => {
      state = lobbyReducer(state, {
        type: '@lobbies/updateReadyChange',
        payload: { type: 'readyChange', userId: SLOT_A.userId!, isReady: true },
      })
    }).not.toThrow()

    expect(state.readyUserIds).toEqual([])
    expect(isInLobby(state)).toBe(false)
  })

  test('leaving, being kicked, and being banned each drop only that member from ready', () => {
    for (const action of [
      { type: '@lobbies/updateLeave', payload: { type: 'leave', player: SLOT_A } },
      { type: '@lobbies/updateKick', payload: { type: 'kick', player: SLOT_A } },
      { type: '@lobbies/updateBan', payload: { type: 'ban', player: SLOT_A } },
    ] as LobbyActions[]) {
      let state = readyBoth(lobbyReducer(undefined, initAction()))
      state = lobbyReducer(state, action)

      expect(state.readyUserIds).toEqual([HOST_SLOT.userId])
    }
  })

  test('a settings change other than a rename clears every ready mark', () => {
    let state = readyBoth(lobbyReducer(undefined, initAction()))

    state = lobbyReducer(state, {
      type: '@lobbies/updateSettingsChange',
      payload: { type: 'settingsChange', changedSettings: ['name'], lobby: { ...LOBBY } },
    })
    expect(state.readyUserIds).toEqual([HOST_SLOT.userId, SLOT_A.userId])

    state = lobbyReducer(state, {
      type: '@lobbies/updateSettingsChange',
      payload: { type: 'settingsChange', changedSettings: ['name', 'map'], lobby: { ...LOBBY } },
    })
    expect(state.readyUserIds).toEqual([])
  })

  test('starting a game and regrouping out of it both clear every ready mark', () => {
    let state = readyBoth(lobbyReducer(undefined, initAction()))

    state = lobbyReducer(state, {
      type: '@lobbies/updateGameStarted',
      payload: {
        runState: { gameId: 'game-1', inGameUsers: [], elapsedMs: 0 },
      },
    })
    expect(state.readyUserIds).toEqual([])

    state = readyBoth(state)
    state = lobbyReducer(state, {
      type: '@lobbies/updateRegroup',
      payload: { type: 'regroup', game: { ...SERIES_GAME, gameId: 'game-1' } },
    })
    expect(state.readyUserIds).toEqual([])
  })

  describe('map statuses', () => {
    function mapStatusAction(userId: SbUserId, status: LobbyMapStatus): LobbyActions {
      return {
        type: '@lobbies/updateMapStatusChange',
        payload: { type: 'mapStatusChange', userId, status },
      }
    }

    const BOTH_MISSING: LobbyMemberMapStatusJson[] = [
      { userId: HOST_SLOT.userId!, status: 'downloading' },
      { userId: SLOT_A.userId!, status: 'failed' },
    ]

    test('init seeds the members who are missing the map', () => {
      const state = lobbyReducer(undefined, initAction({ mapStatuses: BOTH_MISSING }))

      expect(state.mapStatuses).toEqual(BOTH_MISSING)
    })

    test('a status change records, replaces, and on ready forgets one member', () => {
      let state = lobbyReducer(undefined, initAction())

      state = lobbyReducer(state, mapStatusAction(SLOT_A.userId!, 'downloading'))
      state = lobbyReducer(state, mapStatusAction(HOST_SLOT.userId!, 'downloading'))
      expect(state.mapStatuses).toEqual([
        { userId: SLOT_A.userId, status: 'downloading' },
        { userId: HOST_SLOT.userId, status: 'downloading' },
      ])

      state = lobbyReducer(state, mapStatusAction(SLOT_A.userId!, 'failed'))
      expect(state.mapStatuses).toEqual([
        { userId: HOST_SLOT.userId, status: 'downloading' },
        { userId: SLOT_A.userId, status: 'failed' },
      ])

      state = lobbyReducer(state, mapStatusAction(SLOT_A.userId!, 'ready'))
      expect(state.mapStatuses).toEqual([{ userId: HOST_SLOT.userId, status: 'downloading' }])
    })

    test('a status change trailing our own leave records nothing', () => {
      let state = lobbyReducer(undefined, initAction())
      state = lobbyReducer(state, { type: '@lobbies/updateLeaveSelf' })

      state = lobbyReducer(state, mapStatusAction(SLOT_A.userId!, 'failed'))

      expect(state.mapStatuses).toEqual([])
    })

    test('leaving, being kicked, and being banned each drop only that member', () => {
      for (const action of [
        { type: '@lobbies/updateLeave', payload: { type: 'leave', player: SLOT_A } },
        { type: '@lobbies/updateKick', payload: { type: 'kick', player: SLOT_A } },
        { type: '@lobbies/updateBan', payload: { type: 'ban', player: SLOT_A } },
      ] as LobbyActions[]) {
        let state = lobbyReducer(undefined, initAction({ mapStatuses: BOTH_MISSING }))
        state = lobbyReducer(state, action)

        expect(state.mapStatuses).toEqual([{ userId: HOST_SLOT.userId, status: 'downloading' }])
      }
    })

    test('a bench member leaving drops their status, but being seated keeps it', () => {
      const lobby: Lobby = { ...LOBBY, bench: [BENCHED_USER] }
      const benchedMissing: LobbyMemberMapStatusJson[] = [
        { userId: BENCHED_USER.userId, status: 'downloading' },
      ]

      let seated = lobbyReducer(undefined, initAction({ mapStatuses: benchedMissing }, lobby))
      seated = lobbyReducer(seated, {
        type: '@lobbies/updateBenchRemove',
        payload: { type: 'benchRemove', userId: BENCHED_USER.userId },
      })
      expect(seated.mapStatuses).toEqual(benchedMissing)

      let left = lobbyReducer(undefined, initAction({ mapStatuses: benchedMissing }, lobby))
      left = lobbyReducer(left, {
        type: '@lobbies/updateBenchRemove',
        payload: { type: 'benchRemove', userId: BENCHED_USER.userId, reason: 'left' },
      })
      expect(left.mapStatuses).toEqual([])
    })

    test('a settings change clears every status only when it changes the map', () => {
      let state = lobbyReducer(undefined, initAction({ mapStatuses: BOTH_MISSING }))

      state = lobbyReducer(state, {
        type: '@lobbies/updateSettingsChange',
        payload: {
          type: 'settingsChange',
          changedSettings: ['useLegacyLimits'],
          lobby: { ...LOBBY, useLegacyLimits: true },
        },
      })
      expect(state.mapStatuses).toEqual(BOTH_MISSING)

      state = lobbyReducer(state, {
        type: '@lobbies/updateSettingsChange',
        payload: { type: 'settingsChange', changedSettings: ['map'], lobby: { ...LOBBY } },
      })
      expect(state.mapStatuses).toEqual([])
    })

    test('a map queue advance clears every status only when it lands on another map', () => {
      const fightingSpirit = { id: 'fighting-spirit' as SbMapId } as MapInfo
      const polypoid = { id: 'polypoid' as SbMapId } as MapInfo
      const lobby: Lobby = { ...LOBBY, map: fightingSpirit, mapQueue: [polypoid] }

      let state = lobbyReducer(undefined, initAction({ mapStatuses: BOTH_MISSING }, lobby))
      state = lobbyReducer(state, {
        type: '@lobbies/updateMapQueueAdvance',
        payload: {
          type: 'mapQueueAdvance',
          skippedMapIds: [polypoid.id],
          lobby: { ...lobby, mapQueue: [] },
        },
      })
      expect(state.mapStatuses).toEqual(BOTH_MISSING)

      state = lobbyReducer(state, {
        type: '@lobbies/updateMapQueueAdvance',
        payload: {
          type: 'mapQueueAdvance',
          skippedMapIds: [],
          lobby: { ...lobby, map: polypoid, mapQueue: [] },
        },
      })
      expect(state.mapStatuses).toEqual([])
    })

    test('leaving the lobby forgets every status', () => {
      let state = lobbyReducer(undefined, initAction({ mapStatuses: BOTH_MISSING }))

      state = lobbyReducer(state, { type: '@lobbies/updateLeaveSelf' })

      expect(state.mapStatuses).toEqual([])
    })
  })

  test('seriesGameUpdated settles the named game and leaves the rest of the series alone', () => {
    let state = lobbyReducer(
      undefined,
      initAction({
        series: [SERIES_GAME, { ...SERIES_GAME, gameId: 'game-1' }],
      }),
    )

    state = lobbyReducer(state, {
      type: '@lobbies/updateSeriesGameUpdated',
      payload: {
        type: 'seriesGameUpdated',
        gameId: 'game-1',
        result: { outcomes: [{ userId: HOST_SLOT.userId!, result: 'win' }], durationMs: 1000 },
      },
    })

    expect(state.series[0].result).toBeUndefined()
    expect(state.series[1].result).toEqual({
      outcomes: [{ userId: HOST_SLOT.userId!, result: 'win' }],
      durationMs: 1000,
    })
  })

  test('a seriesGameUpdated for a game we never saw is dropped', () => {
    let state = lobbyReducer(undefined, initAction({ series: [SERIES_GAME] }))

    expect(() => {
      state = lobbyReducer(state, {
        type: '@lobbies/updateSeriesGameUpdated',
        payload: {
          type: 'seriesGameUpdated',
          gameId: 'game-nobody-here-has-heard-of',
          result: { outcomes: [], durationMs: 1000 },
        },
      })
    }).not.toThrow()

    expect(state.series).toEqual([SERIES_GAME])
  })

  test('init seeds the shuffle count and tells the arrival about earlier shuffles', () => {
    const state = lobbyReducer(undefined, initAction({ shuffleCount: 3 }))

    expect(state.shuffleCount).toBe(3)
    expect(state.chat.at(-1)).toMatchObject({
      type: LobbyMessageType.LobbyPriorShuffles,
      shuffleCount: 3,
    })
  })

  test('init with no shuffles has a zero count and no prior shuffles message', () => {
    const state = lobbyReducer(undefined, initAction())

    expect(state.shuffleCount).toBe(0)
    expect(state.chat.some(m => m.type === LobbyMessageType.LobbyPriorShuffles)).toBe(false)
  })

  test('teamsShuffled sets the count and says who shuffled', () => {
    let state = lobbyReducer(undefined, initAction())

    state = lobbyReducer(state, {
      type: '@lobbies/updateTeamsShuffled',
      payload: { type: 'teamsShuffled', shuffleCount: 1 },
    })
    state = lobbyReducer(state, {
      type: '@lobbies/updateTeamsShuffled',
      payload: { type: 'teamsShuffled', shuffleCount: 2 },
    })

    expect(state.shuffleCount).toBe(2)
    expect(state.chat.at(-1)).toMatchObject({
      type: LobbyMessageType.LobbyTeamsShuffled,
      userId: HOST_SLOT.userId,
      shuffleCount: 2,
    })
  })

  test('teamsShuffled is ignored when not in a lobby', () => {
    const state = lobbyReducer(undefined, {
      type: '@lobbies/updateTeamsShuffled',
      payload: { type: 'teamsShuffled', shuffleCount: 1 },
    })

    expect(state.shuffleCount).toBe(0)
    expect(state.chat).toEqual([])
  })

  test('gameStarted resets the shuffle count', () => {
    let state = lobbyReducer(undefined, initAction({ shuffleCount: 2 }))

    state = lobbyReducer(state, {
      type: '@lobbies/updateGameStarted',
      payload: { runState: { gameId: 'game-1', inGameUsers: [], elapsedMs: 0 } },
    })

    expect(state.shuffleCount).toBe(0)
  })

  test('leaving the lobby forgets the shuffle count', () => {
    let state = lobbyReducer(undefined, initAction({ shuffleCount: 2 }))

    state = lobbyReducer(state, { type: '@lobbies/updateLeaveSelf' })

    expect(state.shuffleCount).toBe(0)
  })

  test('leaving the lobby forgets its ready marks and its games', () => {
    let state = readyBoth(lobbyReducer(undefined, initAction({ series: [SERIES_GAME] })))

    state = lobbyReducer(state, { type: '@lobbies/updateLeaveSelf' })

    expect(state.readyUserIds).toEqual([])
    expect(state.series).toEqual([])
  })

  describe('best-of series', () => {
    test('init seeds the series the lobby has played without announcing them', () => {
      const ended: LobbyBestOfJson = { ...BEST_OF, outcome: { kind: 'unfinished' } }
      const state = lobbyReducer(undefined, initAction({ bestOfs: [ended] }))

      expect(state.bestOfs).toEqual([ended])
      expect(
        state.chat.some(
          m =>
            m.type === LobbyMessageType.LobbyBestOfStarted ||
            m.type === LobbyMessageType.LobbyBestOfEnded,
        ),
      ).toBe(false)
    })

    test('a started series is added and announced with its id, title, length and sides', () => {
      let state = lobbyReducer(undefined, initAction())

      state = lobbyReducer(state, {
        type: '@lobbies/updateBestOfStarted',
        payload: { type: 'bestOfStarted', bestOf: { ...BEST_OF, title: 'Grand Final' } },
      })

      expect(state.bestOfs).toEqual([{ ...BEST_OF, title: 'Grand Final' }])
      expect(state.chat.at(-1)).toMatchObject({
        type: LobbyMessageType.LobbyBestOfStarted,
        bestOfId: BEST_OF.id,
        title: 'Grand Final',
        length: 3,
        sides: BEST_OF.sides,
      })
    })

    test('a series ended with nothing played and the series after it both stay listed', () => {
      const emptyEnded: LobbyBestOfJson = { ...BEST_OF, outcome: { kind: 'unfinished' } }
      const second: LobbyBestOfJson = { ...BEST_OF, id: '2' }
      const dispatch = (state: CurrentLobbyState, action: LobbyActions) =>
        lobbyReducer(state, action)

      let state = lobbyReducer(undefined, initAction())
      state = dispatch(state, {
        type: '@lobbies/updateBestOfStarted',
        payload: { type: 'bestOfStarted', bestOf: BEST_OF },
      })
      state = dispatch(state, {
        type: '@lobbies/updateBestOfEnded',
        payload: { type: 'bestOfEnded', bestOf: emptyEnded },
      })
      state = dispatch(state, {
        type: '@lobbies/updateBestOfStarted',
        payload: { type: 'bestOfStarted', bestOf: second },
      })
      state = dispatch(state, {
        type: '@lobbies/updateGameStarted',
        payload: { runState: { gameId: 'game-1', inGameUsers: [], elapsedMs: 0 } },
      })
      state = dispatch(state, {
        type: '@lobbies/updateRegroup',
        payload: { type: 'regroup', game: { ...SERIES_GAME, gameId: 'game-1' } },
      })
      const played: LobbyBestOfJson = {
        ...second,
        games: [{ gameId: 'game-1', players: PLAYERS, status: 'won', winner: 0 }],
      }
      state = dispatch(state, {
        type: '@lobbies/updateBestOfUpdated',
        payload: { type: 'bestOfUpdated', bestOf: played },
      })

      expect(state.bestOfs).toEqual([emptyEnded, played])
      expect(groupSessionGames(state.series, state.bestOfs).map(e => e.key)).toEqual([
        'best-of-1',
        'best-of-2',
      ])
    })

    test('an updated series replaces the one with its id and says nothing', () => {
      const earlier: LobbyBestOfJson = { ...BEST_OF, id: '0', outcome: { kind: 'unfinished' } }
      let state = lobbyReducer(undefined, initAction({ bestOfs: [earlier, BEST_OF] }))
      const chatLength = state.chat.length

      const updated: LobbyBestOfJson = {
        ...BEST_OF,
        games: [{ gameId: 'game-1', players: PLAYERS, status: 'pending' }],
      }
      state = lobbyReducer(state, {
        type: '@lobbies/updateBestOfUpdated',
        payload: { type: 'bestOfUpdated', bestOf: updated },
      })

      expect(state.bestOfs).toEqual([earlier, updated])
      expect(state.chat).toHaveLength(chatLength)
    })

    test('a series won by a side is replaced and announced with its final score', () => {
      let state = lobbyReducer(undefined, initAction({ bestOfs: [BEST_OF] }))

      const won: LobbyBestOfJson = {
        ...BEST_OF,
        games: [
          { gameId: 'game-1', players: PLAYERS, status: 'won', winner: 1 },
          { gameId: 'game-2', players: PLAYERS, status: 'noWinner' },
          { gameId: 'game-3', players: PLAYERS, status: 'won', winner: 0 },
          { gameId: 'game-4', players: PLAYERS, status: 'won', winner: 1 },
        ],
        outcome: { kind: 'won', winner: 1 },
      }
      state = lobbyReducer(state, {
        type: '@lobbies/updateBestOfEnded',
        payload: { type: 'bestOfEnded', bestOf: won },
      })

      expect(state.bestOfs).toEqual([won])
      expect(state.chat.at(-1)).toMatchObject({
        type: LobbyMessageType.LobbyBestOfEnded,
        bestOfId: BEST_OF.id,
        sides: BEST_OF.sides,
        score: [1, 2],
        outcome: { kind: 'won', winner: 1 },
      })
    })

    test('a series the host ended early is announced with the score it stopped at', () => {
      let state = lobbyReducer(undefined, initAction({ bestOfs: [BEST_OF] }))

      state = lobbyReducer(state, {
        type: '@lobbies/updateBestOfEnded',
        payload: {
          type: 'bestOfEnded',
          bestOf: {
            ...BEST_OF,
            games: [
              { gameId: 'game-1', players: PLAYERS, status: 'won', winner: 0 },
              { gameId: 'game-2', players: PLAYERS, status: 'notCounted' },
            ],
            outcome: { kind: 'unfinished' },
          },
        },
      })

      expect(state.chat.at(-1)).toMatchObject({
        type: LobbyMessageType.LobbyBestOfEnded,
        score: [1, 0],
        outcome: { kind: 'unfinished' },
      })
    })

    test('a play-all series is announced as one', () => {
      let state = lobbyReducer(undefined, initAction())

      state = lobbyReducer(state, {
        type: '@lobbies/updateBestOfStarted',
        payload: { type: 'bestOfStarted', bestOf: { ...BEST_OF, length: 4, playAll: true } },
      })

      expect(state.chat.at(-1)).toMatchObject({
        type: LobbyMessageType.LobbyBestOfStarted,
        length: 4,
        playAll: true,
      })
    })

    test('a series with no set length is announced without one', () => {
      let state = lobbyReducer(undefined, initAction())
      const { length: _, ...openEnded } = BEST_OF

      state = lobbyReducer(state, {
        type: '@lobbies/updateBestOfStarted',
        payload: { type: 'bestOfStarted', bestOf: openEnded },
      })

      expect(state.chat.at(-1)).toMatchObject({ type: LobbyMessageType.LobbyBestOfStarted })
      expect(state.chat.at(-1)).not.toHaveProperty('length')
    })

    test('an update to an earlier series replaces it and leaves the running one alone', () => {
      const earlier: LobbyBestOfJson = {
        ...BEST_OF,
        id: '0',
        games: [{ gameId: 'game-1', players: PLAYERS, status: 'pending' }],
        outcome: { kind: 'unfinished' },
      }
      let state = lobbyReducer(undefined, initAction({ bestOfs: [earlier, BEST_OF] }))

      const settled: LobbyBestOfJson = {
        ...earlier,
        games: [{ gameId: 'game-1', players: PLAYERS, status: 'notCounted' }],
      }
      state = lobbyReducer(state, {
        type: '@lobbies/updateBestOfUpdated',
        payload: { type: 'bestOfUpdated', bestOf: settled },
      })

      expect(state.bestOfs).toEqual([settled, BEST_OF])
    })

    test('a drawn series is announced with the score it ended level at', () => {
      let state = lobbyReducer(undefined, initAction({ bestOfs: [BEST_OF] }))

      state = lobbyReducer(state, {
        type: '@lobbies/updateBestOfEnded',
        payload: {
          type: 'bestOfEnded',
          bestOf: {
            ...BEST_OF,
            length: 2,
            games: [
              { gameId: 'game-1', players: PLAYERS, status: 'won', winner: 0 },
              { resultId: 'r1', status: 'won', winner: 1 },
            ],
            outcome: { kind: 'drawn' },
          },
        },
      })

      expect(state.chat.at(-1)).toMatchObject({
        type: LobbyMessageType.LobbyBestOfEnded,
        score: [1, 1],
        outcome: { kind: 'drawn' },
      })
    })

    test('a correction replaces the series and is announced with what it changed', () => {
      const earlier: LobbyBestOfJson = { ...BEST_OF, id: '0', outcome: { kind: 'unfinished' } }
      let state = lobbyReducer(undefined, initAction({ bestOfs: [earlier, BEST_OF] }))
      const chatLength = state.chat.length

      // Game 2 is numbered by the wins before it in the corrected series, the added one included.
      const corrected: LobbyBestOfJson = {
        ...BEST_OF,
        games: [
          { resultId: 'r1', status: 'won', winner: 1 },
          { gameId: 'game-1', players: PLAYERS, status: 'won', winner: 0, setByHost: true },
        ],
      }
      state = lobbyReducer(state, {
        type: '@lobbies/updateBestOfCorrected',
        payload: {
          type: 'bestOfCorrected',
          bestOf: corrected,
          correction: {
            kind: 'gameResult',
            gameId: 'game-1',
            result: { status: 'won', winner: 0 },
          },
          reopened: false,
        },
      })

      expect(state.bestOfs).toEqual([earlier, corrected])
      expect(state.chat).toHaveLength(chatLength + 1)
      expect(state.chat.at(-1)).toMatchObject({
        type: LobbyMessageType.LobbyBestOfCorrected,
        bestOfId: BEST_OF.id,
        sides: BEST_OF.sides,
        correction: { kind: 'gameResult', gameNumber: 2, result: { status: 'won', winner: 0 } },
      })
    })

    test('a correction of a game, a result or the format carries what the line needs', () => {
      let state = lobbyReducer(undefined, initAction({ bestOfs: [BEST_OF] }))

      for (const correction of [
        { kind: 'resultAdded', winner: 1 },
        { kind: 'resultRemoved', winner: 0 },
        { kind: 'format', length: 4, playAll: true },
        { kind: 'format', length: null, playAll: false },
      ] as const) {
        state = lobbyReducer(state, {
          type: '@lobbies/updateBestOfCorrected',
          payload: { type: 'bestOfCorrected', bestOf: BEST_OF, correction, reopened: false },
        })
        expect(state.chat.at(-1)).toMatchObject({
          type: LobbyMessageType.LobbyBestOfCorrected,
          correction,
        })
      }
    })

    test('a correction that reopens a decided series announces that after itself', () => {
      const won: LobbyBestOfJson = {
        ...BEST_OF,
        games: [
          { gameId: 'game-1', players: PLAYERS, status: 'won', winner: 0 },
          { gameId: 'game-2', players: PLAYERS, status: 'won', winner: 0 },
        ],
        outcome: { kind: 'won', winner: 0 },
      }
      let state = lobbyReducer(undefined, initAction({ bestOfs: [won] }))
      const chatLength = state.chat.length

      const reopened: LobbyBestOfJson = {
        ...BEST_OF,
        games: [
          { gameId: 'game-1', players: PLAYERS, status: 'won', winner: 0 },
          { gameId: 'game-2', players: PLAYERS, status: 'notCounted' },
        ],
      }
      state = lobbyReducer(state, {
        type: '@lobbies/updateBestOfCorrected',
        payload: {
          type: 'bestOfCorrected',
          bestOf: reopened,
          correction: { kind: 'gameResult', gameId: 'game-2', result: { status: 'notCounted' } },
          reopened: true,
        },
      })

      expect(state.bestOfs).toEqual([reopened])
      expect(state.chat.slice(chatLength)).toMatchObject([
        {
          type: LobbyMessageType.LobbyBestOfCorrected,
          correction: { kind: 'gameResult', gameNumber: 2, result: { status: 'notCounted' } },
        },
        { type: LobbyMessageType.LobbyBestOfReopened, bestOfId: BEST_OF.id, score: [1, 0] },
      ])
    })

    test('series events are ignored when not in a lobby', () => {
      const state = lobbyReducer(undefined, {
        type: '@lobbies/updateBestOfStarted',
        payload: { type: 'bestOfStarted', bestOf: BEST_OF },
      })

      expect(state.bestOfs).toEqual([])
      expect(state.chat).toEqual([])
    })

    test('leaving the lobby forgets its series', () => {
      let state = lobbyReducer(undefined, initAction({ bestOfs: [BEST_OF] }))

      state = lobbyReducer(state, { type: '@lobbies/updateLeaveSelf' })

      expect(state.bestOfs).toEqual([])
    })
  })

  test('a local message lands in the log without marking an activated lobby unread', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/activate' })

    state = lobbyReducer(state, appendLocalMessageAction('echo'))

    expect(state.chat[state.chat.length - 1]).toMatchObject({ id: 'echo' })
    expect(state.hasUnread).toBe(false)
  })

  test('a local message does not mark a deactivated lobby unread either', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/activate' })
    state = lobbyReducer(state, { type: '@lobbies/deactivate' })

    state = lobbyReducer(state, appendLocalMessageAction('echo'))

    expect(state.chat[state.chat.length - 1]).toMatchObject({ id: 'echo' })
    expect(state.hasUnread).toBe(false)
  })

  test('a local message arriving while out of a lobby has nowhere to go', () => {
    let state = lobbyReducer(undefined, initAction())
    state = lobbyReducer(state, { type: '@lobbies/updateLeaveSelf' })

    state = lobbyReducer(state, appendLocalMessageAction('echo'))

    expect(state.chat).toHaveLength(0)
  })

  test('a local message is subject to the chat cap like any other entry', () => {
    let state = lobbyReducer(undefined, initAction())
    // The init self-join message plus 199 chat messages fills the log to the 200-message cap
    for (let i = 1; i < 200; i++) {
      state = lobbyReducer(state, chatAction(`msg ${i}`))
    }
    expect(state.chat).toHaveLength(200)

    state = lobbyReducer(state, appendLocalMessageAction('echo'))

    expect(state.chat).toHaveLength(200)
    expect(state.chat[state.chat.length - 1]).toMatchObject({ id: 'echo' })
  })
})
