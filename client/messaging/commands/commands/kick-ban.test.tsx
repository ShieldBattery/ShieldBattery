import { render, screen } from '@testing-library/react'
import i18next, { TFunction } from 'i18next'
import * as React from 'react'
import { initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { makeSbChannelId } from '../../../../common/chat'
import { makeSbUserId } from '../../../../common/users/sb-user-id'
import { DialogType } from '../../../dialogs/dialog-type'
import { ChannelCommandContext, ChannelMemberLookup, CommandUserEntry } from '../command-context'
import { LocalLineContent } from '../local-output'
import { runChatCommandWith } from '../run-chat-command'
import { banCommand, kickCommand } from './kick-ban'

vi.mock('../../../logging/logger', () => ({
  default: { verbose: vi.fn(), debug: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

// The command layer builds its lines with `Trans`, which needs an i18next instance to render
// against even though every line hands it a `t` of its own. `escapeValue` matches how the app
// initializes i18next: React escapes what it renders, so escaping again would put entities on
// screen in place of the angle brackets and slashes these lines are made of.
beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

// Answers with whatever default value the caller supplied, which is what the real translations
// hold for English anyway.
const t = ((key: string, options?: string | { defaultValue?: string }) =>
  typeof options === 'string' ? options : (options?.defaultValue ?? key)) as unknown as TFunction

const CHANNEL_ID = makeSbChannelId(1)
const SELF: CommandUserEntry = { id: makeSbUserId(1), name: 'Marko', online: true }
const TEC27: CommandUserEntry = { id: makeSbUserId(2), name: 'tec27', online: true }
const OFFLINE: CommandUserEntry = { id: makeSbUserId(3), name: 'ZergRush', online: false }

function makeContext(memberLookup?: ChannelMemberLookup): ChannelCommandContext {
  return {
    surface: 'channel',
    channelId: CHANNEL_ID,
    selfUserId: SELF.id,
    members: [SELF, TEC27],
    memberLookup,
    canKick: true,
    canBan: true,
    canEditChannel: false,
  }
}

function makeLookup(findByName: ChannelMemberLookup['findByName']): ChannelMemberLookup {
  return { search: vi.fn(async () => []), findByName: vi.fn(findByName) }
}

function runInput(input: string, context: ChannelCommandContext) {
  const emit = vi.fn<(line: LocalLineContent) => void>()
  const dispatch = vi.fn()
  runChatCommandWith([kickCommand, banCommand], input, { context, dispatch, t, emit })
  return { emit, dispatch }
}

/** The dialog the command opened, if any. */
function openedDialog(dispatch: ReturnType<typeof vi.fn>) {
  return dispatch.mock.calls.find(([action]) => action?.type === '@dialogs/open')?.[0].payload
}

function renderLine(content: React.ReactNode): string {
  render(<div data-testid='line'>{content}</div>)
  return screen.getByTestId('line').textContent ?? ''
}

describe('messaging/commands/commands/kick-ban', () => {
  test('a member the client holds is resolved without a lookup', () => {
    const lookup = makeLookup(async () => undefined)
    const { dispatch, emit } = runInput('/kick TEC27', makeContext(lookup))

    expect(lookup.findByName).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
    expect(openedDialog(dispatch)).toEqual({
      type: DialogType.ChannelKickUserConfirmation,
      initData: { channelId: CHANNEL_ID, userId: TEC27.id },
    })
  })

  test('without a lookup, a name the client does not hold is nobody', () => {
    const { dispatch, emit } = runInput('/kick ZergRush', makeContext())

    expect(openedDialog(dispatch)).toBeUndefined()
    expect(renderLine(emit.mock.calls[0][0].content)).toBe(
      'No one named ZergRush is in this channel.',
    )
  })

  test('a member only the server knows of is looked up and gets the same dialog', async () => {
    const lookup = makeLookup(async () => OFFLINE)
    const { dispatch, emit } = runInput('/ban zergrush spamming', makeContext(lookup))

    expect(lookup.findByName).toHaveBeenCalledWith('zergrush')
    await vi.waitFor(() => expect(openedDialog(dispatch)).toBeDefined())
    expect(openedDialog(dispatch)).toEqual({
      type: DialogType.ChannelBanUser,
      initData: { channelId: CHANNEL_ID, userId: OFFLINE.id, banReason: 'spamming' },
    })
    expect(emit).not.toHaveBeenCalled()
  })

  test('a name the server finds no member for is nobody', async () => {
    const { dispatch, emit } = runInput(
      '/ban nobody',
      makeContext(makeLookup(async () => undefined)),
    )

    await vi.waitFor(() => expect(emit).toHaveBeenCalled())
    expect(emit.mock.calls[0][0].kind).toBe('error')
    expect(renderLine(emit.mock.calls[0][0].content)).toBe(
      'No one named nobody is in this channel.',
    )
    expect(openedDialog(dispatch)).toBeUndefined()
  })

  test('the server naming the caller is the self error', async () => {
    const { dispatch, emit } = runInput('/kick marko2', makeContext(makeLookup(async () => SELF)))

    await vi.waitFor(() => expect(emit).toHaveBeenCalled())
    expect(emit.mock.calls[0][0].content).toBe("You can't kick yourself.")
    expect(openedDialog(dispatch)).toBeUndefined()
  })

  test('a lookup that fails says so rather than claiming nobody has the name', async () => {
    const { dispatch, emit } = runInput(
      '/ban ZergRush',
      makeContext(
        makeLookup(async () => {
          throw new Error('boom')
        }),
      ),
    )

    await vi.waitFor(() => expect(emit).toHaveBeenCalled())
    expect(emit.mock.calls[0][0].kind).toBe('error')
    expect(renderLine(emit.mock.calls[0][0].content)).toBe("Couldn't look up ZergRush: boom")
    expect(openedDialog(dispatch)).toBeUndefined()
  })
})
