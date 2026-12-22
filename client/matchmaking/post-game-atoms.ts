import { atom, useAtomValue } from 'jotai'
import { useHistoryState } from 'wouter/use-browser-location'
import { GamePlayerRank } from '../../common/games/game-launch-config'
import { ReportedGameStatus } from '../../common/games/game-status'
import { GameType } from '../../common/games/game-type'
import { ViewerGameStanding } from '../../common/games/games'
import { SlotType } from '../../common/lobbies/slot'
import { MatchmakingDivision, MatchmakingType } from '../../common/matchmaking'
import { RaceChar } from '../../common/races'
import { SbUserId } from '../../common/users/sb-user-id'
import {
  LocalGameResult,
  localGameResultAtom,
  participatingGameAtom,
  PreGameStanding,
} from '../games/game-atoms'
import { JotaiStore } from '../jotai-store'
import { pushCurrentWithState, replaceCurrentWithState } from '../navigation/routing'

/**
 * The division to show for a player's rank. A rank without a rating means the player is still in
 * placement matches, so they show as unrated.
 */
function getDisplayDivision(rank: GamePlayerRank | undefined): MatchmakingDivision | undefined {
  if (!rank) {
    return undefined
  }
  return rank.rating === undefined ? MatchmakingDivision.Unrated : rank.division
}

/** A human player in the game a post-game screen is for. */
export interface PostGamePlayer {
  userId: SbUserId
  name: string
  /** The race the player chose for the game (which may be random). */
  race: RaceChar
  teamId: number
  /**
   * The player's division in the match's mode going into the game, if known. `Unrated` while they
   * were still in placement matches (their rank has no rating), even though the ladder already
   * gives them a division; not set when the game has no rank for them.
   */
  division?: MatchmakingDivision
  /**
   * The player's MMR in the match's mode going into the game, if known. Not set while they were in
   * placement matches.
   */
  rating?: number
}

/**
 * What the post-game screen knows about the matchmaking game the user last left. The game's record
 * and rating changes from the server live in the games store, keyed by `gameId`.
 */
export interface PostGameState {
  gameId: string
  gameType: GameType
  matchmakingType: MatchmakingType
  mapName: string
  mapImageUrl?: string
  selfId: SbUserId
  players: ReadonlyArray<PostGamePlayer>
  /** The user's standing in the match's mode going into the game, if it was known then. */
  preGameStanding?: PreGameStanding
  /**
   * Whether the game process exited normally (`finished`) rather than going away unexpectedly
   * (`unknown`, e.g. a crash). Only a normal exit leaves a replay still to be saved.
   */
  exitedNormally: boolean
  /** What the game process reported about how the game ended, if it reported anything. */
  localResult?: LocalGameResult
  /** The user's league changes and the game's season, once the game has results. */
  viewerStanding?: ViewerGameStanding
  /**
   * Whether the standing's reveal has played. The reveal plays once per game, so a screen reopened
   * through history shows the final values straight away.
   */
  revealPlayed: boolean
  /**
   * Whether the stat bars have filled. They fill once per game, so a screen reopened through
   * history shows them filled straight away.
   */
  statsRevealPlayed: boolean
}

/**
 * The post-game screen of the matchmaking game the user last left. It stays until the next game
 * starts, whether or not the screen is currently shown (closing it only moves back in history, so
 * moving forward again shows it).
 */
export const postGameAtom = atom<PostGameState | undefined>(undefined)

const POST_GAME_HISTORY_STATE_PREFIX = 'POST_GAME:'

/** The `history.state` of the history entry that shows the post-game screen for `gameId`. */
export function postGameHistoryState(gameId: string): string {
  return POST_GAME_HISTORY_STATE_PREFIX + gameId
}

/** Returns whether the post-game screen is currently shown. */
export function useIsPostGameScreenOpen(): boolean {
  const postGame = useAtomValue(postGameAtom)
  const historyState = useHistoryState()
  return !!postGame && historyState === postGameHistoryState(postGame.gameId)
}

/**
 * Opens the post-game screen when a matchmaking game the user played exits, i.e. on the first
 * `finished` or `unknown` status for a game that reached `playing`. Replays, games that never got
 * to play, lobby games and games the screen has already opened for are ignored. Returns whether the
 * screen was opened.
 */
export function maybeOpenPostGameScreen(
  store: JotaiStore,
  status: Readonly<Pick<ReportedGameStatus, 'id' | 'state' | 'isReplay'>>,
  selfId: SbUserId | undefined,
): boolean {
  if (status.isReplay || (status.state !== 'finished' && status.state !== 'unknown')) {
    return false
  }

  const game = store.get(participatingGameAtom)
  if (
    selfId === undefined ||
    !game ||
    game.gameId !== status.id ||
    game.matchmakingType === undefined ||
    game.playingSince === undefined ||
    store.get(postGameAtom)?.gameId === status.id
  ) {
    return false
  }

  const ranks = new Map(game.ranks?.map(r => [r.userId, r]))
  const players: PostGamePlayer[] = []
  for (const slot of game.slots) {
    if (slot.type !== SlotType.Human || slot.userId === undefined) {
      continue
    }
    players.push({
      userId: slot.userId,
      name: game.userNames?.get(slot.userId) ?? '',
      race: slot.race ?? 'r',
      teamId: slot.teamId ?? 0,
      division: getDisplayDivision(ranks.get(slot.userId)),
      rating: ranks.get(slot.userId)?.rating,
    })
  }

  const localResult = store.get(localGameResultAtom)
  store.set(postGameAtom, {
    gameId: game.gameId,
    gameType: game.gameType,
    matchmakingType: game.matchmakingType,
    mapName: game.mapName,
    mapImageUrl: game.mapImageUrl,
    selfId,
    players,
    preGameStanding: game.preGameStanding,
    exitedNormally: status.state === 'finished',
    localResult: localResult?.gameId === game.gameId ? localResult : undefined,
    revealPlayed: false,
    statsRevealPlayed: false,
  })
  // An entry left over from an earlier game's screen would only show nothing, so it gets reused
  // rather than left in history
  if (
    typeof history.state === 'string' &&
    history.state.startsWith(POST_GAME_HISTORY_STATE_PREFIX)
  ) {
    replaceCurrentWithState(postGameHistoryState(game.gameId))
  } else {
    pushCurrentWithState(postGameHistoryState(game.gameId))
  }

  return true
}

/**
 * Drops the post-game screen once another game reaches `playing`: the screen belongs to the game
 * the user left only until their next one starts.
 */
export function discardPostGameScreenForGame(store: JotaiStore, startedGameId: string) {
  const postGame = store.get(postGameAtom)
  if (postGame && postGame.gameId !== startedGameId) {
    store.set(postGameAtom, undefined)
  }
}

/** Picks up the local result for the post-game screen's game if it arrives after the screen. */
export function updatePostGameLocalResult(store: JotaiStore, gameId: string) {
  const postGame = store.get(postGameAtom)
  const localResult = store.get(localGameResultAtom)
  if (postGame?.gameId === gameId && localResult?.gameId === gameId) {
    store.set(postGameAtom, { ...postGame, localResult })
  }
}

/** Records the user's league changes and the season of the post-game screen's game. */
export function setPostGameViewerStanding(
  store: JotaiStore,
  gameId: string,
  viewerStanding: ViewerGameStanding,
) {
  const postGame = store.get(postGameAtom)
  if (postGame?.gameId === gameId) {
    store.set(postGameAtom, { ...postGame, viewerStanding })
  }
}

/** Records that the standing's reveal has played for the post-game screen of `gameId`. */
export function markPostGameRevealPlayed(store: JotaiStore, gameId: string) {
  const postGame = store.get(postGameAtom)
  if (postGame?.gameId === gameId && !postGame.revealPlayed) {
    store.set(postGameAtom, { ...postGame, revealPlayed: true })
  }
}

/** Records that the stat bars have filled for the post-game screen of `gameId`. */
export function markPostGameStatsRevealPlayed(store: JotaiStore, gameId: string) {
  const postGame = store.get(postGameAtom)
  if (postGame?.gameId === gameId && !postGame.statsRevealPlayed) {
    store.set(postGameAtom, { ...postGame, statsRevealPlayed: true })
  }
}

/**
 * Closes the post-game screen by moving back past its history entry, which leaves the page under
 * it as it was. Moving forward shows the screen again.
 */
export function closePostGameScreen(gameId: string) {
  if (history.state === postGameHistoryState(gameId)) {
    history.back()
  }
}
