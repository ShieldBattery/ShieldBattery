import { act, fireEvent, render } from '@testing-library/react'
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { Provider as ReduxProvider } from 'react-redux'
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeSbUserId } from '../../common/users/sb-user-id'
import createStore from '../create-store'
import { KeyListenerBoundary } from '../keyboard/key-listener'
import { CommandContext } from './commands/command-context'
import { ReplyTarget } from './commands/command-schema'
import { MessageInput, MessageInputHandle } from './message-input'
import { TypeaheadMatch, TypeaheadSuggestion } from './typeahead'

// The emote provider is the last one the input asks, so standing in for it puts a palette under the
// test's control without the input needing a seam of its own.
const fakeProvider = vi.hoisted(() => ({
  match: undefined as ((textBeforeCaret: string) => TypeaheadMatch | undefined) | undefined,
}))

vi.mock('./emote-provider', () => ({
  emoteProvider: {
    id: 'fake',
    match: (textBeforeCaret: string) => fakeProvider.match?.(textBeforeCaret),
  },
}))

const runChatCommand = vi.hoisted(() => vi.fn())

vi.mock('./commands/run-chat-command', () => ({ runChatCommand }))

// Who there is to reply to, and what sending a reply does, are the two pieces of the reply command
// that reach outside the input. Standing in for them leaves the input's own parsing real.
const reply = vi.hoisted(() => ({
  target: undefined as ReplyTarget | undefined,
  sendReply: vi.fn(),
}))

vi.mock('./commands/commands/reply', async importOriginal => ({
  ...(await importOriginal<typeof import('./commands/commands/reply')>()),
  resolveReplyTarget: () => reply.target,
  sendReply: reply.sendReply,
}))

// The reply chip is built with `Trans`, which needs an i18next instance to render against.
// `escapeValue` matches how the app initializes i18next: React escapes what it renders, so escaping
// again would put entities on screen in place of the punctuation these lines are made of.
beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

/** What the fake provider answers with, minus where in the message the word being completed sits. */
type Offer = Omit<TypeaheadMatch, 'start' | 'matchedText'>

/** Points the fake provider at the last word typed, answering with what `offer` gives for it. */
function claimLastWord(offer: (query: string) => Offer | undefined) {
  fakeProvider.match = textBeforeCaret => {
    const start = textBeforeCaret.lastIndexOf(' ') + 1
    const query = textBeforeCaret.slice(start)
    const answer = query.length > 0 ? offer(query) : undefined
    return answer ? { start, matchedText: query, ...answer } : undefined
  }
}

function row(text: string, exact = false): TypeaheadSuggestion {
  return { key: `row:${text}`, text, visual: { kind: 'plain' }, insertText: `${text} `, exact }
}

const ROWS = [row('alpha'), row('alpine'), row('beta')]

/** The rows starting with `query`, the one that spells it out marked exact. */
function rowsMatching(query: string): TypeaheadSuggestion[] {
  return ROWS.filter(r => r.text.startsWith(query)).map(r => row(r.text, r.text === query))
}

const commandContext: CommandContext = {
  surface: 'lobby',
  selfUserId: makeSbUserId(1),
  members: [],
}

function renderInput(context = commandContext) {
  const store = createStore()
  if (context.surface !== 'whisper') {
    store.dispatch({
      type: '@users/loadUsers',
      payload: context.members.map(({ id, name }) => ({ id, name, created: 0 })),
    })
  }
  const onSendChatMessage = vi.fn()
  const onSubmitted = vi.fn()
  const emit = vi.fn()
  const handle: { current: MessageInputHandle | null } = { current: null }
  const { container } = render(
    <ReduxProvider store={store}>
      <KeyListenerBoundary>
        <MessageInput
          ref={handle}
          onSendChatMessage={onSendChatMessage}
          onSubmitted={onSubmitted}
          commands={{ context, emit }}
        />
      </KeyListenerBoundary>
    </ReduxProvider>,
  )

  const textarea = container.querySelector('textarea')!
  // Rows that load asynchronously are only shown in an input the user is in.
  act(() => {
    textarea.focus()
  })

  /** Moves the caret, the way the browser tells the input a caret has moved. */
  const caretAt = (position: number) => {
    textarea.selectionStart = position
    textarea.selectionEnd = position
    fireEvent(textarea, new Event('selectionchange'))
  }

  /** Replaces what is in the input and leaves the caret at the end of it. */
  const type = (text: string) => {
    fireEvent.change(textarea, { target: { value: text } })
    caretAt(text.length)
  }

  /** Answers false when the key's default was prevented. */
  const press = (key: string) => fireEvent.keyDown(textarea, { key, code: key })

  /** The id of the palette the input says it is showing, or null while it shows none. */
  const listId = () => textarea.getAttribute('aria-controls')

  const options = () => {
    const id = listId()
    const list = id ? document.getElementById(id) : null
    return list ? Array.from(list.querySelectorAll('[role="option"]')) : []
  }

  /** What the reply chip reads, or undefined while the input is not in reply mode. */
  const chipText = () => {
    const clearButton = container.querySelector('[aria-label="Stop replying"]')
    return clearButton?.parentElement?.textContent ?? undefined
  }

  return {
    textarea,
    onSendChatMessage,
    onSubmitted,
    emit,
    handle,
    caretAt,
    type,
    press,
    listId,
    options,
    chipText,
  }
}

describe('client/messaging/message-input', () => {
  beforeEach(() => {
    fakeProvider.match = undefined
    runChatCommand.mockReset()
    runChatCommand.mockImplementation((input: string) => ({ kind: 'text', text: input }))
    reply.target = undefined
    reply.sendReply.mockReset()
  })

  test('Enter takes the highlighted row when the rows are the only answers', () => {
    const { textarea, onSendChatMessage, type, press } = renderInput()
    claimLastWord(() => ({ suggestions: ROWS }))

    type('al')
    press('Enter')

    expect(textarea.value).toBe('alpha ')
    expect(onSendChatMessage).not.toHaveBeenCalled()
  })

  test('Tab takes the highlighted row', () => {
    const { textarea, type, press } = renderInput()
    claimLastWord(() => ({ suggestions: ROWS }))

    type('al')
    press('Tab')

    expect(textarea.value).toBe('alpha ')
  })

  test('Escape closes the palette and leaves Enter to send what was typed', () => {
    const { textarea, onSendChatMessage, type, press, listId } = renderInput()
    claimLastWord(() => ({ suggestions: ROWS }))

    type('al')
    expect(listId()).not.toBeNull()

    press('Escape')
    expect(listId()).toBeNull()

    press('Enter')
    expect(runChatCommand).toHaveBeenCalledWith('al', expect.anything())
    expect(onSendChatMessage).toHaveBeenCalledWith('al', expect.any(Function))
    expect(textarea.value).toBe('')
  })

  test('Enter sends what was typed once it spells the highlighted row out', () => {
    const { textarea, onSendChatMessage, type, press } = renderInput()
    claimLastWord(query => ({ suggestions: rowsMatching(query), submitOnExact: true }))

    type('alpha')
    press('Enter')

    expect(onSendChatMessage).toHaveBeenCalledWith('alpha', expect.any(Function))
    expect(textarea.value).toBe('')
  })

  test('Enter takes a row the typed text has not spelled out yet', () => {
    const { textarea, onSendChatMessage, type, press } = renderInput()
    claimLastWord(query => ({ suggestions: rowsMatching(query), submitOnExact: true }))

    type('alph')
    press('Enter')

    expect(textarea.value).toBe('alpha ')
    expect(onSendChatMessage).not.toHaveBeenCalled()
  })

  test('space takes the one row left over', () => {
    const { textarea, type, press } = renderInput()
    claimLastWord(query => ({ suggestions: rowsMatching(query), spaceAcceptsSingle: true }))

    type('alph')

    expect(press(' ')).toBe(false)
    expect(textarea.value).toBe('alpha ')
  })

  test('space is left to the browser while more than one row is offered', () => {
    const { textarea, type, press } = renderInput()
    claimLastWord(query => ({ suggestions: rowsMatching(query), spaceAcceptsSingle: true }))

    type('al')
    expect(rowsMatching('al')).toHaveLength(2)

    expect(press(' ')).toBe(true)
    expect(textarea.value).toBe('al')
  })

  test('space is left to the browser when the one row is already typed out', () => {
    const { textarea, type, press } = renderInput()
    claimLastWord(query => ({ suggestions: rowsMatching(query), spaceAcceptsSingle: true }))

    type('alpha')

    expect(press(' ')).toBe(true)
    expect(textarea.value).toBe('alpha')
  })

  test('space is left to the browser when the palette does not offer it', () => {
    const { textarea, type, press } = renderInput()
    claimLastWord(query => ({ suggestions: rowsMatching(query) }))

    type('alph')

    expect(press(' ')).toBe(true)
    expect(textarea.value).toBe('alph')
  })

  const userContext: CommandContext = {
    ...commandContext,
    members: [
      { id: makeSbUserId(2), name: 'alpha', online: true },
      { id: makeSbUserId(3), name: 'alpine', online: true },
    ],
  }

  test.each(['', 'al', 'alph'])(
    'Enter completes the first whisper target for "%s" without arrow navigation',
    query => {
      const { textarea, type, press, options } = renderInput(userContext)

      type(`/w ${query}`)
      expect(options().length).toBeGreaterThan(0)
      press('Enter')

      expect(textarea.value).toBe('/w alpha ')
      expect(runChatCommand).not.toHaveBeenCalled()
    },
  )

  test('Enter completes the whisper target selected with an arrow key', () => {
    const { textarea, type, press } = renderInput(userContext)

    type('/w al')
    press('ArrowDown')
    press('Enter')

    expect(textarea.value).toBe('/w alpine ')
    expect(runChatCommand).not.toHaveBeenCalled()
  })

  test.each(['alpha', 'unknown'])(
    'Enter submits a whisper target that is exact or has no suggestions: %s',
    target => {
      const { type, press } = renderInput(userContext)

      type(`/w ${target}`)
      press('Enter')

      expect(runChatCommand).toHaveBeenCalledWith(`/w ${target}`, expect.anything())
    },
  )

  test('Escape lets Enter submit a partial whisper target as typed', () => {
    const { type, press } = renderInput(userContext)

    type('/w al')
    press('Escape')
    press('Enter')

    expect(runChatCommand).toHaveBeenCalledWith('/w al', expect.anything())
  })

  test('space never takes a row out of the offers', () => {
    const { textarea, type, press } = renderInput(userContext)

    type('/w alph')

    expect(press(' ')).toBe(true)
    expect(textarea.value).toBe('/w alph')
  })

  test('a palette that closes and reopens starts on its first row again', () => {
    const { textarea, type, press, listId, options } = renderInput()
    claimLastWord(query => ({ suggestions: query === 'zz' ? [] : ROWS }))

    type('al')
    const id = listId()!
    expect(options()).toHaveLength(3)

    press('ArrowDown')
    press('ArrowDown')
    expect(textarea.getAttribute('aria-activedescendant')).toBe(`${id}-2`)
    expect(options()[2].getAttribute('aria-selected')).toBe('true')

    // Nothing answers this, so the palette closes with the provider unchanged.
    type('zz')
    expect(listId()).toBeNull()

    type('al')
    expect(listId()).toBe(id)
    expect(textarea.getAttribute('aria-activedescendant')).toBe(`${id}-0`)
    expect(options()[0].getAttribute('aria-selected')).toBe('true')

    press('Enter')
    expect(textarea.value).toBe('alpha ')
  })

  test('rows that arrive after the caret has moved on are dropped', async () => {
    const { type, options } = renderInput()
    let deliverSlow: (rows: ReadonlyArray<TypeaheadSuggestion>) => void = () => {}
    const slow = new Promise<ReadonlyArray<TypeaheadSuggestion>>(resolve => {
      deliverSlow = resolve
    })
    claimLastWord(query => ({ suggestions: query === 'slow' ? slow : [row('fast')] }))

    type('slow')
    type('fast')

    expect(options()).toHaveLength(1)
    expect(options()[0].textContent).toContain('fast')

    await act(async () => {
      deliverSlow([row('stale')])
    })

    expect(options()).toHaveLength(1)
    expect(options()[0].textContent).toContain('fast')
  })

  describe('refined rows replacing the first ones', () => {
    /**
     * Offers `first` at once, along with the rest of `offer`, and the refined rows once the returned
     * function is called with them.
     */
    function offerRefinable(
      first: TypeaheadSuggestion[],
      offer: Omit<Offer, 'suggestions' | 'refined'> = {},
    ) {
      let deliverRefined: (rows: ReadonlyArray<TypeaheadSuggestion>) => void = () => {}
      const refined = new Promise<ReadonlyArray<TypeaheadSuggestion>>(resolve => {
        deliverRefined = resolve
      })
      claimLastWord(() => ({ suggestions: first, refined, ...offer }))
      return (rows: TypeaheadSuggestion[]) =>
        act(async () => {
          deliverRefined(rows)
        })
    }

    test('a row the user moved to stays active when rows are ranked above it', async () => {
      const { textarea, type, press } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')])

      type('bob')
      press('ArrowDown')
      await deliver([row('bob', true), row('bobby'), row('xbob'), row('bobcat')])
      press('Tab')

      expect(textarea.value).toBe('xbob ')
    })

    test('the untouched top row follows the best match in the refined rows', async () => {
      const { textarea, type, press } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')])

      type('bob')
      await deliver([row('bob', true), row('bobby'), row('xbob'), row('bobcat')])
      press('Tab')

      expect(textarea.value).toBe('bob ')
    })

    test('the top row is active again when the row the user moved to is gone', async () => {
      const { textarea, type, press } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')])

      type('bob')
      press('ArrowDown')
      await deliver([row('bob', true), row('bobby')])
      press('Tab')

      expect(textarea.value).toBe('bob ')
    })

    test.each(['Enter', 'Tab'])(
      '%s pressed before the refined rows arrive takes the row they put on top',
      async key => {
        const { textarea, onSendChatMessage, type, press } = renderInput()
        const deliver = offerRefinable([row('bobby'), row('xbob')])

        type('bob')
        expect(press(key)).toBe(false)
        expect(textarea.value).toBe('bob')

        await deliver([row('bob', true), row('bobby'), row('xbob')])

        expect(textarea.value).toBe('bob ')
        expect(onSendChatMessage).not.toHaveBeenCalled()
        expect(runChatCommand).not.toHaveBeenCalled()
      },
    )

    test('Enter held for refined rows sends the message once they show it spelled out', async () => {
      const { textarea, onSendChatMessage, type, press } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')], { submitOnExact: true })

      type('bob')
      expect(press('Enter')).toBe(false)
      expect(onSendChatMessage).not.toHaveBeenCalled()

      await deliver([row('bob', true), row('bobby'), row('xbob')])

      expect(runChatCommand).toHaveBeenCalledWith('bob', expect.anything())
      expect(onSendChatMessage).toHaveBeenCalledWith('bob', expect.any(Function))
      expect(textarea.value).toBe('')
    })

    test('Tab held for refined rows takes the row they show spelled out', async () => {
      const { textarea, onSendChatMessage, type, press } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')], { submitOnExact: true })

      type('bob')
      expect(press('Tab')).toBe(false)

      await deliver([row('bob', true), row('bobby'), row('xbob')])

      expect(textarea.value).toBe('bob ')
      expect(onSendChatMessage).not.toHaveBeenCalled()
    })

    test.each(['Enter', 'Tab'])(
      '%s held for refined rows is dropped when another character is typed',
      async key => {
        const { textarea, onSendChatMessage, type, press } = renderInput()
        const deliver = offerRefinable([row('bobby'), row('xbob')])

        type('bob')
        press(key)
        type('bobb')
        await deliver([row('bobby'), row('xbob')])

        expect(textarea.value).toBe('bobb')
        expect(onSendChatMessage).not.toHaveBeenCalled()
        expect(runChatCommand).not.toHaveBeenCalled()
      },
    )

    test.each(['Enter', 'Tab'])(
      '%s takes a row already spelled out without waiting for the refined rows',
      key => {
        const { textarea, type, press } = renderInput()
        offerRefinable([row('bob', true), row('bobby')])

        type('bob')
        expect(press(key)).toBe(false)

        expect(textarea.value).toBe('bob ')
      },
    )

    test('a second Enter while one is held for refined rows does nothing more', async () => {
      const { textarea, onSendChatMessage, type, press } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')])

      type('bob')
      press('Enter')
      expect(press('Enter')).toBe(false)

      await deliver([row('bob', true), row('bobby'), row('xbob')])

      expect(textarea.value).toBe('bob ')
      expect(onSendChatMessage).not.toHaveBeenCalled()
      expect(runChatCommand).not.toHaveBeenCalled()
    })

    test.each(['Enter', 'Tab'])(
      '%s on a row the user moved to takes it without waiting for refined rows',
      key => {
        const { textarea, type, press } = renderInput()
        offerRefinable([row('bobby'), row('xbob')])

        type('bob')
        press('ArrowDown')
        expect(press(key)).toBe(false)

        expect(textarea.value).toBe('xbob ')
      },
    )

    test('Enter on a row the user moved to is not turned into a submit by the refined rows', async () => {
      const { textarea, onSendChatMessage, type, press } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')], { submitOnExact: true })

      type('bob')
      press('ArrowDown')
      press('Enter')
      expect(textarea.value).toBe('xbob ')

      await deliver([row('bob', true), row('bobby')])

      expect(textarea.value).toBe('xbob ')
      expect(onSendChatMessage).not.toHaveBeenCalled()
      expect(runChatCommand).not.toHaveBeenCalled()
    })

    test('a held Enter is dropped when the user moves to another row', async () => {
      const { textarea, onSendChatMessage, type, press } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')])

      type('bob')
      press('Enter')
      press('ArrowDown')
      await deliver([row('bob', true), row('bobby')])

      expect(textarea.value).toBe('bob')
      expect(onSendChatMessage).not.toHaveBeenCalled()
      expect(runChatCommand).not.toHaveBeenCalled()
    })

    test('Enter after moving off a held Enter takes the moved-to row at once', async () => {
      const { textarea, onSendChatMessage, type, press } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')])

      type('bob')
      press('Enter')
      press('ArrowDown')
      press('Enter')
      expect(textarea.value).toBe('xbob ')

      await deliver([row('bob', true), row('bobby')])

      expect(textarea.value).toBe('xbob ')
      expect(onSendChatMessage).not.toHaveBeenCalled()
      expect(runChatCommand).not.toHaveBeenCalled()
    })

    test('a held Enter takes the top row when the refined rows add nothing', async () => {
      const { textarea, type, press } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')])

      type('bob')
      press('Enter')
      await deliver([row('bobby'), row('xbob')])

      expect(textarea.value).toBe('bobby ')
    })

    test('a held Enter is dropped when the input loses focus', async () => {
      const { textarea, onSendChatMessage, type, press } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')])

      type('bob')
      press('Enter')
      fireEvent.blur(textarea)
      await deliver([row('bob', true), row('bobby'), row('xbob')])

      expect(textarea.value).toBe('bob')
      expect(onSendChatMessage).not.toHaveBeenCalled()
      expect(runChatCommand).not.toHaveBeenCalled()
    })

    test('a held Enter is dropped when the palette is dismissed', async () => {
      const { textarea, onSendChatMessage, type, press, listId } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')])

      type('bob')
      press('Enter')
      press('Escape')
      await deliver([row('bob', true), row('bobby'), row('xbob')])

      expect(listId()).toBeNull()
      expect(textarea.value).toBe('bob')
      expect(onSendChatMessage).not.toHaveBeenCalled()
    })

    test('refined rows open a palette when the first rows were empty', async () => {
      const { type, listId, options } = renderInput()
      const deliver = offerRefinable([])

      type('bo')
      expect(listId()).toBeNull()

      await deliver([row('bob'), row('bobby')])

      expect(listId()).not.toBeNull()
      expect(options()).toHaveLength(2)
    })

    test('refined rows open no palette once Escape was pressed without one showing', async () => {
      const { type, press, listId, options } = renderInput()
      const deliver = offerRefinable([])

      type('bo')
      expect(press('Escape')).toBe(true)
      await deliver([row('bob'), row('bobby')])

      expect(listId()).toBeNull()
      expect(options()).toHaveLength(0)
    })

    test('typing on after Escape offers a palette again', async () => {
      const { type, press, listId, options } = renderInput()
      const deliver = offerRefinable([])

      type('bo')
      press('Escape')
      await deliver([row('bob'), row('bobby')])
      expect(listId()).toBeNull()

      // The lookup for the new text answers with the rows already delivered.
      type('bob')
      await act(async () => {})

      expect(listId()).not.toBeNull()
      expect(options()).toHaveLength(2)
    })

    test('refined rows open no palette once the input has lost focus', async () => {
      const { textarea, type, listId, options } = renderInput()
      const deliver = offerRefinable([])

      type('bo')
      act(() => {
        textarea.blur()
      })
      await deliver([row('bob'), row('bobby')])

      expect(listId()).toBeNull()
      expect(options()).toHaveLength(0)
    })

    test('refined rows still loading when focus left open no palette once it is back', async () => {
      const { textarea, type, listId, options } = renderInput()
      const deliver = offerRefinable([])

      type('bo')
      act(() => {
        textarea.blur()
      })
      act(() => {
        textarea.focus()
      })
      await deliver([row('bob'), row('bobby')])

      expect(listId()).toBeNull()
      expect(options()).toHaveLength(0)
    })

    test('refined rows open no palette once a mention was added from the handle', async () => {
      const { textarea, type, handle, listId, options } = renderInput()
      const deliver = offerRefinable([])

      type('bo')
      act(() => {
        handle.current!.addMention('tec27')
      })
      expect(textarea.value).toBe('bo @tec27 ')

      await deliver([row('bob'), row('bobby')])

      expect(listId()).toBeNull()
      expect(options()).toHaveLength(0)
    })

    test('refined rows open no palette once the text before the caret changed', async () => {
      const { textarea, type, listId, options } = renderInput()
      const deliver = offerRefinable([])

      type('bo')
      // The text changes and the caret moves along with it, but no `selectionchange` says so.
      fireEvent.change(textarea, { target: { value: 'bo and more' } })
      textarea.selectionStart = textarea.value.length
      textarea.selectionEnd = textarea.value.length

      await deliver([row('bob'), row('bobby')])

      expect(listId()).toBeNull()
      expect(options()).toHaveLength(0)
    })

    test('Enter is not held for refined rows that arrived while focus was elsewhere', async () => {
      const { textarea, type, press, listId } = renderInput()
      const deliver = offerRefinable([row('bobby'), row('xbob')])

      type('bob')
      act(() => {
        textarea.blur()
      })
      expect(listId()).not.toBeNull()

      await deliver([row('bob', true), row('bobby'), row('xbob')])
      act(() => {
        textarea.focus()
      })

      expect(press('Enter')).toBe(false)
      expect(textarea.value).toBe('bobby ')
    })

    test('a held Enter acts on the rows showing when the refined ones fail to load', async () => {
      const { textarea, type, press } = renderInput()
      let failRefined: (err: Error) => void = () => {}
      const refined = new Promise<ReadonlyArray<TypeaheadSuggestion>>((_, reject) => {
        failRefined = reject
      })
      claimLastWord(() => ({ suggestions: [row('bobby'), row('xbob')], refined }))

      type('bob')
      press('Enter')
      expect(textarea.value).toBe('bob')

      await act(async () => {
        failRefined(new Error('lookup failed'))
      })

      expect(textarea.value).toBe('bobby ')
    })
  })

  test('the reply command locks the target it names as soon as it is typed', () => {
    const { textarea, type, chipText } = renderInput()
    reply.target = { id: makeSbUserId(2), name: 'tec27' }

    type('/r ')

    expect(chipText()).toContain('tec27')
    expect(textarea.value).toBe('')
  })

  test('a reply typed with its message in one go keeps the message', () => {
    const { textarea, type, chipText } = renderInput()
    reply.target = { id: makeSbUserId(2), name: 'tec27' }

    type('/r hello')

    expect(chipText()).toContain('tec27')
    expect(textarea.value).toBe('hello')
  })

  test('a reply with nobody to reply to says so and locks nothing', () => {
    const { textarea, emit, type, chipText } = renderInput()

    type('/r ')

    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit.mock.calls[0][0].kind).toBe('info')
    expect(emit.mock.calls[0][0].content).toContain('No one has whispered you')
    expect(chipText()).toBeUndefined()
    expect(textarea.value).toBe('')
  })

  test('taking the command out of the palette locks the target too', () => {
    const { textarea, type, press, chipText } = renderInput()
    reply.target = { id: makeSbUserId(2), name: 'tec27' }
    claimLastWord(() => ({
      suggestions: [
        {
          key: 'row:/reply',
          text: '/reply',
          visual: { kind: 'plain' },
          insertText: '/reply ',
          exact: false,
        },
      ],
    }))

    type('/r')
    press('Tab')

    expect(chipText()).toContain('tec27')
    expect(textarea.value).toBe('')
  })

  test('a whisper arriving mid-composition leaves the locked target alone', () => {
    const { type, press, chipText } = renderInput()
    reply.target = { id: makeSbUserId(2), name: 'tec27' }

    type('/r ')
    reply.target = { id: makeSbUserId(3), name: 'Marko' }
    type('hello')

    expect(chipText()).toContain('tec27')

    press('Enter')

    expect(reply.sendReply).toHaveBeenCalledWith(
      { id: makeSbUserId(2), name: 'tec27' },
      'hello',
      expect.anything(),
    )
  })

  test('Enter in reply mode whispers the target and drops back out of it', () => {
    const { textarea, onSendChatMessage, type, press, chipText } = renderInput()
    reply.target = { id: makeSbUserId(2), name: 'tec27' }

    type('/r hello')
    press('Enter')

    expect(reply.sendReply).toHaveBeenCalledWith(
      { id: makeSbUserId(2), name: 'tec27' },
      'hello',
      expect.anything(),
    )
    expect(onSendChatMessage).not.toHaveBeenCalled()
    expect(runChatCommand).not.toHaveBeenCalled()
    expect(textarea.value).toBe('')
    expect(chipText()).toBeUndefined()
  })

  test('sending a message reports the submission', () => {
    const { onSendChatMessage, onSubmitted, type, press } = renderInput()

    type('hello')
    press('Enter')

    expect(onSendChatMessage).toHaveBeenCalledWith('hello', expect.any(Function))
    expect(onSubmitted).toHaveBeenCalledTimes(1)
  })

  test('a failed send says so in the conversation and gives the text back', () => {
    const { textarea, onSendChatMessage, emit, type, press } = renderInput()

    type('hello')
    press('Enter')
    expect(textarea.value).toBe('')

    act(() => {
      onSendChatMessage.mock.calls[0][1](new Error('Failed to fetch'))
    })

    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }))
    expect(textarea.value).toBe('hello')
  })

  test('a failed send leaves text typed since the send alone', () => {
    const { textarea, onSendChatMessage, emit, type, press } = renderInput()

    type('first')
    press('Enter')
    type('second')

    act(() => {
      onSendChatMessage.mock.calls[0][1](new Error('Failed to fetch'))
    })

    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }))
    expect(textarea.value).toBe('second')
  })

  test('a successful send leaves the input empty and says nothing', () => {
    const { textarea, emit, type, press } = renderInput()

    type('hello')
    press('Enter')

    expect(textarea.value).toBe('')
    expect(emit).not.toHaveBeenCalled()
  })

  test('a command that only answers locally still reports the submission', () => {
    // A command whose whole effect is a local answer (e.g. /help) sends no chat text, but the
    // submission still counts: the owner treats it as reading the surface just like a sent message.
    runChatCommand.mockReturnValue({ kind: 'command' })
    const { onSendChatMessage, onSubmitted, type, press } = renderInput()

    type('/help')
    press('Enter')

    expect(onSendChatMessage).not.toHaveBeenCalled()
    expect(onSubmitted).toHaveBeenCalledTimes(1)
  })

  test('sending a whisper reply reports the submission', () => {
    const { onSubmitted, type, press } = renderInput()
    reply.target = { id: makeSbUserId(2), name: 'tec27' }

    type('/r hello')
    press('Enter')

    expect(reply.sendReply).toHaveBeenCalled()
    expect(onSubmitted).toHaveBeenCalledTimes(1)
  })

  test('in reply mode a leading slash is text, not a command palette', () => {
    // '/wh' is a real command-name query (it prefix-matches "whisper"), so this exercises the
    // actual command providers rather than the fake one standing in for the emote provider: it is
    // what a command palette would open on outside reply mode, and Enter would take the
    // highlighted row rather than send it, if commands were still on offer here.
    const { onSendChatMessage, listId, options, type, press } = renderInput()
    reply.target = { id: makeSbUserId(2), name: 'tec27' }

    type('/r ')
    type('/wh')

    expect(listId()).toBeNull()
    expect(options()).toHaveLength(0)

    press('Enter')

    expect(reply.sendReply).toHaveBeenCalledWith(
      { id: makeSbUserId(2), name: 'tec27' },
      '/wh',
      expect.anything(),
    )
    expect(runChatCommand).not.toHaveBeenCalled()
    expect(onSendChatMessage).not.toHaveBeenCalled()
  })

  test('entering reply mode from the handle closes an open palette', () => {
    const { type, listId, handle, chipText } = renderInput()
    claimLastWord(() => ({ suggestions: ROWS }))

    type('al')
    expect(listId()).not.toBeNull()

    act(() => {
      handle.current!.startReply({ id: makeSbUserId(2), name: 'tec27' })
    })

    expect(listId()).toBeNull()
    expect(chipText()).toContain('tec27')
  })

  test('Backspace at the very start of the text clears the chip and keeps the text', () => {
    const { textarea, type, press, caretAt, chipText } = renderInput()
    reply.target = { id: makeSbUserId(2), name: 'tec27' }

    type('/r hello')
    caretAt(0)

    expect(press('Backspace')).toBe(false)
    expect(chipText()).toBeUndefined()
    expect(textarea.value).toBe('hello')
  })

  test('Backspace anywhere else is left to the browser', () => {
    const { type, press, chipText } = renderInput()
    reply.target = { id: makeSbUserId(2), name: 'tec27' }

    type('/r hello')

    expect(press('Backspace')).toBe(true)
    expect(chipText()).toContain('tec27')
  })

  test('Escape clears the chip', () => {
    const { textarea, type, press, chipText } = renderInput()
    reply.target = { id: makeSbUserId(2), name: 'tec27' }

    type('/r hello')

    expect(press('Escape')).toBe(false)
    expect(chipText()).toBeUndefined()
    expect(textarea.value).toBe('hello')
  })

  test('the handle puts the input into reply mode, keeping what is typed', () => {
    const { textarea, handle, type, chipText } = renderInput()

    type('half a thought')
    act(() => {
      handle.current!.startReply({ id: makeSbUserId(2), name: 'tec27' })
    })

    expect(chipText()).toContain('tec27')
    expect(textarea.value).toBe('half a thought')
  })
})
