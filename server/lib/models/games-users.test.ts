import { describe, expect, test, vi } from 'vitest'
import { StoredRawGameResults } from '../../../common/games/results'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import db from '../db'
import {
  areAllHumansAccountedFor,
  getDepartureEvidenceForGame,
  recordUserDeparture,
  setReportedResults,
} from './games-users'

vi.mock('../db', () => ({
  default: vi.fn(),
}))

const GAME_ID = '11111111-2222-4333-8444-555555555555'
const USER_ID = makeSbUserId(7)
const RAW_REPORT: StoredRawGameResults = {
  version: 2,
  time: 1000,
  players: [],
  netPlayers: [],
  localPlayerLoseType: null,
}

/** Stubs `db()` to hand back a fake client whose `query` calls are captured for assertions. */
function mockDbClient() {
  const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 })
  const done = vi.fn()
  asMockedFunction(db).mockResolvedValue({ client: { query } as any, done })
  return query
}

/** Stubs `db()` so the query resolves with the given `bool_and`/`count` row. */
function mockAccountingRow(row: { allAccounted: boolean | null; total: string } | undefined) {
  const query = vi.fn().mockResolvedValue({
    rows: row
      ? [
          // eslint-disable-next-line eslint-core/camelcase
          { all_accounted: row.allAccounted, total: row.total },
        ]
      : [],
    rowCount: row ? 1 : 0,
  })
  const done = vi.fn()
  asMockedFunction(db).mockResolvedValue({ client: { query } as any, done })
  return query
}

describe('models/games-users/areAllHumansAccountedFor', () => {
  test('is true when every row has reported results or a departure', async () => {
    mockAccountingRow({ allAccounted: true, total: '2' })

    expect(await areAllHumansAccountedFor(GAME_ID)).toBe(true)
  })

  test('is false when at least one row has neither', async () => {
    mockAccountingRow({ allAccounted: false, total: '2' })

    expect(await areAllHumansAccountedFor(GAME_ID)).toBe(false)
  })

  test('is false when the game has no games_users rows at all', async () => {
    mockAccountingRow({ allAccounted: null, total: '0' })

    expect(await areAllHumansAccountedFor(GAME_ID)).toBe(false)
  })

  test('is false when the query returns no row', async () => {
    mockAccountingRow(undefined)

    expect(await areAllHumansAccountedFor(GAME_ID)).toBe(false)
  })
})

describe('models/games-users/setReportedResults', () => {
  test('writes the given relay stamps', async () => {
    const query = mockDbClient()
    const relayReportTime = new Date('2026-07-04T00:00:00.000Z')

    await setReportedResults({
      userId: USER_ID,
      gameId: GAME_ID,
      reportedResults: RAW_REPORT,
      reportedAt: new Date('2026-07-04T00:00:01.000Z'),
      relayReportTime,
      relayReportFrame: 42,
    })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.values).toContain(relayReportTime)
    expect(template.values).toContain(42)
  })

  test('writes null relay stamps when they are omitted (a non-relay report)', async () => {
    const query = mockDbClient()

    await setReportedResults({
      userId: USER_ID,
      gameId: GAME_ID,
      reportedResults: RAW_REPORT,
      reportedAt: new Date('2026-07-04T00:00:01.000Z'),
    })

    const template = query.mock.calls[0][0]
    // Both the relay stamp parameters resolve to `null` when omitted.
    const nullCount = template.values.filter((v: unknown) => v === null).length
    expect(nullCount).toBe(2)
  })
})

describe('models/games-users/recordUserDeparture', () => {
  test('writes the leave sequence number in the update that only a first departure makes', async () => {
    const query = mockDbClient()
    const time = new Date('2026-07-04T00:00:00.000Z')

    await recordUserDeparture({
      userId: USER_ID,
      gameId: GAME_ID,
      kind: 'dropped',
      time,
      leaveSeq: 3,
    })

    expect(query).toHaveBeenCalledTimes(1)
    const template = query.mock.calls[0][0]
    expect(template.text).toMatch(/departure_leave_seq = \$\d+/)
    expect(template.text).toContain('departure_kind IS NULL')
    expect(template.values).toEqual(expect.arrayContaining(['dropped', time, 3]))
  })
})

describe('models/games-users/getDepartureEvidenceForGame', () => {
  test('reads the leave sequence number as a number', async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [
        // eslint-disable-next-line eslint-core/camelcase
        { user_id: USER_ID, departure_kind: 'left', departure_leave_seq: '2' },
        // eslint-disable-next-line eslint-core/camelcase
        { user_id: makeSbUserId(8), departure_kind: null, departure_leave_seq: null },
      ],
      rowCount: 2,
    })
    asMockedFunction(db).mockResolvedValue({ client: { query } as any, done: vi.fn() })

    const evidence = await getDepartureEvidenceForGame(GAME_ID)

    expect(evidence.map(e => e.departureLeaveSeq)).toEqual([2, null])
  })
})
