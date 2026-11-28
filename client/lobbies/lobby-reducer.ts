import { castDraft, Draft, Immutable } from 'immer'
import { nanoid } from 'nanoid'
import { GameType, isTeamType } from '../../common/games/game-type'
import { isUms, Lobby } from '../../common/lobbies'
import {
  getBestOfGameNumber,
  getBestOfScore,
  isBestOfAddedResult,
  LobbyBestOfJson,
} from '../../common/lobbies/lobby-best-of'
import {
  changesGameSettings,
  LobbyBestOfCorrection,
  LobbyLaunchJson,
  LobbyMemberMapStatusJson,
  LobbyRunStateJson,
  LobbySeriesGameJson,
} from '../../common/lobbies/lobby-network'
import { SbLobbyId } from '../../common/lobbies/sb-lobby-id'
import { Slot, SlotType } from '../../common/lobbies/slot'
import { SbUserId } from '../../common/users/sb-user-id'
import { ReduxAction } from '../action-types'
import { CommonMessageType, SbMessage } from '../messaging/message-records'
import { immerKeyedReducer } from '../reducers/keyed-reducer'
import { BestOfCorrectionRecord, JoinLobbyMessage, LobbyMessageType } from './lobby-message-records'

export interface LobbyLoadingState {
  isCountingDown: boolean
  countdownTimer: number
  isLoading: boolean
}

const EMPTY_LOADING_STATE: LobbyLoadingState = Object.freeze({
  isCountingDown: false,
  countdownTimer: -1,
  isLoading: false,
})

/**
 * The loading state of a lobby we arrive in partway through launching its game, which matches what
 * having followed the launch from its start would have left us with.
 */
function loadingStateFor(launch: LobbyLaunchJson | undefined): LobbyLoadingState {
  if (launch?.phase === 'countingDown') {
    return {
      isCountingDown: true,
      countdownTimer: countdownTicksLeft(launch.countdown.remainingMs),
      isLoading: false,
    }
  } else if (launch?.phase === 'loading') {
    return { ...EMPTY_LOADING_STATE, isLoading: true }
  }
  return EMPTY_LOADING_STATE
}

/**
 * The number a countdown shows with `remainingMs` of it left. The number drops as each second of
 * the countdown elapses, and it never drops below 1 before the countdown is over.
 */
export function countdownTicksLeft(remainingMs: number): number {
  return Math.max(Math.ceil(remainingMs / 1000), 1)
}

const EMPTY_SLOT: Slot = Object.freeze({
  type: SlotType.Open,
  race: 'r',
  id: '',
  joinedAt: 0,
  hasForcedRace: false,
  playerId: 0,
  typeId: 0,
})

const EMPTY_LOBBY: Lobby = Object.freeze({
  id: '' as SbLobbyId,
  name: '',
  map: undefined,
  mapQueue: [],
  gameType: GameType.Melee,
  gameSubType: 0,
  teams: [],
  bench: [],
  host: EMPTY_SLOT,
  useLegacyLimits: false,
  starcraftCompatibleReplays: true,
  lockedAlliances: false,
  visibility: 'listed',
  createdAt: 0,
})

/**
 * A lobby's running game and who's still in it (see `LobbyRunStateJson`), plus a client-only
 * timestamp captured when this client first observed the run state -- used to show a rough
 * elapsed-time readout without the server needing to report an exact start time.
 */
export interface LobbyRunState extends LobbyRunStateJson {
  startedAt: number
}

export interface CurrentLobbyState {
  // TODO(tec27): `info` holds the server's JSON-serialized lobby directly, so e.g. `map` is a
  // `MapInfoJson` rather than a full `MapInfo`. We should probably move the map data out of this
  // struct generally.
  info: Lobby
  /** The lobby's running game, while it's `inGame`; absent while it's gathering. */
  runState?: LobbyRunState
  loadingState: LobbyLoadingState
  /** The lobby's chat log. */
  chat: SbMessage[]
  /** The members who have marked themselves ready for the lobby's next game. */
  readyUserIds: SbUserId[]
  /**
   * How many times the lobby's teams have been shuffled since its last game started, or since it
   * was created if it hasn't played one.
   */
  shuffleCount: number
  /** The members who don't have the lobby's current map yet. Everyone else has it. */
  mapStatuses: LobbyMemberMapStatusJson[]
  /** The games the lobby has played so far, oldest first. */
  series: LobbySeriesGameJson[]
  /** The best-of series the lobby has played, oldest first. Only the last one can be running. */
  bestOfs: LobbyBestOfJson[]
  activated: boolean
  hasUnread: boolean
}

const DEFAULT_STATE: CurrentLobbyState = {
  info: EMPTY_LOBBY,
  runState: undefined,
  loadingState: EMPTY_LOADING_STATE,
  chat: [],
  readyUserIds: [],
  shuffleCount: 0,
  mapStatuses: [],
  series: [],
  bestOfs: [],
  activated: false,
  hasUnread: false,
}

/** Returns whether the client currently considers itself to be a member of a lobby. */
export function isInLobby(state: CurrentLobbyState): boolean {
  return !!(state.info && state.info.name)
}

type LobbyDraft = Draft<CurrentLobbyState>

const CHAT_MESSAGE_LIMIT = 200

/**
 * Appends message(s) to the lobby chat log, then drops the oldest entry if it grew past the cap.
 * At most one entry is trimmed per call, even when the call pushes more than one message, so a
 * multi-message push can leave the log slightly over the cap until the next push.
 *
 * Says nothing about unread state: only a message that is part of the lobby's own conversation
 * marks it unread, which `pushChat` is for.
 */
function appendChat(draft: LobbyDraft, ...messages: SbMessage[]): void {
  draft.chat.push(...castDraft(messages))
  if (draft.chat.length > CHAT_MESSAGE_LIMIT) {
    draft.chat.shift()
  }
}

/**
 * Appends message(s) that belong to the lobby's own conversation, which is everything the lobby and
 * its members say or do. Such a message arriving while the view isn't activated marks the log
 * unread.
 */
function pushChat(draft: LobbyDraft, ...messages: SbMessage[]): void {
  appendChat(draft, ...messages)
  draft.hasUnread ||= !draft.activated
}

/**
 * Drops everything that described the lobby we were in, for the handlers that mean we're out of it.
 */
function clearLobby(draft: LobbyDraft): void {
  draft.info = castDraft(EMPTY_LOBBY)
  draft.runState = undefined
  draft.loadingState = EMPTY_LOADING_STATE
  draft.readyUserIds = []
  draft.shuffleCount = 0
  draft.mapStatuses = []
  draft.series = []
  draft.bestOfs = []
}

/**
 * Drops every ready mark the lobby holds.
 *
 * The server clears them all at once in a few situations without an event of its own for it, so the
 * handlers for the events that describe those situations apply the same rule here. Being ready is
 * about a specific game under a specific set of settings, so anything that changes what the lobby is
 * about to play (or plays it) spends the marks it collected.
 */
function clearReady(draft: LobbyDraft): void {
  draft.readyUserIds = []
}

/**
 * Announces the members that a whole-lobby replacement put on the bench. The server sends only the
 * complete new lobby for those (with no accompanying benchAdd diffs), so a layout change that
 * displaces seated members onto the bench needs its own bench-join lines here or nobody in the lobby
 * sees that those members are now waiting.
 */
function pushNewBenchJoins(draft: LobbyDraft, previousBenchIds: ReadonlySet<SbUserId>): void {
  for (const benched of draft.info.bench) {
    if (!previousBenchIds.has(benched.userId)) {
      pushChat(draft, {
        id: nanoid(),
        type: LobbyMessageType.LobbyBenchJoin,
        time: Date.now(),
        userId: benched.userId,
      })
    }
  }
}

/** Drops one member's explicit ready mark. */
function forgetReady(draft: LobbyDraft, userId: SbUserId): void {
  draft.readyUserIds = draft.readyUserIds.filter(id => id !== userId)
}

/**
 * Drops what the lobby records about one member's copy of its map. The server forgets it without an
 * event of its own when the member leaves, so the handlers for the events describing a departure
 * apply the same rule here.
 */
function forgetMapStatus(draft: LobbyDraft, userId: SbUserId): void {
  draft.mapStatuses = draft.mapStatuses.filter(entry => entry.userId !== userId)
}

/**
 * Forgets everything the member's departure would have taken with it on the server, including
 * their place in the running game: the server stops counting someone who leaves the lobby as being
 * in its game, without a `memberGameEnded` of its own for it.
 */
function forgetMember(draft: LobbyDraft, userId: SbUserId): void {
  forgetReady(draft, userId)
  forgetMapStatus(draft, userId)
  if (draft.runState) {
    draft.runState.inGameUsers = draft.runState.inGameUsers.filter(id => id !== userId)
  }
}

/**
 * Applies the bookkeeping that runs after every handler below: once the lobby is gone, the view
 * state gets reset, with a non-empty chat log getting cleared on the way out counting as unread
 * (so leaving a lobby with unseen messages still queues up `hasUnread` for the next time one's
 * joined). The empty-chat case assigns nothing, leaving the state referentially unchanged for
 * actions that arrive while out of a lobby.
 */
function finalizeLobbyUpdate(draft: LobbyDraft): void {
  if (!draft.info.name) {
    draft.activated = false
    draft.hasUnread = draft.chat.length > 0
    if (draft.chat.length) {
      draft.chat = []
    }
  }
}

/**
 * Puts the latest version of a best-of series in place of the one with the same id, or at the end
 * of the list when this client never saw it start.
 */
function replaceBestOf(draft: LobbyDraft, bestOf: LobbyBestOfJson): void {
  const index = draft.bestOfs.findIndex(b => b.id === bestOf.id)
  if (index === -1) {
    draft.bestOfs.push(castDraft(bestOf))
  } else {
    draft.bestOfs[index] = castDraft(bestOf)
  }
}

/**
 * Words a correction of a best-of series for its chat line, given the series as the correction left
 * it. A game is named by its number in that series.
 */
function toCorrectionRecord(
  correction: LobbyBestOfCorrection,
  corrected: LobbyBestOfJson,
): BestOfCorrectionRecord {
  if (correction.kind !== 'gameResult') {
    return correction
  }
  const index = corrected.games.findIndex(
    game => !isBestOfAddedResult(game) && game.gameId === correction.gameId,
  )
  return {
    kind: 'gameResult',
    gameNumber: getBestOfGameNumber(corrected, index === -1 ? corrected.games.length : index),
    result: correction.result,
  }
}

/**
 * Keys are constrained to real action types (and the handler map below is declared with
 * `satisfies`, so excess-property checking applies): a typo'd key fails to compile instead of
 * producing a handler that silently never fires.
 */
type LobbyHandlerMap = {
  [A in ReduxAction['type']]?: (
    draft: LobbyDraft,
    action: Extract<ReduxAction, { type: A }>,
    originalState: Immutable<CurrentLobbyState>,
  ) => void
}

type AnyLobbyHandler = (draft: LobbyDraft, action: any, originalState: any) => void

/**
 * Returns whether the lobby currently has a slot at the given position, which is the precondition
 * every handler that updates a slot by index shares.
 *
 * It fails either because we aren't in a lobby at all (e.g. the event trailed our own removal in a
 * diff, leaving the empty lobby with no teams behind), or because the position doesn't match the
 * layout we hold (e.g. the event raced a settings change that rebuilt it). Such an event describes
 * a lobby we aren't looking at, so it is dropped rather than applied to whatever happens to be at
 * that index.
 */
function hasSlotAt(draft: LobbyDraft, teamIndex: number, slotIndex: number): boolean {
  return !!draft.info.teams[teamIndex]?.slots[slotIndex]
}

/**
 * Wraps every handler in `handlers` so that `finalizeLobbyUpdate` runs after each one
 * automatically, instead of relying on every handler remembering to call it itself. Making the
 * bookkeeping structural this way means a future handler can't forget it -- forgetting it would
 * silently break the leave-clears-chat behavior.
 */
function withLobbyBookkeeping<T extends LobbyHandlerMap>(handlers: T): T {
  const wrapped: Record<string, AnyLobbyHandler> = {}
  for (const key of Object.keys(handlers)) {
    const handler = (handlers as Record<string, AnyLobbyHandler>)[key]
    wrapped[key] = (draft, action, originalState) => {
      handler(draft, action, originalState)
      finalizeLobbyUpdate(draft)
    }
  }
  return wrapped as T
}

const lobbyHandlers = {
  '@lobbies/init'(draft, action) {
    draft.info = castDraft(action.payload.lobby)
    // Present when joining a lobby that's already `inGame` (e.g. taking a bench seat mid-game).
    draft.runState = action.payload.runState
      ? {
          ...action.payload.runState,
          startedAt: performance.now() - action.payload.runState.elapsedMs,
        }
      : undefined
    draft.loadingState = loadingStateFor(action.payload.launch)
    draft.readyUserIds = action.payload.readyUsers.slice()
    draft.shuffleCount = action.payload.shuffleCount
    draft.mapStatuses = action.payload.mapStatuses.slice()
    draft.series = castDraft(action.payload.series.slice())
    draft.bestOfs = castDraft(action.payload.bestOfs.slice())
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.SelfJoinLobby,
      time: Date.now(),
      lobby: draft.info.name,
      hostId: draft.info.host.userId!,
    })
    if (draft.shuffleCount > 0) {
      pushChat(draft, {
        id: nanoid(),
        type: LobbyMessageType.LobbyPriorShuffles,
        time: Date.now(),
        shuffleCount: draft.shuffleCount,
      })
    }
  },

  '@lobbies/updateTeamsShuffled'(draft, action) {
    if (!draft.info.name) {
      // Not in a lobby (e.g. this event trailed our own removal in a diff) - nothing to update
      return
    }

    draft.shuffleCount = action.payload.shuffleCount
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyTeamsShuffled,
      time: Date.now(),
      userId: draft.info.host.userId!,
      shuffleCount: action.payload.shuffleCount,
    })
  },

  '@lobbies/updateBestOfStarted'(draft, action) {
    if (!draft.info.name) {
      return
    }

    const { bestOf } = action.payload
    replaceBestOf(draft, bestOf)
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyBestOfStarted,
      time: Date.now(),
      bestOfId: bestOf.id,
      ...(bestOf.title !== undefined ? { title: bestOf.title } : {}),
      ...(bestOf.length !== undefined ? { length: bestOf.length } : {}),
      ...(bestOf.playAll ? { playAll: true } : {}),
      sides: bestOf.sides,
    })
  },

  // Usually about the running series, but it can be about any of them: a series whose game was
  // still waiting for its result when the next one started is updated once that game stops counting.
  '@lobbies/updateBestOfUpdated'(draft, action) {
    if (!draft.info.name) {
      return
    }

    replaceBestOf(draft, action.payload.bestOf)
  },

  '@lobbies/updateBestOfCorrected'(draft, action) {
    if (!draft.info.name) {
      return
    }

    const { bestOf, correction, reopened } = action.payload
    replaceBestOf(draft, bestOf)
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyBestOfCorrected,
      time: Date.now(),
      bestOfId: bestOf.id,
      sides: bestOf.sides,
      correction: toCorrectionRecord(correction, bestOf),
    })
    if (reopened) {
      pushChat(draft, {
        id: nanoid(),
        type: LobbyMessageType.LobbyBestOfReopened,
        time: Date.now(),
        bestOfId: bestOf.id,
        score: getBestOfScore(bestOf),
      })
    }
  },

  '@lobbies/updateBestOfEnded'(draft, action) {
    const { bestOf } = action.payload
    if (!draft.info.name || !bestOf.outcome) {
      return
    }

    replaceBestOf(draft, bestOf)
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyBestOfEnded,
      time: Date.now(),
      bestOfId: bestOf.id,
      sides: bestOf.sides,
      score: getBestOfScore(bestOf),
      outcome: bestOf.outcome,
    })
  },

  '@lobbies/updateSlotCreate'(draft, action) {
    const { teamIndex, slotIndex, slot } = action.payload
    if (!hasSlotAt(draft, teamIndex, slotIndex)) {
      return
    }

    draft.info.teams[teamIndex].slots[slotIndex] = slot

    if (slot.type === SlotType.Human || slot.type === SlotType.Observer) {
      const team = draft.info.teams[teamIndex]
      let arrivalSeat: JoinLobbyMessage['arrivalSeat']
      if (team.isObserver) {
        arrivalSeat = { kind: 'observer' }
      } else if (isTeamType(draft.info.gameType) || isUms(draft.info.gameType)) {
        arrivalSeat = { kind: 'team', teamId: team.teamId, name: team.name }
      }
      pushChat(draft, {
        id: nanoid(),
        type: LobbyMessageType.JoinLobby,
        time: Date.now(),
        userId: slot.userId!,
        arrivalSeat,
      })
    }
  },

  '@lobbies/updateRaceChange'(draft, action) {
    const { teamIndex, slotIndex, newRace } = action.payload
    if (!hasSlotAt(draft, teamIndex, slotIndex)) {
      return
    }

    draft.info.teams[teamIndex].slots[slotIndex].race = newRace
  },

  '@lobbies/updateSlotChange'(draft, action) {
    const { teamIndex, slotIndex, player } = action.payload
    if (!hasSlotAt(draft, teamIndex, slotIndex)) {
      return
    }

    draft.info.teams[teamIndex].slots[slotIndex] = player
  },

  '@lobbies/updateSettingsChange'(draft, action) {
    if (!draft.info.name) {
      // Not in a lobby (e.g. this event trailed our own removal in a diff) - nothing to update
      return
    }

    const previousBenchIds = new Set(draft.info.bench.map(benched => benched.userId))

    draft.info = castDraft(action.payload.lobby)
    // A rename, visibility change, or new map queue leaves the game the lobby is about to play
    // exactly as it was, so those are the changes people don't have to answer for again.
    if (changesGameSettings(action.payload.changedSettings)) {
      clearReady(draft)
    }
    // Every recorded map status was about the old map; the server drops them all the same way.
    if (action.payload.changedSettings.includes('map')) {
      draft.mapStatuses = []
    }
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbySettingsChange,
      time: Date.now(),
      changedSettings: action.payload.changedSettings,
      changedBy: draft.info.host.userId!,
      warpFieldOn: action.payload.changedSettings.includes('starcraftCompatibleReplays')
        ? !action.payload.lobby.starcraftCompatibleReplays
        : undefined,
    })
    pushNewBenchJoins(draft, previousBenchIds)
  },

  '@lobbies/updateMapQueueAdvance'(draft, action) {
    if (!draft.info.name) {
      return
    }

    const previousBenchIds = new Set(draft.info.bench.map(benched => benched.userId))
    // Skipped maps are always the ones at the front of the queue, but they're matched up by id
    // rather than by position so a queue this client has a stale copy of can't misname them.
    const previousQueue = new Map(draft.info.mapQueue.map(map => [map.id, map.name]))
    const advanced = draft.info.mapQueue.length > action.payload.skippedMapIds.length
    // Every recorded map status was about the old map; the server drops them all the same way.
    if (draft.info.map?.id !== action.payload.lobby.map?.id) {
      draft.mapStatuses = []
    }

    draft.info = castDraft(action.payload.lobby)
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyMapQueueAdvance,
      time: Date.now(),
      mapName: advanced ? draft.info.map?.name : undefined,
      skippedMapNames: action.payload.skippedMapIds.flatMap(id => previousQueue.get(id) ?? []),
    })
    pushNewBenchJoins(draft, previousBenchIds)
  },

  '@lobbies/updateBenchAdd'(draft, action) {
    if (!draft.info.name) {
      // Not in a lobby (e.g. this event trailed our own removal in a diff) - nothing to update
      return
    }

    draft.info.bench.push(action.payload.user)
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyBenchJoin,
      time: Date.now(),
      userId: action.payload.user.userId,
    })
  },

  '@lobbies/updateBenchRemove'(draft, action) {
    if (!draft.info.name) {
      // Not in a lobby (e.g. this event trailed our own removal in a diff) - nothing to update
      return
    }

    const { userId, reason } = action.payload
    draft.info.bench = draft.info.bench.filter(benched => benched.userId !== userId)
    if (reason) {
      forgetMember(draft, userId)
    }

    // A reason means they're out of the lobby, which nothing else reports for a bench member. An
    // absent one means they were seated, which the accompanying slot events already describe.
    if (reason === 'left') {
      pushChat(draft, { id: nanoid(), type: LobbyMessageType.LeaveLobby, time: Date.now(), userId })
    } else if (reason === 'kicked') {
      pushChat(draft, {
        id: nanoid(),
        type: LobbyMessageType.KickLobbyPlayer,
        time: Date.now(),
        userId,
      })
    } else if (reason === 'banned') {
      pushChat(draft, {
        id: nanoid(),
        type: LobbyMessageType.BanLobbyPlayer,
        time: Date.now(),
        userId,
      })
    }
  },

  '@lobbies/updateLeaveSelf'(draft) {
    clearLobby(draft)
  },

  '@lobbies/updateKickSelf'(draft) {
    clearLobby(draft)
  },

  '@lobbies/updateBanSelf'(draft) {
    clearLobby(draft)
  },

  '@lobbies/updateHostChange'(draft, action) {
    if (!draft.info.name) {
      // Not in a lobby (e.g. this event trailed our own removal in a diff) - nothing to update
      return
    }

    if (draft.info.host.userId !== action.payload.userId) {
      forgetReady(draft, draft.info.host.userId!)
    }
    draft.info.host = action.payload
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyHostChange,
      time: Date.now(),
      userId: draft.info.host.userId!,
    })
  },

  '@lobbies/updateGameStarted'(draft, action) {
    if (!draft.info.name) {
      // Not in a lobby (e.g. this event trailed our own removal in a diff) - nothing to update
      return
    }

    // Unlike the other lifecycle transitions above, the lobby survives its own game: its info is
    // left as-is, and `runState` tracks the game until it regroups.
    draft.runState = {
      ...action.payload.runState,
      // Anchored against the carried elapsed time, so someone arriving mid-game reads it right.
      startedAt: performance.now() - action.payload.runState.elapsedMs,
    }
    draft.loadingState = EMPTY_LOADING_STATE
    // The game the members were ready for is the one that just launched, so their marks are spent.
    clearReady(draft)
    // The shuffles so far led to the teams of the game that just launched.
    draft.shuffleCount = 0
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyGameStarted,
      time: Date.now(),
    })
  },

  '@lobbies/updateMemberGameEnded'(draft, action) {
    if (!draft.info.name || !draft.runState) {
      return
    }

    draft.runState.inGameUsers = draft.runState.inGameUsers.filter(
      id => id !== action.payload.userId,
    )
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyMemberGameEnded,
      time: Date.now(),
      userId: action.payload.userId,
    })
  },

  '@lobbies/updateRegroup'(draft, action) {
    if (!draft.info.name) {
      return
    }

    draft.runState = undefined
    draft.series.push(castDraft(action.payload.game))
    // A lobby coming out of a game gathers for the next one with nobody ready yet.
    clearReady(draft)
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyRegroup,
      time: Date.now(),
      gameId: action.payload.game.gameId,
    })
  },

  '@lobbies/updateSeriesGameUpdated'(draft, action) {
    const game = draft.series.find(g => g.gameId === action.payload.gameId)
    if (!game) {
      // Results settle well after a game ends, so one can arrive for a game this client never saw
      // (it played out before we joined, or our series was reset by leaving).
      return
    }

    game.result = action.payload.result
  },

  '@lobbies/updateReadyChange'(draft, action) {
    if (!draft.info.name) {
      return
    }

    const { userId, isReady } = action.payload
    if (isReady) {
      if (!draft.readyUserIds.includes(userId)) {
        draft.readyUserIds.push(userId)
      }
    } else {
      draft.readyUserIds = draft.readyUserIds.filter(id => id !== userId)
    }
  },

  '@lobbies/updateMapStatusChange'(draft, action) {
    if (!draft.info.name) {
      return
    }

    const { userId, status } = action.payload
    const withoutUser = draft.mapStatuses.filter(entry => entry.userId !== userId)
    draft.mapStatuses = status === 'ready' ? withoutUser : [...withoutUser, { userId, status }]
  },

  '@network/connect'(draft) {
    clearLobby(draft)
  },

  '@lobbies/updateChatMessage'(draft, action) {
    if (!draft.info.name) {
      return
    }

    const { message } = action.payload
    pushChat(draft, {
      id: nanoid(),
      type: CommonMessageType.TextMessage,
      time: message.time,
      from: message.from,
      text: message.text,
      ...(message.emote ? { emote: true } : {}),
      ...(message.outcome ? { outcome: message.outcome } : {}),
    })
  },

  '@lobbies/updateLeave'(draft, action) {
    if (!draft.info.name) {
      return
    }

    forgetMember(draft, action.payload.player.userId!)
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LeaveLobby,
      time: Date.now(),
      userId: action.payload.player.userId!,
    })
  },

  '@lobbies/updateKick'(draft, action) {
    if (!draft.info.name) {
      return
    }

    forgetMember(draft, action.payload.player.userId!)
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.KickLobbyPlayer,
      time: Date.now(),
      userId: action.payload.player.userId!,
    })
  },

  '@lobbies/updateBan'(draft, action) {
    if (!draft.info.name) {
      return
    }

    forgetMember(draft, action.payload.player.userId!)
    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.BanLobbyPlayer,
      time: Date.now(),
      userId: action.payload.player.userId!,
    })
  },

  '@lobbies/updateCountdownStart'(draft, action) {
    draft.loadingState.isCountingDown = true
    draft.loadingState.countdownTimer = countdownTicksLeft(action.payload.remainingMs)

    if (!draft.info.name) {
      return
    }

    pushChat(
      draft,
      { id: nanoid(), type: LobbyMessageType.LobbyCountdownStarted, time: Date.now() },
      {
        id: nanoid(),
        type: LobbyMessageType.LobbyCountdownTick,
        time: Date.now(),
        timeLeft: draft.loadingState.countdownTimer,
      },
    )
  },

  '@lobbies/updateCountdownTick'(draft, action) {
    draft.loadingState.countdownTimer = action.payload

    if (!draft.info.name) {
      return
    }

    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyCountdownTick,
      time: Date.now(),
      timeLeft: draft.loadingState.countdownTimer,
    })
  },

  '@lobbies/updateCountdownCanceled'(draft) {
    draft.loadingState.isCountingDown = false
    draft.loadingState.countdownTimer = -1

    if (!draft.info.name) {
      return
    }

    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyCountdownCanceled,
      time: Date.now(),
    })
  },

  '@lobbies/updateLoadingStart'(draft) {
    draft.loadingState.isLoading = true
    draft.loadingState.isCountingDown = false
  },

  '@lobbies/updateLoadingCanceled'(draft, action) {
    draft.loadingState.isLoading = false
    draft.loadingState.isCountingDown = false
    draft.loadingState.countdownTimer = -1

    if (!draft.info.name) {
      return
    }

    pushChat(draft, {
      id: nanoid(),
      type: LobbyMessageType.LobbyLoadingCanceled,
      time: Date.now(),
      usersAtFault: action.payload.usersAtFault,
      reason: action.payload.reason,
    })
  },

  // A message this client puts in the lobby log itself: the answer to a command run there, or a
  // whisper echoed into it. Neither is the lobby talking, so neither marks the log unread.
  '@messaging/appendLocalMessage'(draft, action) {
    const { target, message } = action.payload
    if (target.surface !== 'lobby' || !draft.info.name) {
      return
    }

    appendChat(draft, message)
  },

  '@lobbies/activate'(draft) {
    if (draft.info.name) {
      draft.hasUnread = false
      draft.activated = true
    }
  },

  '@lobbies/deactivate'(draft) {
    if (draft.info.name) {
      draft.activated = false
    }
  },
} satisfies LobbyHandlerMap

export default immerKeyedReducer(DEFAULT_STATE, withLobbyBookkeeping(lobbyHandlers))
