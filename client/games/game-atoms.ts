import { atom } from 'jotai'
import { atomWithImmer } from 'jotai-immer'
import { GamePlayerRank, PlayerInfo } from '../../common/games/game-launch-config'
import { GameLoadingStatus } from '../../common/games/game-loader-network'
import { GameType } from '../../common/games/game-type'
import { LocalGamePlayerResult } from '../../common/games/results'
import { MatchmakingSeasonJson, MatchmakingType } from '../../common/matchmaking'
import { SbUserId } from '../../common/users/sb-user-id'

/**
 * Games whose replay is on its way to being watched (downloading, or being handed to StarCraft).
 * Shared by every surface that offers watching a game, so pressing watch again anywhere while the
 * first press is still underway can't start a second replay, which would quit and relaunch
 * StarCraft (or run two of it, when replays are kept alongside games).
 */
export const startingReplayGameIdsAtom = atom<ReadonlySet<string>>(new Set<string>())

/** What the client knows about the game the user takes part in (a lobby or matchmaking game). */
export interface ParticipatingGameInfo {
  gameId: string
  gameType: GameType
  mapName: string
  /** The URL of the map's image, if it has one. */
  mapImageUrl?: string
  /** The match's matchmaking type, or `undefined` for a lobby game. */
  matchmakingType?: MatchmakingType
  slots: ReadonlyArray<
    Pick<PlayerInfo, 'userId' | 'race' | 'type'> & Partial<Pick<PlayerInfo, 'teamId'>>
  >
  /** The name of each user in the game. */
  userNames?: ReadonlyMap<SbUserId, string>
  /** For a matchmaking game, each player's standing in the match's mode going into the game. */
  ranks?: ReadonlyArray<GamePlayerRank>
  /** When this client saw the game reach `playing`, in milliseconds since the Unix epoch. */
  playingSince?: number
  /**
   * The current user's standing in the match's mode as this client knew it when the game reached
   * `playing`, if it was known then.
   */
  preGameStanding?: PreGameStanding
}

/** A player's standing in a matchmaking mode going into a game. */
export interface PreGameStanding {
  points: number
  /** The number of games the player had played since their last MMR reset. */
  lifetimeGames: number
  season: MatchmakingSeasonJson
  /** The player's ladder rank in the mode, when it was known. */
  rank?: number
}

/** The game the user last took part in, from when its setup arrives. */
export const participatingGameAtom = atom<ParticipatingGameInfo | undefined>(undefined)

/** What a game process reported about how its game ended, from this client's point of view. */
export interface LocalGameResult {
  gameId: string
  /** Each player's result and numbers from the game, keyed by their user ID. */
  results: Readonly<Record<string, LocalGamePlayerResult>>
  /** How long the game had run when the result was reported, in milliseconds of game time. */
  timeMs: number
  /**
   * Each player's unit colour as `#rrggbb`, keyed by their user ID. These are per viewer: each
   * client's own game decides the colours, so they exist only on this client and are never sent to
   * or stored on the server. Empty when the game didn't report any.
   */
  playerColors: Readonly<Record<string, string>>
}

/** The result the most recent game process reported for its game, if any. */
export const localGameResultAtom = atom<LocalGameResult | undefined>(undefined)

/** What the client knows about a replay it started. */
export interface WatchedReplayInfo {
  /** The game ID of the replay's playback. */
  gameId: string
  /** The map the replay was played on, if its header could be read. */
  mapName?: string
}

/** The replay this client started most recently, from when its playback is set up. */
export const watchedReplayAtom = atom<WatchedReplayInfo | undefined>(undefined)

const MAX_RECENT_REPLAY_PATHS = 8

/**
 * Paths to the replay files saved for games recently played in this client, keyed by game ID. A
 * game's replay is saved (and its path reported) some time after the game completes, so UIs for a
 * completed game (e.g. the post-game screen) should subscribe to this atom to pick up the path
 * whenever it arrives, rather than capturing its presence/absence once.
 */
export const recentReplayPathsAtom = atomWithImmer<ReadonlyMap<string, string>>(new Map())

/** Records the path of a saved replay, evicting the oldest recorded path if full. */
export const addRecentReplayPathAtom = atom(
  null,
  (_get, set, { gameId, path }: { gameId: string; path: string }) => {
    set(recentReplayPathsAtom, draft => {
      draft.delete(gameId)
      draft.set(gameId, path)
      if (draft.size > MAX_RECENT_REPLAY_PATHS) {
        draft.delete(draft.keys().next().value!)
      }
    })
  },
)

/** An intermediate status the loading UI shows for a game still coming up. */
export interface GameLoadingStatusState {
  gameId: string
  status: GameLoadingStatus
}

/**
 * The current game load's intermediate status (e.g. a game server still being provisioned), or
 * `undefined` when there's nothing extra to surface. Set while a load reports a slow step and
 * cleared once the load resolves, fails, or the session handoff arrives.
 */
export const gameLoadingStatusAtom = atom<GameLoadingStatusState | undefined>(undefined)
