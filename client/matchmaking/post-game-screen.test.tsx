import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import i18next from 'i18next'
import { LazyMotion } from 'motion/react'
import { StrictMode } from 'react'
import { initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { GameType } from '../../common/games/game-type'
import { GameClientResult, LocalGamePlayerResult } from '../../common/games/results'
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
import { getPostGamePlayerRatings, getPostGameStats } from './post-game-stats'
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
  statsRevealPlayed: false,
}

function local(result: GameClientResult, unitsProduced: number): LocalGamePlayerResult {
  return {
    result,
    race: 'p',
    apm: 150,
    stats: {
      unitsProduced,
      unitsKilled: 5,
      unitsLost: 7,
      mineralsGathered: 1000,
      gasGathered: 500,
      workerKills: 0,
      workerLosses: 0,
      apm: 150,
    },
  }
}

const TEAMMATE = makeSbUserId(3)
const OPPONENT_2 = makeSbUserId(4)

/** A 2v2 that was over for everyone when the user's game process reported. */
const TEAM_POST_GAME: PostGameState = {
  ...POST_GAME,
  gameType: GameType.TopVsBottom,
  matchmakingType: MatchmakingType.Match2v2,
  players: [
    { userId: SELF, name: 'self', race: 'p', teamId: 0, rating: 1500 },
    { userId: TEAMMATE, name: 'teammate', race: 't', teamId: 0 },
    { userId: OPPONENT, name: 'opponent', race: 'z', teamId: 1, rating: 1600 },
    { userId: OPPONENT_2, name: 'opponent 2', race: 'z', teamId: 1, rating: 1700 },
  ],
  localResult: {
    gameId: 'game',
    timeMs: 1000,
    playerColors: {},
    results: {
      [SELF]: local(GameClientResult.Victory, 10),
      [TEAMMATE]: local(GameClientResult.Victory, 11),
      [OPPONENT]: local(GameClientResult.Defeat, 12),
      [OPPONENT_2]: local(GameClientResult.Defeat, 13),
    },
  },
}

function statsFor(
  postGame: PostGameState,
  outcome: Parameters<typeof getPostGameStats>[0]['outcome'],
) {
  return getPostGameStats({
    postGame,
    outcome,
    storedStats: undefined,
    ratings: getPostGamePlayerRatings(postGame, undefined),
  })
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
    stats: { kind: 'none' },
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
    onStatsRevealPlayed: vi.fn(),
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

  test('the division bar shows fractional division bounds as whole points', () => {
    // Silver 1 tops out at a bonus-pool share, so its upper bound is fractional mid-season
    const change = { ...CHANGE, points: 2886, pointsChange: 24, changeDate: Date.UTC(2026, 0, 11) }
    const standing = getStandingChange(change, SEASON, [])
    const step = standing.steps[0]
    if (step.kind !== 'bar') {
      throw new Error('expected a division bar')
    }
    const high = step.high
    expect(Number.isInteger(high)).toBe(false)

    render(
      <LazyMotion features={domMax}>
        <PostGameStandingStrip
          standing={{ kind: 'changed', standing }}
          revealPlayed={true}
          onRevealPlayed={vi.fn()}
        />
      </LazyMotion>,
    )
    expect(screen.getByText(Math.round(high).toLocaleString('en-US'))).toBeTruthy()
    expect(screen.queryByText(high.toLocaleString('en-US'))).toBeNull()
  })

  test('a Champion sees their ladder rank, its move and their points total instead of a bar', () => {
    const change = { ...CHANGE, points: 12_048, pointsChange: 48, ratingChange: 21 }
    render(
      <LazyMotion features={domMax}>
        <PostGameStandingStrip
          standing={{
            kind: 'changed',
            standing: getStandingChange(change, SEASON, [], { before: 14, after: 12 }),
          }}
          revealPlayed={true}
          onRevealPlayed={vi.fn()}
        />
      </LazyMotion>,
    )
    expect(screen.getByText('Champion')).toBeTruthy()
    expect(screen.getByLabelText('12')).toBeTruthy()
    expect(screen.getByText('arrow_upward').parentElement!.textContent).toBe('arrow_upward2')
    expect(screen.getByText('12,048')).toBeTruthy()
    // The bar's scale would show the division's lowest points
    expect(screen.queryByText('12,000')).toBeNull()
  })

  test('without any numbers, shows no stat bars', () => {
    renderScreen()
    expect(screen.queryAllByRole('img', { name: /^Units produced/ })).toHaveLength(0)
  })

  test("compares a 1v1's players under their names", () => {
    const postGame: PostGameState = {
      ...POST_GAME,
      players: [
        { ...POST_GAME.players[0], rating: 1500 },
        { ...POST_GAME.players[1], rating: 1550 },
      ],
      localResult: {
        gameId: 'game',
        timeMs: 1000,
        playerColors: {},
        results: {
          [SELF]: local(GameClientResult.Victory, 10),
          [OPPONENT]: local(GameClientResult.Defeat, 20),
        },
      },
    }
    renderScreen({ postGame, stats: statsFor(postGame, 'victory') })
    expect(screen.getByRole('img', { name: 'Units produced: 10 to 20' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'APM: 150 to 150' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'MMR: 1,500 to 1,550' })).toBeTruthy()
  })

  test("compares a team game's sides, and hovering a player shows their own numbers", () => {
    renderScreen({ postGame: TEAM_POST_GAME, stats: statsFor(TEAM_POST_GAME, 'victory') })
    expect(screen.getByText('Team totals')).toBeTruthy()
    const bar = screen.getByRole('img', { name: 'Units produced: 21 to 25' })
    const ownNumber = within(bar).getByTestId('stat-bar-number-a')
    const otherNumber = within(bar).getByTestId('stat-bar-number-b')
    expect(ownNumber.textContent).toBe('21')

    const teammateRow = screen
      .getByText('teammate')
      .closest<HTMLElement>('[data-testid="post-game-player-row"]')!
    fireEvent.pointerEnter(teammateRow)
    expect(ownNumber.textContent).toBe('11')
    expect(otherNumber.textContent).toBe('25')
    // The teammate is in placement matches, so has no MMR of their own
    const mmrBar = screen.getByRole('img', { name: 'Average MMR: 1,500 to 1,650' })
    expect(within(mmrBar).getByTestId('stat-bar-number-a').textContent).toBe('—')

    fireEvent.pointerLeave(teammateRow)
    expect(ownNumber.textContent).toBe('21')
    expect(within(mmrBar).getByTestId('stat-bar-number-a').textContent).toBe('1,500')
  })

  test('a team game left early lists the own numbers and compares nothing', () => {
    const postGame: PostGameState = {
      ...TEAM_POST_GAME,
      localResult: {
        gameId: 'game',
        timeMs: 1000,
        playerColors: {},
        results: {
          [SELF]: local(GameClientResult.Defeat, 10),
          [TEAMMATE]: local(GameClientResult.Playing, 11),
          [OPPONENT]: local(GameClientResult.Playing, 12),
          [OPPONENT_2]: local(GameClientResult.Playing, 13),
        },
      },
    }
    renderScreen({
      postGame,
      outcome: 'inProgress',
      standing: { kind: 'pending', before: { division: MatchmakingDivision.Gold2 } },
      stats: statsFor(postGame, 'inProgress'),
    })
    const ownStats = screen.getByTestId('post-game-own-stats')
    expect(within(ownStats).getByText('Your stats')).toBeTruthy()
    expect(within(ownStats).getByText('Units lost')).toBeTruthy()
    expect(within(ownStats).getByText('10')).toBeTruthy()
    expect(screen.queryAllByRole('img', { name: /^Units produced/ })).toHaveLength(0)
    expect(screen.queryByText('Team totals')).toBeNull()
  })

  test('leaves out the MMR bar when a side has no rated player', () => {
    const postGame: PostGameState = {
      ...TEAM_POST_GAME,
      players: TEAM_POST_GAME.players.map(p => (p.teamId === 1 ? { ...p, rating: undefined } : p)),
    }
    renderScreen({ postGame, stats: statsFor(postGame, 'victory') })
    expect(screen.getByRole('img', { name: 'Average APM: 150 to 150' })).toBeTruthy()
    expect(screen.queryAllByRole('img', { name: /MMR/ })).toHaveLength(0)
  })

  test("a team game's own numbers show as a list whatever its outcome", () => {
    const postGame: PostGameState = {
      ...TEAM_POST_GAME,
      localResult: {
        gameId: 'game',
        timeMs: 1000,
        playerColors: {},
        results: { [SELF]: local(GameClientResult.Defeat, 10) },
      },
    }
    renderScreen({ postGame, outcome: 'defeat', stats: statsFor(postGame, 'defeat') })
    expect(screen.getByTestId('post-game-own-stats')).toBeTruthy()
    expect(screen.queryAllByRole('img', { name: /^Units produced/ })).toHaveLength(0)
  })

  describe('player colours', () => {
    const COLORS = {
      [SELF]: '#f40404',
      [TEAMMATE]: '#0c48cc',
      [OPPONENT]: '#2cb494',
      [OPPONENT_2]: '#88409c',
    }

    function withColors(playerColors: Record<string, string>): PostGameState {
      return { ...TEAM_POST_GAME, localResult: { ...TEAM_POST_GAME.localResult!, playerColors } }
    }

    function rowOf(name: string) {
      return screen
        .getAllByText(name)[0]
        .closest<HTMLElement>('[data-testid="post-game-player-row"]')!
    }

    test("shows each player's colour at the start of their row", () => {
      renderScreen({ postGame: withColors(COLORS) })
      const expected: Array<[string, string]> = [
        ['self', COLORS[SELF]],
        ['teammate', COLORS[TEAMMATE]],
        ['opponent', COLORS[OPPONENT]],
        ['opponent 2', COLORS[OPPONENT_2]],
      ]
      expected.forEach(([name, color]) => {
        const swatch = within(rowOf(name)).getByTestId('post-game-player-color')
        expect(swatch.style.getPropertyValue('--sb-player-color')).toBe(color)
        expect(swatch.getAttribute('aria-hidden')).toBe('true')
        expect(rowOf(name).firstElementChild).toBe(swatch)
      })
      expect(screen.getAllByTestId('post-game-player-color')).toHaveLength(4)
    })

    test('shows no swatch for a player without a colour', () => {
      renderScreen({ postGame: withColors({ [SELF]: COLORS[SELF] }) })
      expect(within(rowOf('self')).getByTestId('post-game-player-color')).toBeTruthy()
      expect(within(rowOf('opponent')).queryByTestId('post-game-player-color')).toBeNull()
      expect(screen.getAllByTestId('post-game-player-color')).toHaveLength(1)
    })

    test('shows no swatches when the game reported no colours', () => {
      renderScreen({ postGame: withColors({}) })
      expect(screen.queryByTestId('post-game-player-color')).toBeNull()
    })

    test('shows no swatches without a local result', () => {
      renderScreen({ postGame: { ...TEAM_POST_GAME, localResult: undefined } })
      expect(screen.queryByTestId('post-game-player-color')).toBeNull()
    })
  })
})
