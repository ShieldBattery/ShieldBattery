import { describe, expect, test } from 'vitest'
import { GameSource } from '../../common/games/configuration'
import { GameRecordJson } from '../../common/games/games'
import { SbUserId } from '../../common/users/sb-user-id'
import { isReplayOpenToViewer } from './replay-access'

const SELF = 7 as SbUserId
const OTHER = 8 as SbUserId

function lobbyGame(
  visibility: string | undefined,
  players: SbUserId[],
  observers?: SbUserId[],
): GameRecordJson {
  return {
    config: {
      gameSource: GameSource.Lobby,
      gameSourceExtra: visibility ? { visibility } : undefined,
      teams: [players.map(id => ({ id, isComputer: false })), [{ isComputer: true }]],
      observers,
    },
  } as unknown as GameRecordJson
}

describe('client/games/replay-access/isReplayOpenToViewer', () => {
  test('matchmaking replays are open to everyone', () => {
    const game = {
      config: { gameSource: GameSource.Matchmaking, teams: [] },
    } as unknown as GameRecordJson
    expect(isReplayOpenToViewer(game, undefined)).toBe(true)
  })

  test('listed lobby replays are open to everyone', () => {
    expect(isReplayOpenToViewer(lobbyGame('listed', [OTHER]), undefined)).toBe(true)
  })

  test('unlisted lobby replays are not certain for a logged-out viewer', () => {
    expect(isReplayOpenToViewer(lobbyGame('unlisted', [OTHER]), undefined)).toBe(false)
  })

  test('replays of games that predate lobby visibility need participation', () => {
    expect(isReplayOpenToViewer(lobbyGame(undefined, [OTHER]), SELF)).toBe(false)
    expect(isReplayOpenToViewer(lobbyGame(undefined, [SELF]), SELF)).toBe(true)
  })

  test('players and observers of an unlisted lobby game can have the replay', () => {
    expect(isReplayOpenToViewer(lobbyGame('unlisted', [SELF, OTHER]), SELF)).toBe(true)
    expect(isReplayOpenToViewer(lobbyGame('unlisted', [OTHER], [SELF]), SELF)).toBe(true)
    expect(isReplayOpenToViewer(lobbyGame('unlisted', [OTHER], [OTHER]), SELF)).toBe(false)
  })
})
