import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import i18next from 'i18next'
import { LazyMotion } from 'motion/react'
import { StrictMode } from 'react'
import { initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { GameType } from '../../common/games/game-type'
import {
  makeSeasonId,
  MatchmakingDivision,
  MatchmakingSeasonJson,
  MatchmakingType,
  PublicMatchmakingRatingChangeJson,
} from '../../common/matchmaking'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { audioManager, AvailableSound } from '../audio/audio-manager'
import { GameFeedbackState } from '../games/game-feedback'
import { domMax } from '../motion-features'
import { PostGameState } from './post-game-atoms'
import { PostGameScreen, PostGameScreenProps } from './post-game-screen'
import { PostGameStandingStrip } from './post-game-standing'
import { getStandingChange } from './post-game-view'

vi.mock('../audio/audio-manager', () => ({
  audioManager: { playSound: vi.fn(), playFadeableSound: vi.fn() },
  AvailableSound: { PointReveal: 'pointReveal', RankUp: 'rankUp', ScoreCount: 'scoreCount' },
}))

beforeAll(async () => {
  await i18next
    .use(initReactI18next)
    .init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } })
})

const SELF = makeSbUserId(1)
const OPPONENT = makeSbUserId(2)

const POST_GAME: PostGameState = {
  gameId: 'game',
  gameType: GameType.OneVsOne,
  matchmakingType: MatchmakingType.Match1v1,
  mapName: 'Fighting Spirit',
  selfId: SELF,
  players: [
    { userId: SELF, name: 'self', race: 'p', teamId: 0, division: MatchmakingDivision.Gold2 },
    { userId: OPPONENT, name: 'opponent', race: 'z', teamId: 0 },
  ],
  exitedNormally: true,
  revealPlayed: false,
}

const SEASON: MatchmakingSeasonJson = {
  id: makeSeasonId(1),
  name: 'Season',
  startDate: Date.UTC(2026, 0, 1),
  resetMmr: false,
  divisionTableVersion: 2,
}

const CHANGE: PublicMatchmakingRatingChangeJson = {
  userId: SELF,
  matchmakingType: MatchmakingType.Match1v1,
  gameId: 'game',
  changeDate: Date.UTC(2026, 0, 1),
  outcome: 'win',
  rating: 1500,
  ratingChange: 14,
  points: 1024,
  pointsChange: 24,
  bonusUsed: 0,
  bonusUsedChange: 0,
  lifetimeGames: 20,
}

const NO_FEEDBACK: GameFeedbackState = {
  candidates: [],
  commendAvailability: () => ({ kind: 'available' }),
  givenFeedback: () => undefined,
  commend: () => {},
}

function renderScreen(props: Partial<PostGameScreenProps> = {}) {
  const allProps: PostGameScreenProps = {
    postGame: POST_GAME,
    outcome: 'victory',
    standing: { kind: 'confirming', before: { division: MatchmakingDivision.Gold2 } },
    canRequestReview: false,
    isRequestingReview: false,
    hasReplay: false,
    feedback: NO_FEEDBACK,
    searchStatus: { kind: 'idle' },
    searchCaption: '1v1 · 2v2',
    onClose: vi.fn(),
    onSearchAgain: vi.fn(),
    onCancelSearch: vi.fn(),
    onReadyUp: vi.fn(),
    onWatchReplay: vi.fn(),
    onFullDetails: vi.fn(),
    onReport: vi.fn(),
    onRequestReview: vi.fn(),
    onReportBug: vi.fn(),
    onRevealPlayed: vi.fn(),
    ...props,
  }
  const result = render(
    <LazyMotion features={domMax}>
      <PostGameScreen {...allProps} />
    </LazyMotion>,
  )
  return {
    ...result,
    props: allProps,
    rerender: (next: Partial<PostGameScreenProps>) =>
      result.rerender(
        <LazyMotion features={domMax}>
          <PostGameScreen {...allProps} {...next} />
        </LazyMotion>,
      ),
  }
}

describe('client/matchmaking/post-game-screen/PostGameScreen', () => {
  test('shows the outcome and the standing waiting on the result', () => {
    renderScreen()
    expect(screen.getByText('Victory')).toBeTruthy()
    expect(screen.getByText('Confirming result…')).toBeTruthy()
  })

  test('Search again stays on the screen and is replaced by the search status', () => {
    const { props, rerender } = renderScreen()
    expect(screen.getByText('1v1 · 2v2')).toBeTruthy()

    fireEvent.click(screen.getByTestId('post-game-search-again'))
    expect(props.onSearchAgain).toHaveBeenCalledTimes(1)
    expect(props.onClose).not.toHaveBeenCalled()

    rerender({ searchStatus: { kind: 'searching' } })
    expect(screen.queryByTestId('post-game-search-again')).toBeNull()
    expect(screen.getByText('1v1 · 2v2').getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByTestId('post-game-search-status')).toBeTruthy()

    fireEvent.click(screen.getByText('Cancel'))
    expect(props.onCancelSearch).toHaveBeenCalledTimes(1)
  })

  test('a found match offers to ready up in place of the search status', () => {
    const { props } = renderScreen({ searchStatus: { kind: 'found', accepted: false } })
    fireEvent.click(screen.getByText('Ready up'))
    expect(props.onReadyUp).toHaveBeenCalledTimes(1)
  })

  test('watching the replay waits for the replay to be saved', () => {
    const { rerender } = renderScreen()
    expect(screen.getByText('Saving replay…').closest('button')?.disabled).toBe(true)

    rerender({ hasReplay: true })
    expect(screen.getByText('Watch replay').closest('button')?.disabled).toBe(false)
  })

  test('a game process that exited unexpectedly shows no replay button until a replay is known', () => {
    const crashed = { ...POST_GAME, exitedNormally: false }
    const { rerender } = renderScreen({ postGame: crashed })
    expect(screen.queryByText('Watch replay')).toBeNull()
    expect(screen.queryByText('Saving replay…')).toBeNull()

    rerender({ postGame: crashed, hasReplay: true })
    expect(screen.getByText('Watch replay').closest('button')?.disabled).toBe(false)
  })

  test('a game left early shows the time the user left and a pending standing', () => {
    renderScreen({
      outcome: 'inProgress',
      standing: { kind: 'pending', before: { division: MatchmakingDivision.Gold2 } },
      gameLengthMs: (9 * 60 + 48) * 1000,
    })
    expect(screen.getByText('In progress')).toBeTruthy()
    expect(screen.getByText('Left at 09:48')).toBeTruthy()
    expect(screen.getByText('Pending')).toBeTruthy()
  })

  test('a game with no result offers to report a bug and leaves out the replay', () => {
    const { props } = renderScreen({ outcome: 'noResult', standing: { kind: 'none' } })
    expect(screen.getByText('No result')).toBeTruthy()
    expect(screen.queryByText("You'll be notified if a result comes in.")).toBeNull()
    expect(screen.queryByText('Saving replay…')).toBeNull()
    fireEvent.click(screen.getByText('Report a bug'))
    expect(props.onReportBug).toHaveBeenCalledTimes(1)
  })

  test('a disputed game shows its notice and the review request', () => {
    const { props } = renderScreen({
      outcome: 'disputed',
      standing: { kind: 'disputed' },
      disputeNotice: 'The results disagreed.',
      canRequestReview: true,
    })
    expect(screen.getByText('Disputed')).toBeTruthy()
    expect(screen.getByText('The results disagreed.')).toBeTruthy()
    fireEvent.click(screen.getByText('Request review'))
    expect(props.onRequestReview).toHaveBeenCalledTimes(1)
  })

  test('the commend/report pair shows for players that can get feedback, and colors the given one', () => {
    const commend = vi.fn()
    const { props, rerender } = renderScreen({
      feedback: { ...NO_FEEDBACK, candidates: [OPPONENT], commend },
    })
    expect(screen.getAllByTestId('post-game-commend')).toHaveLength(1)

    fireEvent.click(screen.getByTestId('post-game-commend'))
    expect(commend).toHaveBeenCalledWith(OPPONENT, 'opponent')
    fireEvent.click(screen.getByTestId('post-game-report'))
    expect(props.onReport).toHaveBeenCalledWith(OPPONENT)

    rerender({
      feedback: { ...NO_FEEDBACK, givenFeedback: id => (id === OPPONENT ? 'commend' : undefined) },
    })
    const commendButton = screen.getByTestId('post-game-commend') as HTMLButtonElement
    expect(commendButton.getAttribute('aria-pressed')).toBe('true')
    expect(commendButton.disabled).toBe(true)
    expect((screen.getByTestId('post-game-report') as HTMLButtonElement).disabled).toBe(true)
  })

  test('closing and full details call through', () => {
    const { props } = renderScreen()
    fireEvent.click(screen.getByTestId('post-game-close'))
    fireEvent.click(screen.getByTestId('post-game-full-details'))
    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(props.onFullDetails).toHaveBeenCalledTimes(1)
  })

  test('a reveal that already played shows the final standing straight away', () => {
    const onRevealPlayed = vi.fn()
    renderScreen({
      postGame: { ...POST_GAME, revealPlayed: true },
      onRevealPlayed,
      standing: { kind: 'changed', standing: getStandingChange(CHANGE, SEASON, []) },
    })
    expect(screen.getByText('+24')).toBeTruthy()
    expect(screen.getByText('points')).toBeTruthy()
    expect(screen.getByText('+14')).toBeTruthy()
    expect(onRevealPlayed).toHaveBeenCalled()
  })

  test('the reveal starts once, however often the standing is rebuilt', async () => {
    vi.mocked(audioManager.playSound).mockClear()
    const { rerender } = renderScreen({
      standing: { kind: 'changed', standing: getStandingChange(CHANGE, SEASON, []) },
    })
    await act(async () => {})
    expect(audioManager.playSound).toHaveBeenCalledTimes(1)
    expect(audioManager.playSound).toHaveBeenCalledWith(AvailableSound.PointReveal)

    // What the screen gets once the reveal has been recorded as played, the game record has
    // updated and the viewer's standing has arrived: equal values, all new objects
    for (let i = 0; i < 3; i++) {
      rerender({
        postGame: { ...POST_GAME, revealPlayed: true },
        onRevealPlayed: vi.fn(),
        standing: {
          kind: 'changed',
          standing: getStandingChange({ ...CHANGE }, { ...SEASON }, []),
        },
      })
    }
    expect(audioManager.playSound).toHaveBeenCalledTimes(1)
  })

  test('the reveal plays its sound once under StrictMode', async () => {
    vi.mocked(audioManager.playSound).mockClear()
    render(
      <StrictMode>
        <LazyMotion features={domMax}>
          <PostGameStandingStrip
            standing={{
              kind: 'changed',
              standing: getStandingChange(CHANGE, SEASON, []),
            }}
            revealPlayed={false}
            onRevealPlayed={vi.fn()}
          />
        </LazyMotion>
      </StrictMode>,
    )
    await act(async () => {})
    expect(audioManager.playSound).toHaveBeenCalledTimes(1)
    expect(audioManager.playSound).toHaveBeenCalledWith(AvailableSound.PointReveal)
  })

  test('the reveal waits for the window to be visible', async () => {
    vi.mocked(audioManager.playSound).mockClear()
    const setVisibility = (state: 'hidden' | 'visible') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
      Object.defineProperty(document, 'hidden', { configurable: true, value: state === 'hidden' })
    }
    setVisibility('hidden')
    try {
      const onRevealPlayed = vi.fn()
      renderScreen({
        onRevealPlayed,
        standing: { kind: 'changed', standing: getStandingChange(CHANGE, SEASON, []) },
      })
      expect(audioManager.playSound).not.toHaveBeenCalled()
      expect(onRevealPlayed).not.toHaveBeenCalled()

      setVisibility('visible')
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(audioManager.playSound).toHaveBeenCalledTimes(1)
      expect(audioManager.playSound).toHaveBeenCalledWith(AvailableSound.PointReveal)
      expect(onRevealPlayed).toHaveBeenCalled()
    } finally {
      setVisibility('visible')
    }
  })

  test('a reveal stopped before its numbers finish plays again to the end', async () => {
    // StrictMode stops the reveal's first run straight away and starts it again
    render(
      <StrictMode>
        <LazyMotion features={domMax}>
          <PostGameStandingStrip
            standing={{
              kind: 'changed',
              standing: getStandingChange(
                { ...CHANGE, pointsChange: 0, ratingChange: -15, bonusUsedChange: 14 },
                SEASON,
                [],
              ),
            }}
            revealPlayed={false}
            onRevealPlayed={vi.fn()}
          />
        </LazyMotion>
      </StrictMode>,
    )
    await waitFor(() => expect(screen.getByText('-15')).toBeTruthy(), { timeout: 3000 })
  })
})
