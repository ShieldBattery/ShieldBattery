import { nanoid } from 'nanoid'
import {
  BestOfHostResult,
  BestOfSideIndex,
  getBestOfDecidedOutcome,
  getBestOfEndedOutcome,
  isBestOfAddedResult,
  LobbyBestOfGameJson,
  LobbyBestOfJson,
  LobbyBestOfLaunchedGameJson,
} from '../../../common/lobbies/lobby-best-of'
import { LobbyBestOfCorrection } from '../../../common/lobbies/lobby-network'
import { ReduxAction } from '../../action-types'

/** A mock series after a change, and the actions that tell the page's store about it. */
export interface MockBestOfChange {
  bestOf: LobbyBestOfJson
  actions: ReduxAction[]
}

/**
 * Applies a change to a running mock series' results or format the way the server does: the
 * series ends once its results decide it, which stops counting its games still waiting for their
 * results, a correction is announced as one, and the end is announced after it.
 */
export function applyMockBestOfChange(
  changed: LobbyBestOfJson,
  correction?: LobbyBestOfCorrection,
): MockBestOfChange {
  const outcome = getBestOfDecidedOutcome(changed)
  const bestOf: LobbyBestOfJson = outcome
    ? { ...changed, games: stopCountingPendingGames(changed.games), outcome }
    : changed

  const actions: ReduxAction[] = []
  if (correction) {
    actions.push({
      type: '@lobbies/updateBestOfCorrected',
      payload: { type: 'bestOfCorrected', bestOf, correction },
    })
  }
  if (outcome) {
    actions.push({ type: '@lobbies/updateBestOfEnded', payload: { type: 'bestOfEnded', bestOf } })
  } else if (!correction) {
    actions.push({
      type: '@lobbies/updateBestOfUpdated',
      payload: { type: 'bestOfUpdated', bestOf },
    })
  }
  return { bestOf, actions }
}

/** A mock series' games with the ones still waiting for their results no longer counted. */
function stopCountingPendingGames(
  games: ReadonlyArray<LobbyBestOfGameJson>,
): LobbyBestOfGameJson[] {
  return games.map((game): LobbyBestOfGameJson =>
    !isBestOfAddedResult(game) && game.status === 'pending'
      ? { gameId: game.gameId, players: game.players, status: 'notCounted' }
      : game,
  )
}

/** Sets the result of one of a mock series' games, as the host's correction does. */
export function mockSetBestOfGameResult(
  bestOf: LobbyBestOfJson,
  gameId: string,
  result: BestOfHostResult,
): MockBestOfChange {
  const existing = bestOf.games.find(
    (game): game is LobbyBestOfLaunchedGameJson =>
      !isBestOfAddedResult(game) && game.gameId === gameId,
  )
  const players = existing?.players ?? [[], []]
  const set: LobbyBestOfGameJson =
    result.status === 'won'
      ? { gameId, players, status: 'won', winner: result.winner, setByHost: true }
      : { gameId, players, status: 'notCounted' }
  return applyMockBestOfChange(
    {
      ...bestOf,
      games: bestOf.games.map(game =>
        !isBestOfAddedResult(game) && game.gameId === gameId ? set : game,
      ),
    },
    { kind: 'gameResult', gameId, result },
  )
}

/** Adds a win with no game behind it to a mock series, as the host's correction does. */
export function mockAddBestOfResult(
  bestOf: LobbyBestOfJson,
  winner: BestOfSideIndex,
): MockBestOfChange {
  return applyMockBestOfChange(
    { ...bestOf, games: [...bestOf.games, { resultId: nanoid(), status: 'won', winner }] },
    { kind: 'resultAdded', winner },
  )
}

/**
 * Removes a win the host added to a mock series, as their correction does. Returns `undefined`
 * when the series has no such result.
 */
export function mockRemoveBestOfResult(
  bestOf: LobbyBestOfJson,
  resultId: string,
): MockBestOfChange | undefined {
  const removed = bestOf.games.find(game => isBestOfAddedResult(game) && game.resultId === resultId)
  if (!removed || !isBestOfAddedResult(removed)) {
    return undefined
  }
  return applyMockBestOfChange(
    { ...bestOf, games: bestOf.games.filter(game => game !== removed) },
    { kind: 'resultRemoved', winner: removed.winner },
  )
}

/**
 * Applies a running mock series' saved length and play-all setting, alongside whatever else the
 * save changed (already applied to `updated`), the way the server does: a format change is a
 * correction, and anything else is a plain update.
 */
export function mockUpdateBestOfFormat(
  previous: LobbyBestOfJson,
  updated: LobbyBestOfJson,
  { length, playAll }: { length?: number | null; playAll?: boolean },
): MockBestOfChange {
  const newLength = length === undefined ? (previous.length ?? null) : length
  const newPlayAll = newLength !== null && (playAll ?? !!previous.playAll)
  const { length: _length, playAll: _playAll, ...rest } = updated
  const changed: LobbyBestOfJson = {
    ...rest,
    ...(newLength !== null ? { length: newLength } : {}),
    ...(newPlayAll ? { playAll: true } : {}),
  }
  const formatChanged = newLength !== (previous.length ?? null) || newPlayAll !== !!previous.playAll
  return applyMockBestOfChange(
    changed,
    formatChanged ? { kind: 'format', length: newLength, playAll: newPlayAll } : undefined,
  )
}

/**
 * Ends a running mock series the way the server does: its games still waiting for their results no
 * longer count, and it gets the outcome `getBestOfEndedOutcome` gives.
 */
export function mockEndBestOf(bestOf: LobbyBestOfJson): LobbyBestOfJson {
  const games = stopCountingPendingGames(bestOf.games)
  return { ...bestOf, games, outcome: getBestOfEndedOutcome({ ...bestOf, games }) }
}
