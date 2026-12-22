import { ReadonlyDeep } from 'type-fest'
import { GameConfigPlayer } from '../../common/games/configuration'
import { GameType, isTeamType } from '../../common/games/game-type'
import { ReplayChat, ReplayChatMessage, ReplayChatPlayer } from '../../common/replays'
import { SbUserId } from '../../common/users/sb-user-id'

/**
 * How far apart (in frames) the same sender's identical message can be recorded in two different
 * replays and still be treated as one message. Each client records a message when it arrives
 * there, so a recipient's copy trails the sender's by the delivery time.
 */
const SAME_MESSAGE_FRAME_WINDOW = 72

/**
 * Who a chat message was sent to, inferred from which players' replays recorded it, since a replay
 * holds only the chat its own player saw (see {@link inferChatScope}). `direct` is a message
 * addressed to specific players, and `unknown` is one the replays can't tell the recipients of. A
 * message to a sender's only teammate can't be told apart from team chat, and counts as `team`.
 */
export type ChatScope = 'all' | 'team' | 'direct' | 'unknown'

export interface ChatTranscriptMessageLine {
  kind: 'chat'
  frame: number
  senderSlot: number
  text: string
  scope: ChatScope
  /**
   * The slots of the players a `direct` message is known to have reached. Always empty for the
   * other scopes.
   */
  recipientSlots: number[]
}

export interface ChatTranscriptLeaveLine {
  kind: 'leave'
  frame: number
  slotId: number
  dropped: boolean
}

export type ChatTranscriptLine = ChatTranscriptMessageLine | ChatTranscriptLeaveLine

export interface ChatTranscript {
  /** The game's players and observers, keyed by the slot their messages and leaves name. */
  players: Map<number, ReplayChatPlayer>
  /** The chat messages and leaves, in frame order. */
  lines: ChatTranscriptLine[]
}

/** A replay uploaded for a game that a chat transcript can be read from. */
export interface ChatTranscriptReplay {
  /** The replay file's id. */
  id: string
  /** The player whose upload this is. */
  uploadedByUserId: SbUserId
  /** Signed URL for downloading the replay. */
  url: string
  /** Hex-encoded SHA-256 of the replay file, used to verify the local cache. */
  hash: string
  /** The replay's length in frames, if known. */
  frames: number | null
}

/** A transcript together with which of the replays chosen for it could be read. */
export interface LoadedChatTranscript {
  transcript: ChatTranscript
  /** The replays the transcript was built from. */
  readReplays: ReadonlyArray<ReadonlyDeep<ChatTranscriptReplay>>
  /**
   * The replays that couldn't be downloaded or parsed. Messages only they recorded are missing, and
   * the {@link ChatScope}s of the rest were inferred without them.
   */
  unreadableReplays: ReadonlyArray<ReadonlyDeep<ChatTranscriptReplay>>
}

/** A chat message sent during a game's race draft, which only reached the sender's own team. */
export interface ChatTranscriptDraftMessage {
  userId: SbUserId
  /** When the message was sent, in milliseconds since the epoch. */
  sentAt: number
  text: string
}

/** One replay's chat and leaves, tagged with the player who recorded it. */
export interface ChatTranscriptSource {
  userId: SbUserId
  chat: ReadonlyDeep<ReplayChat>
}

/**
 * Groups a game's human players into the sides a chat transcript tells team chat apart by: the
 * configured teams for a team game type, and otherwise every player on their own.
 */
export function getChatSides(
  config: ReadonlyDeep<{
    gameType: GameType
    teams: Array<Array<Pick<GameConfigPlayer, 'id' | 'isComputer'>>>
  }>,
): SbUserId[][] {
  const teams = config.teams.map(team => team.filter(p => !p.isComputer).map(p => p.id))
  const sides = isTeamType(config.gameType) ? teams : teams.flat().map(id => [id])
  return sides.filter(side => side.length > 0)
}

/**
 * Picks the replays to read a game's chat from: every one uploaded by a player on one of the sides,
 * since a message sent to a single player is only in the sender's and that player's replays.
 * Replays uploaded by anyone not on a side (e.g. observers) are left out.
 */
export function selectChatTranscriptReplays<R extends ReadonlyDeep<{ uploadedByUserId: SbUserId }>>(
  sides: ReadonlyArray<ReadonlyArray<SbUserId>>,
  replays: ReadonlyArray<R>,
): R[] {
  return sides.flatMap(side =>
    side.flatMap(userId => replays.filter(r => r.uploadedByUserId === userId)),
  )
}

interface MergedMessage {
  senderSlot: number
  text: string
  /** The frame the message is shown at, preferring the sender's own copy. */
  frame: number
  /** The frame of the first copy recorded, which later copies are matched against. */
  matchFrame: number
  seenBy: Set<SbUserId>
}

/**
 * Infers a message's {@link ChatScope} from the players other than its sender: `seenBy` are those
 * whose replays have it, and `missedBy` those whose replays were recording but lack it.
 *
 * A player missing a message doesn't on its own mean it wasn't addressed to them: a player whose
 * connection has dropped misses what is sent in the meantime. So a message that reached several
 * players only counts as `direct` if another side missed it entirely.
 */
function inferChatScope({
  seenBy,
  missedBy,
  senderSide,
  sideByUserId,
  missingFromSender,
}: {
  seenBy: ReadonlyArray<SbUserId>
  missedBy: ReadonlyArray<SbUserId>
  senderSide: number | undefined
  sideByUserId: ReadonlyMap<SbUserId, number>
  /** Whether the sender's own replay was recording but doesn't have the message. */
  missingFromSender: boolean
}): ChatScope {
  const seenBySides = new Set(seenBy.map(userId => sideByUserId.get(userId)))
  const missedBySides = new Set(missedBy.map(userId => sideByUserId.get(userId)))
  const reachedOtherSide = Array.from(seenBySides).some(side => side !== senderSide)
  // A replay can hold a second copy of a message that was only sent once. The sender's replay
  // doesn't have it, and it says nothing about who the message was for.
  const direct = missingFromSender ? 'unknown' : 'direct'

  if (seenBy.length === 0 && missedBySides.has(senderSide)) {
    return 'unknown'
  }
  if (
    seenBy.length === 1 &&
    (reachedOtherSide ? missedBy.length > 0 : missedBySides.has(senderSide))
  ) {
    return direct
  }
  if (reachedOtherSide) {
    const missedByWholeSide = Array.from(missedBySides).some(
      side => side !== senderSide && !seenBySides.has(side),
    )
    return missedByWholeSide ? direct : 'all'
  }
  return Array.from(missedBySides).some(side => side !== senderSide) ? 'team' : 'unknown'
}

/**
 * Merges the chat and leaves from each player's replay into one transcript, collapsing the copies
 * of a message or leave that several replays recorded and inferring each message's
 * {@link ChatScope} from which players recorded it.
 */
export function buildChatTranscript(
  sources: ReadonlyArray<ChatTranscriptSource>,
  sides: ReadonlyArray<ReadonlyArray<SbUserId>>,
): ChatTranscript {
  // A replay records the colors its recording player was shown, which a team-color preset (e.g.
  // self/allies/enemies) can replace with a palette that repeats colors. The game's real colors
  // never repeat, so colors are taken from the first replay whose players' colors are distinct.
  const colorSource =
    sources.find(({ chat }) => {
      const colors = chat.players.filter(p => !p.isObserver).map(p => p.color)
      return new Set(colors).size === colors.length
    }) ?? sources.at(0)
  const players = new Map<number, ReplayChatPlayer>()
  for (const { chat } of sources) {
    for (const player of chat.players) {
      if (!players.has(player.slotId)) {
        const color = colorSource?.chat.players.find(p => p.slotId === player.slotId)?.color
        players.set(player.slotId, { ...player, color })
      }
    }
  }

  const sideByUserId = new Map<SbUserId, number>()
  sides.forEach((side, i) => side.forEach(userId => sideByUserId.set(userId, i)))
  const slotByUserId = new Map<SbUserId, number>()
  for (const { slotId, userId } of players.values()) {
    if (userId !== undefined) {
      slotByUserId.set(userId, slotId)
    }
  }

  // Copies of one message are only ever matched among messages with the same sender and text.
  // Within such a group every replay records the copies in the same order, so matching walks the
  // already-merged messages and a replay's copies together, in frame order.
  const merged = new Map<string, MergedMessage[]>()
  for (const { userId, chat } of sources) {
    const incomingByKey = new Map<string, Array<ReadonlyDeep<ReplayChatMessage>>>()
    for (const message of chat.messages) {
      const key = `${message.senderSlot}:${message.text}`
      const group = incomingByKey.get(key)
      if (group) {
        group.push(message)
      } else {
        incomingByKey.set(key, [message])
      }
    }

    for (const [key, incoming] of incomingByKey) {
      const existing = merged.get(key) ?? []
      const result: MergedMessage[] = []
      let i = 0
      let j = 0
      while (i < existing.length || j < incoming.length) {
        const current = existing.at(i)
        const message = incoming.at(j)
        if (
          current &&
          message &&
          Math.abs(current.matchFrame - message.frame) <= SAME_MESSAGE_FRAME_WINDOW
        ) {
          current.seenBy.add(userId)
          if (userId === players.get(message.senderSlot)?.userId) {
            current.frame = message.frame
          }
          result.push(current)
          i++
          j++
        } else if (message && (!current || message.frame < current.matchFrame)) {
          result.push({
            senderSlot: message.senderSlot,
            text: message.text,
            frame: message.frame,
            matchFrame: message.frame,
            seenBy: new Set([userId]),
          })
          j++
        } else {
          result.push(current!)
          i++
        }
      }
      merged.set(key, result)
    }
  }

  const messageLines = Array.from(merged.values(), group =>
    group.map<ChatTranscriptLine>(message => {
      const senderId = players.get(message.senderSlot)?.userId
      const seenBy = Array.from(message.seenBy).filter(userId => userId !== senderId)
      const missedBy = sources
        .filter(
          s =>
            !message.seenBy.has(s.userId) &&
            s.chat.frames >= message.frame + SAME_MESSAGE_FRAME_WINDOW,
        )
        .map(s => s.userId)
      const scope = inferChatScope({
        seenBy,
        missedBy: missedBy.filter(userId => userId !== senderId),
        senderSide: senderId !== undefined ? sideByUserId.get(senderId) : undefined,
        sideByUserId,
        missingFromSender: missedBy.some(userId => userId === senderId),
      })
      return {
        kind: 'chat',
        frame: message.frame,
        senderSlot: message.senderSlot,
        text: message.text,
        scope,
        recipientSlots:
          scope === 'direct'
            ? seenBy
                .map(userId => slotByUserId.get(userId))
                .filter(slot => slot !== undefined)
                .sort((a, b) => a - b)
            : [],
      }
    }),
  ).flat()

  // Leaves are game commands, so every replay that recorded one has it at the same frame, and a
  // player can only leave once: the first copy of each player's leave is the only one needed.
  const leaves = new Map<number, ChatTranscriptLeaveLine>()
  for (const { chat } of sources) {
    for (const { frame, slotId, dropped } of chat.leaves) {
      if (!leaves.has(slotId)) {
        leaves.set(slotId, { kind: 'leave', frame, slotId, dropped })
      }
    }
  }

  // The sort is stable, so a leave on the same frame as a message stays after it.
  const lines = [...messageLines, ...leaves.values()].sort((a, b) => a.frame - b.frame)
  return { players, lines }
}

/**
 * Returns the index in a transcript's frame-ordered `lines` that a marker for `frame` goes before:
 * after every line at or before that frame, so `lines.length` if none is later.
 */
export function getFrameMarkerIndex(
  lines: ReadonlyArray<Pick<ChatTranscriptLine, 'frame'>>,
  frame: number,
): number {
  const index = lines.findIndex(line => line.frame > frame)
  return index === -1 ? lines.length : index
}
