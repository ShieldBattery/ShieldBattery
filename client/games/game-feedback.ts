import type { TFunction } from 'i18next'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ReadonlyDeep } from 'type-fest'
import { useMutation, useQuery } from 'urql'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { GAME_FEEDBACK_WINDOW_MS } from '../../common/games/game-feedback'
import { GameRecordJson } from '../../common/games/games'
import { SbUserId } from '../../common/users/sb-user-id'
import { useSelfUser } from '../auth/auth-utils'
import { graphql } from '../gql'
import { GameFeedbackKind } from '../gql/graphql'
import { useCurrentMinuteMs } from '../react/date-hooks'
import { useSnackbarController } from '../snackbars/snackbar-overlay'

const GameFeedbackQuery = graphql(/* GraphQL */ `
  query GameFeedback($gameId: UUID!) {
    gameFeedback(gameId: $gameId) {
      id
      closesAt
      given {
        userId
        kind
      }
      commendsRemaining
      commendsAvailableAt
      recentCommends {
        userId
        availableAt
      }
    }
  }
`)

const CommendPlayerMutation = graphql(/* GraphQL */ `
  mutation CommendPlayer($gameId: UUID!, $userId: SbUserId!) {
    commendPlayer(gameId: $gameId, userId: $userId) {
      feedback {
        id
        closesAt
        given {
          userId
          kind
        }
        commendsRemaining
        commendsAvailableAt
        recentCommends {
          userId
          availableAt
        }
      }
      commendedUser {
        id
        commendCount
      }
    }
  }
`)

/** Whether the current user can commend a particular player right now. */
export type CommendAvailability =
  | { kind: 'available' }
  /** Commended within the last day (in any game), or the daily limit was reached. */
  | { kind: 'blocked'; reason: 'recent' | 'limit'; until?: Date }

/**
 * Works out whether the current user can commend `userId` at `now`, given when their cooldown on
 * each recently commended player ends (`recentUntil`), how many commends they have left, and when
 * the next one frees up (`limitUntil`). When both limits apply, the one that lifts later is named,
 * since that's when commending actually becomes possible again.
 */
export function getCommendAvailability(
  userId: SbUserId,
  {
    now,
    recentUntil,
    commendsRemaining,
    limitUntil,
  }: {
    now: number
    recentUntil: ReadonlyMap<SbUserId, number>
    commendsRemaining: number
    limitUntil: number | undefined
  },
): CommendAvailability {
  const recent = recentUntil.get(userId)
  const isRecent = recent !== undefined && recent > now
  const isLimited = commendsRemaining <= 0
  if (isRecent && (!isLimited || limitUntil === undefined || recent >= limitUntil)) {
    return { kind: 'blocked', reason: 'recent', until: new Date(recent) }
  }
  if (isLimited) {
    return {
      kind: 'blocked',
      reason: 'limit',
      until: limitUntil !== undefined ? new Date(limitUntil) : undefined,
    }
  }
  return { kind: 'available' }
}

/**
 * The explanation for a commend that isn't available right now, naming when it will be.
 * `timeFormat` is the caller's `useFormat(shortTimestamp)`, so the time is in the app's language.
 */
export function commendBlockedText(
  availability: CommendAvailability,
  name: string,
  t: TFunction,
  timeFormat: Intl.DateTimeFormat,
) {
  if (availability.kind !== 'blocked') {
    return undefined
  }
  const time = availability.until ? timeFormat.format(availability.until) : undefined
  if (availability.reason === 'recent') {
    return time
      ? t('gameCommend.blocked.recent', {
          defaultValue: 'You commended {{user}} in the last 24 hours. Try again at {{time}}.',
          user: name,
          time,
        })
      : t('gameCommend.blocked.recentNoTime', {
          defaultValue: 'You commended {{user}} in the last 24 hours.',
          user: name,
        })
  }
  return time
    ? t('gameCommend.blocked.limit', {
        defaultValue: 'Daily commend limit reached. Try again at {{time}}.',
        time,
      })
    : t('gameCommend.blocked.limitNoTime', 'Daily commend limit reached.')
}

/**
 * Whether a game could still be taking commends and reports at `now`, going only by what its record
 * says: it has to have finished with results (not been canceled) and still be inside the feedback
 * window. The server has the final say on a game that passes; one that fails is certainly closed,
 * so there is nothing to ask the server about.
 */
export function gameFeedbackMayBeOpen(
  game: ReadonlyDeep<Pick<GameRecordJson, 'startTime' | 'gameLength' | 'results' | 'canceledAt'>>,
  now: number,
): boolean {
  // A game's length is recorded together with its results, and the window is measured from its end
  if (!game.results || game.canceledAt || game.gameLength === null) {
    return false
  }
  return now < game.startTime + game.gameLength + GAME_FEEDBACK_WINDOW_MS
}

export interface GameFeedbackState {
  /**
   * The players the current user can still commend or report in this game: those passed in that
   * haven't been commended or reported yet, while the game's feedback window is open. Empty when
   * the window is closed, the game has no results, or the current user didn't play in it.
   */
  candidates: ReadonlyArray<SbUserId>
  commendAvailability: (userId: SbUserId) => CommendAvailability
  /**
   * The feedback the current user has given `userId` in this game, if any. A commend counts from
   * the moment it's submitted.
   */
  givenFeedback: (userId: SbUserId) => GivenGameFeedback | undefined
  /** Commends `userId` right away (optimistically) and shows a snackbar either way. */
  commend: (userId: SbUserId, name: string) => void
}

/** Feedback the current user gave another player in a game. */
export type GivenGameFeedback = 'commend' | 'report'

/**
 * The current user's commend/report state for a game, for the players in `otherPlayerIds` (the
 * other humans in it). Pass `enabled: false` when the current user can't have any (e.g. they
 * didn't play), so no query is made.
 */
export function useGameFeedback(
  gameId: string,
  otherPlayerIds: ReadonlyArray<SbUserId>,
  enabled: boolean,
): GameFeedbackState {
  const { t } = useTranslation()
  const snackbarController = useSnackbarController()
  const [{ data }, reexecuteQuery] = useQuery({
    query: GameFeedbackQuery,
    variables: { gameId },
    pause: !enabled,
    context: { suspense: false },
  })
  const [, commendPlayer] = useMutation(CommendPlayerMutation)
  const feedback = enabled && data?.gameFeedback?.id === gameId ? data.gameFeedback : undefined

  // Keep submitted commends scoped to their game, including across navigation. Retain successes
  // so out-of-order server snapshots can't restore their actions; only unconfirmed submissions
  // reduce the server's remaining allowance. Failed requests remove only their own game's entry.
  const [submittedCommendsByGame, setSubmittedCommendsByGame] = useState<
    ReadonlyMap<string, ReadonlySet<SbUserId>>
  >(new Map())
  const submittedCommends = submittedCommendsByGame.get(gameId) ?? new Set<SbUserId>()
  const [now, setNow] = useState(() => Date.now())

  const closesAt = feedback?.closesAt ? Date.parse(feedback.closesAt) : undefined
  const recentUntil = new Map<SbUserId, number>()
  for (const r of feedback?.recentCommends ?? []) {
    recentUntil.set(r.userId, Date.parse(r.availableAt))
  }
  const limitUntil = feedback?.commendsAvailableAt
    ? Date.parse(feedback.commendsAvailableAt)
    : undefined

  // Wake up at the next moment something here changes on its own (the window closing, a cooldown or
  // the daily limit lifting) and refetch, since the server's view is the one that counts.
  const nextChange = [closesAt, limitUntil, ...recentUntil.values()]
    .filter((time): time is number => time !== undefined && time > now)
    .reduce<number | undefined>(
      (min, time) => (min === undefined || time < min ? time : min),
      undefined,
    )
  useEffect(() => {
    if (nextChange === undefined) {
      return undefined
    }
    const timeout = setTimeout(
      () => {
        setNow(Date.now())
        reexecuteQuery({ requestPolicy: 'network-only' })
      },
      // A little past the boundary, so the server agrees it has passed
      nextChange - Date.now() + 1000,
    )
    return () => clearTimeout(timeout)
  }, [nextChange, reexecuteQuery])

  const given = new Map<SbUserId, GivenGameFeedback>()
  for (const g of feedback?.given ?? []) {
    given.set(g.userId, g.kind === GameFeedbackKind.Commend ? 'commend' : 'report')
  }
  for (const id of submittedCommends) {
    given.set(id, 'commend')
  }
  const isOpen = closesAt !== undefined && now < closesAt
  const candidates = isOpen ? otherPlayerIds.filter(id => !given.has(id)) : []

  const serverCommendedIds = new Set(
    (feedback?.given ?? []).filter(g => g.kind === GameFeedbackKind.Commend).map(g => g.userId),
  )
  const unconfirmedCount = [...submittedCommends].filter(id => !serverCommendedIds.has(id)).length
  const commendsRemaining = (feedback?.commendsRemaining ?? 0) - unconfirmedCount

  const commendAvailability = (userId: SbUserId): CommendAvailability =>
    getCommendAvailability(userId, { now, recentUntil, commendsRemaining, limitUntil })

  const commend = (userId: SbUserId, name: string) => {
    if (!candidates.includes(userId) || commendAvailability(userId).kind !== 'available') {
      return
    }

    setSubmittedCommendsByGame(prev =>
      new Map(prev).set(gameId, new Set(prev.get(gameId)).add(userId)),
    )
    snackbarController.showSnackbar(
      t('gameCommend.sent', { defaultValue: 'You commended {{user}}.', user: name }),
    )

    commendPlayer({ gameId, userId })
      .then(result => {
        if (!result.error) {
          return
        }

        setSubmittedCommendsByGame(prev => {
          const pending = prev.get(gameId)
          if (!pending?.has(userId)) {
            return prev
          }

          const remaining = new Set(pending)
          remaining.delete(userId)
          const next = new Map(prev)
          if (remaining.size) {
            next.set(gameId, remaining)
          } else {
            next.delete(gameId)
          }
          return next
        })
        // Whatever went wrong, the server's current view is the one to show
        reexecuteQuery({ requestPolicy: 'network-only' })

        const code = result.error.graphQLErrors?.[0]?.extensions?.code
        let message: string
        switch (code) {
          case 'FEEDBACK_CLOSED':
            message = t(
              'gameCommend.errors.closed',
              'Commends and reports for this game are closed.',
            )
            break
          case 'ALREADY_COMMENDED':
            message = t(
              'gameCommend.errors.alreadyCommended',
              "You've already commended this player for this game.",
            )
            break
          case 'ALREADY_REPORTED':
            message = t(
              'gameCommend.errors.alreadyReported',
              "You've already reported this player for this game.",
            )
            break
          case 'COMMENDED_RECENTLY':
            message = t('gameCommend.errors.commendedRecently', {
              defaultValue: 'You already commended {{user}} in the last 24 hours.',
              user: name,
            })
            break
          case 'RATE_LIMITED':
            message = t(
              'gameCommend.errors.rateLimited',
              "You've reached today's limit of 10 commends.",
            )
            break
          default:
            message = t('gameCommend.errors.generic', {
              defaultValue: "Your commend for {{user}} didn't go through. Please try again.",
              user: name,
            })
        }
        snackbarController.showSnackbar(message)
      })
      .catch(swallowNonBuiltins)
  }

  const givenFeedback = (userId: SbUserId) => given.get(userId)

  return { candidates, commendAvailability, givenFeedback, commend }
}

/**
 * The current user's commend/report state for a game, toward the other human players in it. Only a
 * game they played in that could still be taking feedback (see `gameFeedbackMayBeOpen`) is asked
 * about, so this is cheap to use for games that finished long ago. `game` can be `undefined` while
 * the record is still loading.
 */
export function useGameRecordFeedback(
  gameId: string,
  game: ReadonlyDeep<GameRecordJson> | undefined,
): GameFeedbackState {
  const selfUser = useSelfUser()
  // The start of the current minute is never later than the real time, so a game is only ever
  // treated as closed here once it really is.
  const now = useCurrentMinuteMs()

  const humanPlayers = game?.config.teams.flat().filter(p => !p.isComputer) ?? []
  const selfIsParticipant = !!selfUser && humanPlayers.some(p => p.id === selfUser.id)
  const otherPlayerIds = humanPlayers.filter(p => p.id !== selfUser?.id).map(p => p.id)

  return useGameFeedback(
    gameId,
    otherPlayerIds,
    !!game && selfIsParticipant && gameFeedbackMayBeOpen(game, now),
  )
}
