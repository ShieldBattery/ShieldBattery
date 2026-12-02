import { beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import { lockGameExists } from '../games/game-models'
import { lockGameReportInvolvingUser } from '../games/game-reports-models'
import { resolvePunishmentOrigin } from './punishment-origin'

vi.mock('../games/game-models', () => ({ lockGameExists: vi.fn() }))
vi.mock('../games/game-reports-models', () => ({ lockGameReportInvolvingUser: vi.fn() }))

const TARGET = makeSbUserId(5)
const GAME = '11111111-2222-4333-8444-555555555555'
const OTHER_GAME = 'aaaaaaaa-2222-4333-8444-555555555555'
const REPORT = '66666666-2222-4333-8444-555555555555'
const client = {} as DbClient

describe('users/punishment-origin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    asMockedFunction(lockGameExists).mockResolvedValue(true)
    asMockedFunction(lockGameReportInvolvingUser).mockResolvedValue({ gameId: GAME })
  })

  test('uses the report and its game', async () => {
    expect(
      await resolvePunishmentOrigin({ targetId: TARGET, gameReportId: REPORT }, client),
    ).toEqual({
      gameId: GAME,
      gameReportId: REPORT,
    })
    expect(lockGameReportInvolvingUser).toHaveBeenCalledWith(
      { gameReportId: REPORT, userId: TARGET },
      client,
    )
  })

  test('replaces a differing game id with the report game', async () => {
    expect(
      await resolvePunishmentOrigin(
        { targetId: TARGET, gameReportId: REPORT, gameId: OTHER_GAME },
        client,
      ),
    ).toEqual({ gameId: GAME, gameReportId: REPORT })
    expect(lockGameExists).not.toHaveBeenCalled()
  })

  test('keeps an existing game when there is no report', async () => {
    expect(await resolvePunishmentOrigin({ targetId: TARGET, gameId: OTHER_GAME }, client)).toEqual(
      { gameId: OTHER_GAME },
    )
  })

  test('normalizes id case', async () => {
    expect(
      await resolvePunishmentOrigin({ targetId: TARGET, gameId: OTHER_GAME.toUpperCase() }, client),
    ).toEqual({ gameId: OTHER_GAME })
  })

  test('drops an unknown game', async () => {
    asMockedFunction(lockGameExists).mockResolvedValue(false)
    expect(await resolvePunishmentOrigin({ targetId: TARGET, gameId: GAME }, client)).toEqual({})
  })

  test('drops an unknown report or one that does not involve the target', async () => {
    asMockedFunction(lockGameReportInvolvingUser).mockResolvedValue(undefined)
    expect(
      await resolvePunishmentOrigin({ targetId: TARGET, gameReportId: REPORT }, client),
    ).toEqual({})
  })

  test('still evaluates the game id when the report is dropped', async () => {
    asMockedFunction(lockGameReportInvolvingUser).mockResolvedValue(undefined)
    expect(
      await resolvePunishmentOrigin(
        { targetId: TARGET, gameReportId: REPORT, gameId: OTHER_GAME },
        client,
      ),
    ).toEqual({ gameId: OTHER_GAME })
  })

  test.each(['not-a-uuid', '', 42, null, {}, [GAME], `${GAME}; DROP TABLE games`])(
    'drops the malformed id %j without querying',
    async bad => {
      expect(
        await resolvePunishmentOrigin({ targetId: TARGET, gameId: bad, gameReportId: bad }, client),
      ).toEqual({})
      expect(lockGameExists).not.toHaveBeenCalled()
      expect(lockGameReportInvolvingUser).not.toHaveBeenCalled()
    },
  )

  test('returns nothing when no ids are supplied', async () => {
    expect(await resolvePunishmentOrigin({ targetId: TARGET }, client)).toEqual({})
  })
})
