import type { TFunction } from 'i18next'
import { describe, expect, test } from 'vitest'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { ChatTranscript } from './chat-transcript'
import { transcriptToText } from './chat-transcript-display'

const t = ((_key: string, defaultValue: string, options?: Record<string, unknown>) =>
  defaultValue.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name]))) as TFunction

const transcript: ChatTranscript = {
  players: new Map([[0, { slotId: 0, name: 'Alice', isObserver: false }]]),
  lines: [
    { kind: 'chat', frame: 24 * 65, senderSlot: 0, text: 'gl hf', scope: 'all' },
    { kind: 'leave', frame: 24 * 125, slotId: 0, dropped: false },
  ],
}
const draftMessages = [
  { id: 'd1', userId: makeSbUserId(1), sentAt: 1000, text: 'pick zerg' },
] as any

describe('client/games/chat-transcript-display/transcriptToText', () => {
  test('prefixes each line with its time stamp by default', () => {
    expect(
      transcriptToText({
        transcript,
        draftMessages: [],
        gameStartTime: 0,
        usersById: new Map(),
        t,
      }),
    ).toBe('[01:05] (ALL) Alice: gl hf\n[02:05] Alice left the game')
  })

  test('omits time stamps from game and draft lines when hidden', () => {
    const text = transcriptToText({
      transcript,
      draftMessages,
      gameStartTime: 0,
      usersById: new Map(),
      hideTimestamps: true,
      t,
    })
    expect(text).not.toMatch(/\[/)
    expect(text).toContain('(ALL) Alice: gl hf\nAlice left the game')
    expect(text).toContain('(TEAM) User 1: pick zerg')
  })
})
