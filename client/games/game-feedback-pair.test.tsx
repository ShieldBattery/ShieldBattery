import { fireEvent, render, screen } from '@testing-library/react'
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { GameFeedbackState } from './game-feedback'
import { GameFeedbackPair, hasGameFeedbackPair } from './game-feedback-pair'

beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

const PLAYER = makeSbUserId(2)

function makeFeedback(overrides: Partial<GameFeedbackState> = {}): GameFeedbackState {
  return {
    candidates: [],
    commendAvailability: () => ({ kind: 'available' }),
    givenFeedback: () => undefined,
    commend: vi.fn(),
    ...overrides,
  }
}

function renderPair(feedback: GameFeedbackState, onReport = vi.fn()) {
  render(
    <GameFeedbackPair
      userId={PLAYER}
      name='player'
      feedback={feedback}
      onReport={onReport}
      testNamePrefix='pair'
    />,
  )
  return {
    commend: screen.queryByTestId('pair-commend') as HTMLButtonElement | null,
    report: screen.queryByTestId('pair-report') as HTMLButtonElement | null,
  }
}

describe('client/games/game-feedback-pair/GameFeedbackPair', () => {
  test('lets a candidate be commended or reported', () => {
    const feedback = makeFeedback({ candidates: [PLAYER] })
    const onReport = vi.fn()
    const { commend, report } = renderPair(feedback, onReport)

    expect(commend!.disabled).toBe(false)
    expect(commend!.getAttribute('aria-pressed')).toBe('false')
    expect(report!.disabled).toBe(false)
    expect(report!.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(commend!)
    expect(feedback.commend).toHaveBeenCalledWith(PLAYER, 'player')
    fireEvent.click(report!)
    expect(onReport).toHaveBeenCalledWith(PLAYER)
  })

  test('shows a given commend, with both segments disabled', () => {
    const { commend, report } = renderPair(makeFeedback({ givenFeedback: () => 'commend' }))
    expect(commend!.getAttribute('aria-pressed')).toBe('true')
    expect(commend!.disabled).toBe(true)
    expect(report!.getAttribute('aria-pressed')).toBe('false')
    expect(report!.disabled).toBe(true)
  })

  test('shows a given report, with both segments disabled', () => {
    const { commend, report } = renderPair(makeFeedback({ givenFeedback: () => 'report' }))
    expect(report!.getAttribute('aria-pressed')).toBe('true')
    expect(report!.disabled).toBe(true)
    expect(commend!.getAttribute('aria-pressed')).toBe('false')
    expect(commend!.disabled).toBe(true)
  })

  test('disables a blocked commend, leaving report available', () => {
    const { commend, report } = renderPair(
      makeFeedback({
        candidates: [PLAYER],
        commendAvailability: () => ({ kind: 'blocked', reason: 'limit' }),
      }),
    )
    expect(commend!.disabled).toBe(true)
    expect(report!.disabled).toBe(false)
  })

  test('renders nothing for a player who can get no feedback', () => {
    const feedback = makeFeedback()
    expect(hasGameFeedbackPair(feedback, PLAYER)).toBe(false)
    const { commend, report } = renderPair(feedback)
    expect(commend).toBeNull()
    expect(report).toBeNull()
  })
})
