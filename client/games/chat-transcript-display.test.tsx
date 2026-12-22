import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { Provider as ReduxProvider } from 'react-redux'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { ReplayChat, ReplayChatPlayer } from '../../common/replays'
import { makeSbUserId, SbUserId } from '../../common/users/sb-user-id'
import createStore from '../create-store'
import { loadGameChatTranscript } from './action-creators'
import { buildChatTranscript, ChatTranscriptSource } from './chat-transcript'
import { ChatTranscriptSection, ReportChatTranscript } from './chat-transcript-display'

vi.mock('./action-creators', () => ({ loadGameChatTranscript: vi.fn() }))

beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const A1 = makeSbUserId(1)
const A2 = makeSbUserId(2)
const B1 = makeSbUserId(3)
const B2 = makeSbUserId(4)
const SIDES = [
  [A1, A2],
  [B1, B2],
]

const PLAYERS: ReplayChatPlayer[] = [
  { slotId: 0, name: 'a1', isObserver: false, userId: A1 },
  { slotId: 1, name: 'b1', isObserver: false, userId: B1 },
  { slotId: 2, name: 'a2', isObserver: false, userId: A2 },
  { slotId: 3, name: 'b2', isObserver: false, userId: B2 },
]

function replayChat(...messages: Array<[frame: number, text: string]>): ReplayChat {
  return {
    frames: 5000,
    players: PLAYERS,
    messages: messages.map(([frame, text]) => ({ frame, senderSlot: 0, text })),
    leaves: [],
  }
}

const REPLAYS = SIDES.flat().map(userId => ({
  id: String(userId),
  uploadedByUserId: userId,
  url: '',
  hash: '',
  frames: 5000,
}))

/** Makes loading a transcript succeed with these players' chats, and every other replay fail. */
function mockLoad(chats: ReadonlyArray<ChatTranscriptSource>) {
  vi.mocked(loadGameChatTranscript).mockImplementation((sides, replays, spec) => () => {
    const isRead = (r: { uploadedByUserId: SbUserId }) =>
      chats.some(c => c.userId === r.uploadedByUserId)
    spec.onSuccess({
      transcript: buildChatTranscript(chats, sides),
      readReplays: replays.filter(r => isRead(r)),
      unreadableReplays: replays.filter(r => !isRead(r)),
    })
  })
}

const ALL_CHATS: ChatTranscriptSource[] = [
  { userId: A1, chat: replayChat([100, 'gl hf'], [1000, 'you suck']) },
  { userId: A2, chat: replayChat([100, 'gl hf']) },
  { userId: B1, chat: replayChat([100, 'gl hf'], [1000, 'you suck']) },
  { userId: B2, chat: replayChat([100, 'gl hf']) },
]

const UNREADABLE_NOTE = /Some replays couldn't be read/

test("reads every player's replay and names a direct message's recipient", async () => {
  mockLoad(ALL_CHATS)
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()

  render(
    <ReduxProvider store={createStore()}>
      <ChatTranscriptSection sides={SIDES} replays={REPLAYS} draftMessages={[]} gameStartTime={0} />
    </ReduxProvider>,
  )
  fireEvent.click(screen.getByText('View chat transcript'))

  const replays = vi.mocked(loadGameChatTranscript).mock.calls[0][1]
  expect(replays.map(r => r.uploadedByUserId)).toEqual([A1, A2, B1, B2])

  expect((await screen.findByText('(ALL)')).parentElement?.textContent).toBe(
    '00:04 (ALL) a1: gl hf',
  )
  expect(screen.getByText('(TO b1)').parentElement?.textContent).toBe('00:42 (TO b1) a1: you suck')
  expect(screen.queryByText(UNREADABLE_NOTE)).toBeNull()

  fireEvent.click(screen.getByTitle('Copy transcript'))
  expect(writeText).toHaveBeenCalledWith('[00:04] (ALL) a1: gl hf\n[00:42] (TO b1) a1: you suck')
})

test("notes the replays that couldn't be read, and retries them", async () => {
  mockLoad(ALL_CHATS.slice(0, 3))
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()

  render(
    <ReduxProvider store={createStore()}>
      <ChatTranscriptSection sides={SIDES} replays={REPLAYS} draftMessages={[]} gameStartTime={0} />
    </ReduxProvider>,
  )
  fireEvent.click(screen.getByText('View chat transcript'))

  expect(await screen.findByText(UNREADABLE_NOTE)).toBeTruthy()
  expect(screen.getByText('(ALL)')).toBeTruthy()

  fireEvent.click(screen.getByTitle('Copy transcript'))
  expect(writeText.mock.calls[0][0]).toMatch(
    /^Some replays couldn't be read.* Skipped the replays uploaded by: b2\n\n\[00:04\] \(ALL\) a1: gl hf\n/,
  )

  mockLoad(ALL_CHATS)
  fireEvent.click(screen.getByText('Retry'))
  expect(await screen.findByText('(TO b1)')).toBeTruthy()
  expect(screen.queryByText(UNREADABLE_NOTE)).toBeNull()
})

test("notes the replays that couldn't be read in a report's transcript", async () => {
  vi.stubGlobal('IS_ELECTRON', true)
  mockLoad(ALL_CHATS.slice(0, 3))

  render(
    <ReduxProvider store={createStore()}>
      <ReportChatTranscript
        label='Chat'
        sides={SIDES}
        replays={REPLAYS}
        draftMessages={[]}
        gameStartTime={0}
        userNames={new Map()}
        reportedFrame={500}
      />
    </ReduxProvider>,
  )
  fireEvent.click(screen.getByText('Chat'))

  expect(await screen.findByText(UNREADABLE_NOTE)).toBeTruthy()
  expect(screen.getByText('Reported at 00:21')).toBeTruthy()
})
