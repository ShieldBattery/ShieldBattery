import { describe, expect, test } from 'vitest'
import { GameType } from '../../common/games/game-type'
import { RaceChar } from '../../common/races'
import { ReplayChat, ReplayChatMessage, ReplayChatPlayer, ReplayLeave } from '../../common/replays'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import {
  buildChatTranscript,
  ChatScope,
  ChatTranscriptLine,
  getChatSides,
  getFrameMarkerIndex,
  selectChatTranscriptReplays,
} from './chat-transcript'

const A1 = makeSbUserId(1)
const A2 = makeSbUserId(2)
const B1 = makeSbUserId(3)
const B2 = makeSbUserId(4)

function configPlayer(id: SbUserId, isComputer = false) {
  return { id, race: 'p' as RaceChar, isComputer }
}

describe('client/games/chat-transcript/getChatSides', () => {
  test('uses the configured teams for team game types', () => {
    expect(
      getChatSides({
        gameType: GameType.TopVsBottom,
        teams: [
          [configPlayer(A1), configPlayer(A2)],
          [configPlayer(B1), configPlayer(B2)],
        ],
      }),
    ).toEqual([
      [A1, A2],
      [B1, B2],
    ])
  })

  test('puts every player on their own side for non-team game types', () => {
    expect(
      getChatSides({
        gameType: GameType.Melee,
        teams: [[configPlayer(A1), configPlayer(B1), configPlayer(makeSbUserId(0), true)]],
      }),
    ).toEqual([[A1], [B1]])
    expect(
      getChatSides({
        gameType: GameType.OneVsOne,
        teams: [[configPlayer(A1)], [configPlayer(B1)]],
      }),
    ).toEqual([[A1], [B1]])
  })
})

describe('client/games/chat-transcript/getFrameMarkerIndex', () => {
  const frames = [100, 200, 200, 300].map(frame => ({ frame }))

  test('puts a frame before every line first', () => {
    expect(getFrameMarkerIndex(frames, 50)).toBe(0)
  })

  test('puts a frame between lines before the first later line', () => {
    expect(getFrameMarkerIndex(frames, 150)).toBe(1)
  })

  test("puts a frame equal to lines' frames after all of those lines", () => {
    expect(getFrameMarkerIndex(frames, 100)).toBe(1)
    expect(getFrameMarkerIndex(frames, 200)).toBe(3)
  })

  test('puts a frame after every line last', () => {
    expect(getFrameMarkerIndex(frames, 300)).toBe(4)
    expect(getFrameMarkerIndex(frames, 1000)).toBe(4)
  })

  test('puts any frame at 0 when there are no lines', () => {
    expect(getFrameMarkerIndex([], 100)).toBe(0)
  })
})

describe('client/games/chat-transcript/selectChatTranscriptReplays', () => {
  test("picks every side member's replay and skips replays from outside the sides", () => {
    const replays = [
      { id: 'obs', uploadedByUserId: makeSbUserId(99) },
      { id: 'b1', uploadedByUserId: B1 },
      { id: 'a2', uploadedByUserId: A2 },
      { id: 'a1', uploadedByUserId: A1 },
    ]
    const selected = selectChatTranscriptReplays([[A1, A2], [B1, B2], [makeSbUserId(5)]], replays)

    expect(selected.map(r => r.id)).toEqual(['a1', 'a2', 'b1'])
  })
})

const SIDES = [
  [A1, A2],
  [B1, B2],
]

const PLAYERS: ReplayChatPlayer[] = [
  { slotId: 0, name: 'a1', isObserver: false, userId: A1, color: '#f40404' },
  { slotId: 1, name: 'b1', isObserver: false, userId: B1, color: '#0c48cc' },
  { slotId: 2, name: 'a2', isObserver: false, userId: A2, color: '#2cb494' },
  { slotId: 3, name: 'b2', isObserver: false, userId: B2, color: '#88409c' },
]

function chat(
  frames: number,
  messages: Array<[number, number, string]>,
  leaves: ReplayLeave[] = [],
): ReplayChat {
  return {
    frames,
    players: PLAYERS,
    messages: messages.map<ReplayChatMessage>(([frame, senderSlot, text]) => ({
      frame,
      senderSlot,
      text,
    })),
    leaves,
  }
}

function lines(
  ...entries: Array<[number, number, string, ChatScope, recipientSlots?: number[]]>
): ChatTranscriptLine[] {
  return entries.map(([frame, senderSlot, text, scope, recipientSlots = []]) => ({
    kind: 'chat',
    frame,
    senderSlot,
    text,
    scope,
    recipientSlots,
  }))
}

describe('client/games/chat-transcript/buildChatTranscript', () => {
  test('marks messages recorded by both sides as all chat, at the sender side frame', () => {
    const transcript = buildChatTranscript(
      [
        {
          userId: A1,
          chat: chat(1000, [
            [100, 0, 'gl hf'],
            [205, 1, 'you too'],
          ]),
        },
        {
          userId: B1,
          chat: chat(1000, [
            [104, 0, 'gl hf'],
            [200, 1, 'you too'],
          ]),
        },
      ],
      SIDES,
    )

    expect(transcript.lines).toEqual(lines([100, 0, 'gl hf', 'all'], [200, 1, 'you too', 'all']))
    expect(transcript.players.get(1)?.color).toBe('#0c48cc')
  })

  test("marks messages only the sender's side recorded as team chat", () => {
    const transcript = buildChatTranscript(
      [
        {
          userId: A1,
          chat: chat(1000, [
            [100, 0, 'rush'],
            [150, 2, 'ok'],
          ]),
        },
        { userId: B1, chat: chat(1000, [[120, 3, 'they rush']]) },
      ],
      SIDES,
    )

    expect(transcript.lines).toEqual(
      lines([100, 0, 'rush', 'team'], [120, 3, 'they rush', 'team'], [150, 2, 'ok', 'team']),
    )
  })

  test('marks messages only one opponent recorded as direct, even if no teammate saw them', () => {
    const transcript = buildChatTranscript(
      [
        { userId: A1, chat: chat(1000, [[100, 0, 'you suck']]) },
        { userId: A2, chat: chat(1000, []) },
        { userId: B1, chat: chat(1000, [[104, 0, 'you suck']]) },
        { userId: B2, chat: chat(1000, []) },
      ],
      SIDES,
    )

    expect(transcript.lines).toEqual(lines([100, 0, 'you suck', 'direct', [1]]))
  })

  test("finds a direct message in the recipient's replay when the sender has none", () => {
    const transcript = buildChatTranscript(
      [
        { userId: A2, chat: chat(1000, []) },
        { userId: B1, chat: chat(1000, [[104, 0, 'you suck']]) },
        { userId: B2, chat: chat(1000, []) },
      ],
      SIDES,
    )

    expect(transcript.lines).toEqual(lines([104, 0, 'you suck', 'direct', [1]]))
  })

  test('leaves the scope unknown when a teammate and everyone else missed the message', () => {
    const transcript = buildChatTranscript(
      [
        { userId: A1, chat: chat(1000, [[100, 0, 'you suck']]) },
        { userId: A2, chat: chat(1000, []) },
        { userId: B1, chat: chat(1000, []) },
      ],
      SIDES,
    )

    expect(transcript.lines).toEqual(lines([100, 0, 'you suck', 'unknown']))
  })

  test('tells team chat apart from a message to one of several teammates', () => {
    const A3 = makeSbUserId(5)
    const players = [...PLAYERS, { slotId: 4, name: 'a3', isObserver: false, userId: A3 }]
    const withA3 = (c: ReplayChat): ReplayChat => ({ ...c, players })
    const transcript = buildChatTranscript(
      [
        {
          userId: A1,
          chat: withA3(
            chat(1000, [
              [100, 0, 'rush'],
              [300, 0, 'a3 is bad'],
            ]),
          ),
        },
        {
          userId: A2,
          chat: withA3(
            chat(1000, [
              [102, 0, 'rush'],
              [302, 0, 'a3 is bad'],
            ]),
          ),
        },
        { userId: A3, chat: withA3(chat(1000, [[103, 0, 'rush']])) },
        { userId: B1, chat: withA3(chat(1000, [])) },
      ],
      [[A1, A2, A3], [B1]],
    )

    expect(transcript.lines).toEqual(
      lines([100, 0, 'rush', 'team'], [300, 0, 'a3 is bad', 'direct', [2]]),
    )
  })

  test('still marks all chat that a disconnected player missed as all chat', () => {
    const transcript = buildChatTranscript(
      [
        { userId: A1, chat: chat(1000, [[100, 0, 'who lagged']]) },
        { userId: A2, chat: chat(1000, [[100, 0, 'who lagged']]) },
        { userId: B1, chat: chat(1000, [[100, 0, 'who lagged']]) },
        { userId: B2, chat: chat(1000, []) },
      ],
      SIDES,
    )

    expect(transcript.lines).toEqual(lines([100, 0, 'who lagged', 'all']))
  })

  test('names the recipients of a message that skipped some sides of a free-for-all', () => {
    const transcript = buildChatTranscript(
      [
        { userId: A1, chat: chat(1000, [[100, 0, 'attack b2']]) },
        { userId: A2, chat: chat(1000, [[102, 0, 'attack b2']]) },
        { userId: B1, chat: chat(1000, [[103, 0, 'attack b2']]) },
        { userId: B2, chat: chat(1000, []) },
      ],
      [[A1], [A2], [B1], [B2]],
    )

    expect(transcript.lines).toEqual(lines([100, 0, 'attack b2', 'direct', [1, 2]]))
  })

  test("doesn't call a second copy of a message in one recipient's replay direct", () => {
    const transcript = buildChatTranscript(
      [
        { userId: A1, chat: chat(1000, [[100, 0, 'gg']]) },
        { userId: A2, chat: chat(1000, [[104, 0, 'gg']]) },
        {
          userId: B1,
          chat: chat(1000, [
            [104, 0, 'gg'],
            [104, 0, 'gg'],
          ]),
        },
        { userId: B2, chat: chat(1000, [[104, 0, 'gg']]) },
      ],
      SIDES,
    )

    expect(transcript.lines).toEqual(lines([100, 0, 'gg', 'all'], [104, 0, 'gg', 'unknown']))
  })

  test("doesn't count players whose replays had ended as missing a message", () => {
    const transcript = buildChatTranscript(
      [
        { userId: A1, chat: chat(1000, [[500, 0, 'gg']]) },
        { userId: A2, chat: chat(400, []) },
        { userId: B1, chat: chat(1000, [[504, 0, 'gg']]) },
        { userId: B2, chat: chat(510, []) },
      ],
      SIDES,
    )

    expect(transcript.lines).toEqual(lines([500, 0, 'gg', 'all']))
  })

  test("leaves the scope unknown when no other side's replay was recording", () => {
    const transcript = buildChatTranscript(
      [
        {
          userId: A1,
          chat: chat(1000, [
            [500, 0, 'gg'],
            [990, 2, 'ez'],
          ]),
        },
        { userId: B1, chat: chat(510, [[505, 0, 'gg']]) },
      ],
      SIDES,
    )

    expect(transcript.lines).toEqual(lines([500, 0, 'gg', 'all'], [990, 2, 'ez', 'unknown']))
  })

  test('marks a message from a side with no replay as all chat when another side saw it', () => {
    const transcript = buildChatTranscript(
      [{ userId: A1, chat: chat(1000, [[100, 1, 'hi']]) }],
      SIDES,
    )

    expect(transcript.lines).toEqual(lines([100, 1, 'hi', 'all']))
  })

  test("takes colors from a replay whose colors don't repeat", () => {
    // Legacy diplomacy, as seen by a1: self teal, allies yellow, enemies red.
    const presetByUserId = new Map([
      [A1, '#2cb494'],
      [A2, '#fcfc38'],
      [B1, '#f40404'],
      [B2, '#f40404'],
    ])
    const presetColors = PLAYERS.map(p => ({ ...p, color: presetByUserId.get(p.userId!) }))
    const transcript = buildChatTranscript(
      [
        { userId: A1, chat: { ...chat(1000, []), players: presetColors } },
        { userId: B1, chat: chat(1000, []) },
      ],
      SIDES,
    )

    expect(Array.from(transcript.players.values(), p => p.color)).toEqual(PLAYERS.map(p => p.color))
  })

  test('matches repeated identical messages in order rather than to the nearest copy', () => {
    const transcript = buildChatTranscript(
      [
        {
          userId: A1,
          chat: chat(1000, [
            [100, 0, '6'],
            [106, 0, '6'],
            [112, 0, '6'],
          ]),
        },
        {
          userId: B1,
          chat: chat(1000, [
            [105, 0, '6'],
            [111, 0, '6'],
            [117, 0, '6'],
          ]),
        },
      ],
      SIDES,
    )

    expect(transcript.lines).toEqual(
      lines([100, 0, '6', 'all'], [106, 0, '6', 'all'], [112, 0, '6', 'all']),
    )
  })

  test('keeps identical messages sent far apart as separate messages', () => {
    const transcript = buildChatTranscript(
      [
        {
          userId: A1,
          chat: chat(5000, [
            [100, 0, 'gg'],
            [4000, 0, 'gg'],
          ]),
        },
        { userId: B1, chat: chat(5000, [[4003, 0, 'gg']]) },
      ],
      SIDES,
    )

    expect(transcript.lines).toEqual(lines([100, 0, 'gg', 'team'], [4000, 0, 'gg', 'all']))
  })

  test("includes each player's leave once, interleaved with the chat", () => {
    const transcript = buildChatTranscript(
      [
        {
          userId: A1,
          chat: chat(
            2000,
            [
              [100, 0, 'gg'],
              [1500, 2, 'wp'],
            ],
            [{ frame: 1200, slotId: 3, dropped: true }],
          ),
        },
        {
          userId: B1,
          chat: chat(
            1300,
            [[104, 0, 'gg']],
            [
              { frame: 800, slotId: 1, dropped: false },
              { frame: 1200, slotId: 3, dropped: true },
            ],
          ),
        },
      ],
      SIDES,
    )

    expect(transcript.lines).toEqual([
      ...lines([100, 0, 'gg', 'all']),
      { kind: 'leave', frame: 800, slotId: 1, dropped: false },
      { kind: 'leave', frame: 1200, slotId: 3, dropped: true },
      ...lines([1500, 2, 'wp', 'unknown']),
    ])
  })
})
