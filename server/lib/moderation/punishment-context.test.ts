import { beforeEach, describe, expect, test, vi } from 'vitest'
import { PUNISHMENT_CONTEXT_EARLIER_LIMIT } from '../../../common/punishment-context'
import { asMockedFunction } from '../../../common/testing/mocks'
import { RestrictionKind } from '../../../common/users/restrictions'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { BanSource } from '../../../common/users/user-network'
import { DbClient, withDbClient } from '../db'
import { listManualResolutionsForPlayer } from '../games/game-models'
import { listRefundsForPlayer } from '../games/game-points-refund-models'
import {
  countReportsAgainstUser,
  listAbusiveReportsFiledByUser,
  listReportsAgainstUser,
} from '../games/game-reports-models'
import { getBanById, getBanStartTimes, getBanUsersFromSameAction } from '../users/ban-models'
import {
  getRestrictionById,
  getRestrictionStartTimes,
  getRestrictionUsersFromSameAction,
} from '../users/restriction-models'
import { computePunishmentPeriod, getPunishmentContext } from './punishment-context'

vi.mock('../db', () => ({ withDbClient: vi.fn() }))
vi.mock('../games/game-models', () => ({ listManualResolutionsForPlayer: vi.fn() }))
vi.mock('../games/game-points-refund-models', () => ({ listRefundsForPlayer: vi.fn() }))
vi.mock('../games/game-reports-models', () => ({
  countReportsAgainstUser: vi.fn(),
  listAbusiveReportsFiledByUser: vi.fn(),
  listReportsAgainstUser: vi.fn(),
}))
vi.mock('../users/ban-models', () => ({
  getBanById: vi.fn(),
  getBanStartTimes: vi.fn(),
  getBanUsersFromSameAction: vi.fn(),
}))
vi.mock('../users/restriction-models', () => ({
  getRestrictionById: vi.fn(),
  getRestrictionStartTimes: vi.fn(),
  getRestrictionUsersFromSameAction: vi.fn(),
}))

const U1 = makeSbUserId(1)
const U2 = makeSbUserId(2)
const U3 = makeSbUserId(3)

function day(n: number) {
  return new Date(Date.UTC(2026, 0, n))
}

describe('computePunishmentPeriod', () => {
  const base = { userId: U1, subjectId: U1, startTime: day(10) }

  test('has no period start when there is no earlier punishment', () => {
    const result = computePunishmentPeriod({
      ...base,
      kind: 'ban',
      bans: [{ userId: U1, startTime: day(10) }],
      restrictions: [],
    })
    expect(result.periodStart).toBeUndefined()
    expect(result.nextPunishmentStart).toBeUndefined()
    expect(result.earlierStartTimes).toEqual([])
  })

  test('a previous punishment of a different kind sets the period start', () => {
    const result = computePunishmentPeriod({
      ...base,
      kind: 'ban',
      bans: [{ userId: U1, startTime: day(10) }],
      restrictions: [
        { userId: U1, kind: RestrictionKind.Chat, startTime: day(3) },
        { userId: U1, kind: RestrictionKind.Reporting, startTime: day(5) },
      ],
    })
    expect(result.periodStart).toEqual(day(5))
    expect(result.earlierStartTimes).toEqual([])
  })

  test('ignores punishments starting at exactly the start time for both bounds', () => {
    const result = computePunishmentPeriod({
      ...base,
      kind: 'restriction',
      restrictionKind: RestrictionKind.Chat,
      bans: [{ userId: U1, startTime: day(10) }],
      restrictions: [
        { userId: U1, kind: RestrictionKind.Chat, startTime: day(10) },
        { userId: U1, kind: RestrictionKind.Reporting, startTime: day(10) },
      ],
    })
    expect(result.periodStart).toBeUndefined()
    expect(result.nextPunishmentStart).toBeUndefined()
  })

  test('the next punishment is the nearest later start', () => {
    const result = computePunishmentPeriod({
      ...base,
      kind: 'ban',
      bans: [
        { userId: U1, startTime: day(10) },
        { userId: U1, startTime: day(20) },
      ],
      restrictions: [{ userId: U1, kind: RestrictionKind.Chat, startTime: day(15) }],
    })
    expect(result.nextPunishmentStart).toEqual(day(15))
  })

  test('a linked punishment takes its period from the subject and earlier ones from its user', () => {
    const result = computePunishmentPeriod({
      kind: 'ban',
      userId: U2,
      subjectId: U1,
      startTime: day(10),
      bans: [
        { userId: U1, startTime: day(10) },
        { userId: U1, startTime: day(6) },
        { userId: U1, startTime: day(12) },
        { userId: U2, startTime: day(10) },
        { userId: U2, startTime: day(8) },
      ],
      restrictions: [{ userId: U2, kind: RestrictionKind.Chat, startTime: day(9) }],
    })
    expect(result.periodStart).toEqual(day(6))
    expect(result.nextPunishmentStart).toEqual(day(12))
    expect(result.earlierStartTimes).toEqual([day(8)])
  })

  test('earlier restrictions count only the same restriction kind', () => {
    const result = computePunishmentPeriod({
      ...base,
      kind: 'restriction',
      restrictionKind: RestrictionKind.Chat,
      bans: [{ userId: U1, startTime: day(2) }],
      restrictions: [
        { userId: U1, kind: RestrictionKind.Chat, startTime: day(10) },
        { userId: U1, kind: RestrictionKind.Chat, startTime: day(4) },
        { userId: U1, kind: RestrictionKind.Reporting, startTime: day(6) },
      ],
    })
    expect(result.earlierStartTimes).toEqual([day(4)])
    expect(result.periodStart).toEqual(day(6))
  })

  test('lists earlier punishments newest first', () => {
    const bans = [day(3), day(7), day(1), day(5)].map(startTime => ({ userId: U1, startTime }))
    const result = computePunishmentPeriod({ ...base, kind: 'ban', bans, restrictions: [] })
    expect(result.earlierStartTimes).toEqual([day(7), day(5), day(3), day(1)])
  })

  describe('a restriction carried onto a linked account after the origin was restricted', () => {
    const carried = {
      kind: 'restriction' as const,
      restrictionKind: RestrictionKind.Chat,
      userId: U2,
      subjectId: U1,
      startTime: day(10),
      restrictions: [
        { userId: U1, kind: RestrictionKind.Chat, startTime: day(2) },
        { userId: U1, kind: RestrictionKind.Chat, startTime: day(6) },
        { userId: U2, kind: RestrictionKind.Chat, startTime: day(10), cascadedFrom: U1 },
      ],
    }

    test('ends the period at the origin restriction', () => {
      const result = computePunishmentPeriod({ ...carried, bans: [] })
      expect(result.periodEnd).toEqual(day(6))
      expect(result.periodStart).toEqual(day(2))
      expect(result.nextPunishmentStart).toBeUndefined()
      expect(result.earlierStartTimes).toEqual([])
    })

    test('finds the next punishment after the period end', () => {
      const result = computePunishmentPeriod({
        ...carried,
        bans: [{ userId: U1, startTime: day(8) }],
      })
      expect(result.periodEnd).toEqual(day(6))
      expect(result.nextPunishmentStart).toEqual(day(8))
    })

    test('ends at the row start when the origin has no own punishment of the same kind', () => {
      const result = computePunishmentPeriod({
        ...carried,
        restrictions: [
          { userId: U1, kind: RestrictionKind.Reporting, startTime: day(6) },
          { userId: U1, kind: RestrictionKind.Chat, startTime: day(7), cascadedFrom: U3 },
          { userId: U1, kind: RestrictionKind.Chat, startTime: day(12) },
          { userId: U2, kind: RestrictionKind.Chat, startTime: day(10), cascadedFrom: U1 },
        ],
        bans: [],
      })
      expect(result.periodEnd).toEqual(day(10))
      expect(result.periodStart).toEqual(day(6))
      expect(result.nextPunishmentStart).toEqual(day(12))
    })
  })

  test('punishments put on the subject through a linked account bound nothing', () => {
    const result = computePunishmentPeriod({
      kind: 'ban',
      userId: U1,
      subjectId: U1,
      startTime: day(9),
      bans: [
        { userId: U1, startTime: day(1) },
        { userId: U1, startTime: day(5), cascadedFrom: U2 },
        { userId: U1, startTime: day(9) },
        { userId: U1, startTime: day(12), cascadedFrom: U2 },
      ],
      restrictions: [{ userId: U1, kind: RestrictionKind.Chat, startTime: day(15) }],
    })
    expect(result.periodStart).toEqual(day(1))
    expect(result.periodEnd).toEqual(day(9))
    expect(result.nextPunishmentStart).toEqual(day(15))
    expect(result.earlierStartTimes).toEqual([day(5), day(1)])
  })
})

describe('getPunishmentContext', () => {
  const ID = '0b7e8a3c-4a3e-4f43-9f43-5d9a4b0b2f10'
  const client = {} as DbClient

  const banRow = {
    id: ID,
    userId: U1,
    startTime: day(10),
    endTime: day(30),
    source: BanSource.Admin,
    gameReportId: 'report-1',
  }
  const restrictionRow = (kind: RestrictionKind, cascadedFrom?: typeof U1) => ({
    id: ID,
    userId: U2,
    kind,
    startTime: day(10),
    endTime: day(30),
    cascadedFrom,
  })

  /** The model functions a ban's context queries with, each of which must run exactly once. */
  const banQueries = () => [
    getBanById,
    getBanStartTimes,
    getRestrictionStartTimes,
    getBanUsersFromSameAction,
    listReportsAgainstUser,
    countReportsAgainstUser,
    listRefundsForPlayer,
    listManualResolutionsForPlayer,
  ]
  const notForBans = () => [
    getRestrictionById,
    getRestrictionUsersFromSameAction,
    listAbusiveReportsFiledByUser,
  ]

  function report(i: number) {
    return {
      id: `report-${i}`,
      reason: 'cheating' as const,
      createdAt: day(2),
      otherUserId: makeSbUserId(100 + i),
      resolverId: makeSbUserId(200 + i),
    }
  }

  beforeEach(() => {
    vi.resetAllMocks()
    asMockedFunction(withDbClient).mockImplementation(async (fn: any) => fn(client))
    asMockedFunction(getBanById).mockResolvedValue(banRow)
    asMockedFunction(getBanStartTimes).mockResolvedValue([])
    asMockedFunction(getRestrictionStartTimes).mockResolvedValue([])
    asMockedFunction(getBanUsersFromSameAction).mockResolvedValue([])
    asMockedFunction(getRestrictionUsersFromSameAction).mockResolvedValue([])
    asMockedFunction(listReportsAgainstUser).mockResolvedValue([])
    asMockedFunction(countReportsAgainstUser).mockResolvedValue([])
    asMockedFunction(listAbusiveReportsFiledByUser).mockResolvedValue({ total: 0, rows: [] })
    asMockedFunction(listRefundsForPlayer).mockResolvedValue({ total: 0, rows: [] })
    asMockedFunction(listManualResolutionsForPlayer).mockResolvedValue({ total: 0, rows: [] })
  })

  test('returns undefined for an unknown punishment', async () => {
    asMockedFunction(getBanById).mockResolvedValue(undefined)
    asMockedFunction(getRestrictionById).mockResolvedValue(undefined)

    expect(await getPunishmentContext({ kind: 'ban', id: ID, includeReportRows: true })).toBe(
      undefined,
    )
    expect(
      await getPunishmentContext({ kind: 'restriction', id: ID, includeReportRows: true }),
    ).toBe(undefined)
    expect(getBanStartTimes).not.toHaveBeenCalled()
  })

  test('runs each query once whether there is no history or a lot of it', async () => {
    const run = () => getPunishmentContext({ kind: 'ban', id: ID, includeReportRows: true })

    await run()
    for (const fn of banQueries()) expect(fn).toHaveBeenCalledTimes(1)
    for (const fn of notForBans()) expect(fn).not.toHaveBeenCalled()
    vi.clearAllMocks()

    asMockedFunction(getBanById).mockResolvedValue(banRow)
    asMockedFunction(getBanStartTimes).mockResolvedValue(
      Array.from({ length: 50 }, (_, i) => ({ userId: U1, startTime: day(1 + (i % 9)) })),
    )
    asMockedFunction(getRestrictionStartTimes).mockResolvedValue([])
    asMockedFunction(getBanUsersFromSameAction).mockResolvedValue([U2, U3])
    asMockedFunction(listReportsAgainstUser).mockResolvedValue(
      Array.from({ length: 20 }, (_, i) => report(i)),
    )
    asMockedFunction(countReportsAgainstUser).mockResolvedValue([
      { reason: 'cheating', resolution: undefined, count: 400 },
    ])
    asMockedFunction(listRefundsForPlayer).mockResolvedValue({
      total: 30,
      rows: Array.from({ length: 10 }, (_, i) => ({
        gameId: `g${i}`,
        refundedBy: makeSbUserId(300 + i),
        refundedAt: day(11),
        playersRefunded: 3,
      })),
    })
    asMockedFunction(listManualResolutionsForPlayer).mockResolvedValue({
      total: 30,
      rows: Array.from({ length: 10 }, (_, i) => ({
        gameId: `m${i}`,
        resolvedBy: makeSbUserId(400 + i),
        resolvedAt: day(5),
      })),
    })
    await run()

    for (const fn of banQueries()) expect(fn).toHaveBeenCalledTimes(1)
    for (const fn of notForBans()) expect(fn).not.toHaveBeenCalled()
  })

  test('runs the filed-abusive-reports query only for a reporting restriction', async () => {
    asMockedFunction(getRestrictionById).mockResolvedValue(restrictionRow(RestrictionKind.Chat))
    const chat = await getPunishmentContext({
      kind: 'restriction',
      id: ID,
      includeReportRows: true,
    })
    expect(listAbusiveReportsFiledByUser).not.toHaveBeenCalled()
    expect(chat?.context.filedAbusiveReports).toBeUndefined()
    expect(chat?.context.restrictionKind).toBe(RestrictionKind.Chat)

    asMockedFunction(getRestrictionById).mockResolvedValue(
      restrictionRow(RestrictionKind.Reporting),
    )
    asMockedFunction(listAbusiveReportsFiledByUser).mockResolvedValue({
      total: 5,
      rows: [report(1)],
    })
    const reporting = await getPunishmentContext({
      kind: 'restriction',
      id: ID,
      includeReportRows: true,
    })
    expect(listAbusiveReportsFiledByUser).toHaveBeenCalledTimes(1)
    expect(reporting?.context.filedAbusiveReports?.total).toBe(5)
    expect(reporting?.context.filedAbusiveReports?.rows).toHaveLength(1)
  })

  test('omits report rows but keeps counts when rows are not included', async () => {
    asMockedFunction(getRestrictionById).mockResolvedValue(
      restrictionRow(RestrictionKind.Reporting),
    )
    asMockedFunction(listReportsAgainstUser).mockResolvedValue([report(1)])
    asMockedFunction(countReportsAgainstUser).mockResolvedValue([
      { reason: 'cheating', resolution: 'actioned', count: 2 },
      { reason: 'griefing', resolution: undefined, count: 2 },
      { reason: 'cheating', resolution: undefined, count: 1 },
    ])
    asMockedFunction(listAbusiveReportsFiledByUser).mockResolvedValue({
      total: 4,
      rows: [report(2)],
    })

    const result = await getPunishmentContext({
      kind: 'restriction',
      id: ID,
      includeReportRows: false,
    })

    const { reports, filedAbusiveReports } = result!.context
    expect(reports.rows).toBeUndefined()
    expect(reports.total).toBe(5)
    expect(reports.byReason).toEqual([
      { reason: 'cheating', count: 3 },
      { reason: 'griefing', count: 2 },
    ])
    expect(reports.byResolution).toEqual([
      { resolution: undefined, count: 3 },
      { resolution: 'actioned', count: 2 },
    ])
    expect(filedAbusiveReports).toEqual({ total: 4 })
    expect(result!.userIds).not.toContain(report(1).otherUserId)
    expect(result!.userIds).not.toContain(report(2).resolverId)
  })

  test('builds the period, earlier punishments and referenced users', async () => {
    asMockedFunction(getBanById).mockResolvedValue({ ...banRow, cascadedFrom: U3 })
    asMockedFunction(getBanStartTimes).mockResolvedValue([
      { userId: U3, startTime: day(4) },
      { userId: U3, startTime: day(10) },
      { userId: U3, startTime: day(20) },
      { userId: U1, startTime: day(10), cascadedFrom: U3 },
      ...Array.from({ length: 15 }, (_, i) => ({ userId: U1, startTime: day(1 + (i % 9)) })),
    ])
    asMockedFunction(getBanUsersFromSameAction).mockResolvedValue([U2, U3])
    asMockedFunction(listReportsAgainstUser).mockResolvedValue([report(1)])

    const result = await getPunishmentContext({ kind: 'ban', id: ID, includeReportRows: true })
    const { context, userIds } = result!

    expect(context.subjectId).toBe(U3)
    expect(context.periodStart).toBe(day(4).getTime())
    expect(context.nextPunishmentStart).toBe(day(20).getTime())
    expect(context.earlier.total).toBe(15)
    expect(context.earlier.latest).toHaveLength(PUNISHMENT_CONTEXT_EARLIER_LIMIT)
    expect(listReportsAgainstUser).toHaveBeenCalledWith(
      expect.objectContaining({ userId: U3, since: day(4), before: day(10) }),
      client,
    )
    expect(listRefundsForPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ userId: U3, since: day(4), until: day(20) }),
      client,
    )
    expect(new Set(userIds)).toEqual(
      new Set([U1, U2, U3, report(1).otherUserId, report(1).resolverId]),
    )
  })

  test('bounds the history queries at the origin restriction for a carried-over restriction', async () => {
    asMockedFunction(getRestrictionById).mockResolvedValue({
      ...restrictionRow(RestrictionKind.Reporting, U3),
      startTime: day(20),
    })
    asMockedFunction(getRestrictionStartTimes).mockResolvedValue([
      { userId: U3, kind: RestrictionKind.Reporting, startTime: day(4) },
      { userId: U3, kind: RestrictionKind.Reporting, startTime: day(12) },
      { userId: U2, kind: RestrictionKind.Reporting, startTime: day(20), cascadedFrom: U3 },
    ])

    const result = await getPunishmentContext({
      kind: 'restriction',
      id: ID,
      includeReportRows: true,
    })

    const { context } = result!
    expect(context.startTime).toBe(day(20).getTime())
    expect(context.periodEnd).toBe(day(12).getTime())
    expect(context.periodStart).toBe(day(4).getTime())
    const bounds = expect.objectContaining({ userId: U3, since: day(4), before: day(12) })
    expect(listReportsAgainstUser).toHaveBeenCalledWith(bounds, client)
    expect(countReportsAgainstUser).toHaveBeenCalledWith(bounds, client)
    expect(listAbusiveReportsFiledByUser).toHaveBeenCalledWith(bounds, client)
    expect(listManualResolutionsForPlayer).toHaveBeenCalledWith(bounds, client)
  })
})
