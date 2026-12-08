import { beforeEach, describe, expect, test, vi } from 'vitest'
import { ModerationActionKind } from '../../../common/moderation-actions'
import { asMockedFunction } from '../../../common/testing/mocks'
import { BanReasonKind } from '../../../common/users/ban-reasons'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { BanSource } from '../../../common/users/user-network'
import { DbClient, withDbClient } from '../db'
import { getModerationActions } from './moderation-action-models'

vi.mock('../db', () => ({
  withDbClient: vi.fn(),
}))

type QueryKind = ModerationActionKind

interface CapturedQuery {
  kind: QueryKind
  text: string
  values: unknown[]
}

/** Works out which per-kind query a statement is from the table and time column it reads. */
function classify(text: string): QueryKind {
  if (text.includes('FROM user_bans')) {
    return text.includes('b.unbanned_at IS NOT NULL')
      ? ModerationActionKind.Unban
      : ModerationActionKind.Ban
  } else if (text.includes('FROM user_restrictions')) {
    return text.includes('r.lifted_at IS NOT NULL')
      ? ModerationActionKind.RestrictionLift
      : ModerationActionKind.Restriction
  } else if (text.includes('FROM matchmaking_bans')) {
    return ModerationActionKind.MatchmakingBan
  }
  throw new Error(`unexpected query: ${text}`)
}

/**
 * Makes `withDbClient` hand out a client that records each query and answers it with the rows
 * given for its kind (none if absent).
 */
function mockDb(rowsByKind: Partial<Record<QueryKind, Array<Record<string, unknown>>>> = {}) {
  const queries: CapturedQuery[] = []
  const client = {
    query: vi.fn(async ({ text, values }: { text: string; values: unknown[] }) => {
      const kind = classify(text)
      queries.push({ kind, text, values })
      const rows = rowsByKind[kind] ?? []
      return { rows, rowCount: rows.length }
    }),
  } as unknown as DbClient
  asMockedFunction(withDbClient).mockImplementation(async (fn: any) => fn(client))
  return queries
}

function queryFor(queries: CapturedQuery[], kind: QueryKind): CapturedQuery {
  const found = queries.filter(q => q.kind === kind)
  expect(found).toHaveLength(1)
  return found[0]
}

/**
 * Returns the values bound to the placeholders captured by `pattern` (whose groups must each match
 * a placeholder number), failing if the pattern isn't in the query.
 */
function boundValues({ text, values }: CapturedQuery, pattern: RegExp): unknown[] {
  const match = pattern.exec(text)
  expect(match, `${pattern} in ${text}`).not.toBeNull()
  return match!.slice(1).map(n => values[Number(n) - 1])
}

const ALL_KINDS = new Set(Object.values(ModerationActionKind))

const TARGET = makeSbUserId(42)
const MODERATOR = makeSbUserId(7)

const TARGET_CONDITIONS = {
  [ModerationActionKind.Ban]: /\(b\.user_id = \$(\d+) OR b\.cascaded_from = \$(\d+)\)/,
  [ModerationActionKind.Unban]: /\(b\.user_id = \$(\d+) OR b\.cascaded_from = \$(\d+)\)/,
  [ModerationActionKind.Restriction]: /\(r\.user_id = \$(\d+) OR r\.cascaded_from = \$(\d+)\)/,
  [ModerationActionKind.RestrictionLift]: /\(r\.user_id = \$(\d+) OR r\.cascaded_from = \$(\d+)\)/,
}

const ACTOR_CONDITIONS = {
  [ModerationActionKind.Ban]: /AND b\.banned_by = \$(\d+)/,
  [ModerationActionKind.Unban]: /AND b\.unbanned_by = \$(\d+)/,
  [ModerationActionKind.Restriction]: /AND r\.restricted_by = \$(\d+)/,
  [ModerationActionKind.RestrictionLift]: /AND r\.lifted_by = \$(\d+)/,
}

const MATCHMAKING_TARGET_CONDITION = /AND m\.triggered_by = \$(\d+)/

/* eslint-disable eslint-core/camelcase */
function banRow(id: string, timeUs: number) {
  return {
    id,
    user_id: TARGET,
    time_us: String(timeUs),
    end_time: new Date('9001-01-01T00:00:00Z'),
    banned_by: MODERATOR,
    reason: 'Cheating or exploiting',
    reason_kind: BanReasonKind.Cheating,
    admin_notes: 'Confirmed with replays',
    source: BanSource.Admin,
    cascaded_from: null,
    game_id: null,
    game_report_id: null,
    unbanned_at: null,
  }
}

function unbanRow(id: string, timeUs: number) {
  return {
    id,
    user_id: TARGET,
    time_us: String(timeUs),
    unbanned_by: MODERATOR,
    unban_reason: null,
    source: BanSource.Admin,
    cascaded_from: null,
  }
}
/* eslint-enable eslint-core/camelcase */

beforeEach(() => {
  vi.clearAllMocks()
})

describe('moderation/moderation-action-models/getModerationActions', () => {
  test('bans carry their reason preset and admin notes', async () => {
    const banId = '00000000-0000-4000-8000-00000000000a'
    const queries = mockDb({ [ModerationActionKind.Ban]: [banRow(banId, 1_000_000)] })

    const { actions } = await getModerationActions({
      kinds: new Set([ModerationActionKind.Ban]),
      limit: 50,
    })

    expect(queryFor(queries, ModerationActionKind.Ban).text).toMatch(
      /b\.reason_kind, b\.admin_notes/,
    )
    expect(actions).toEqual([
      expect.objectContaining({
        kind: ModerationActionKind.Ban,
        id: banId,
        reason: 'Cheating or exploiting',
        reasonKind: BanReasonKind.Cheating,
        adminNotes: 'Confirmed with replays',
      }),
    ])
  })

  test('with no filters adds no target or actor conditions and still reads matchmaking bans', async () => {
    const queries = mockDb()

    await getModerationActions({ kinds: ALL_KINDS, limit: 50 })

    expect(queries.map(q => q.kind).sort()).toEqual([...ALL_KINDS].sort())
    for (const query of queries) {
      expect(query.text).not.toMatch(/user_id = \$/)
      expect(query.text).not.toMatch(/cascaded_from = \$/)
      expect(query.text).not.toMatch(/(banned_by|unbanned_by|restricted_by|lifted_by) = \$/)
      expect(query.text).not.toMatch(/triggered_by = \$/)
    }
  })

  test('the target filter matches the account and accounts it spread to', async () => {
    const queries = mockDb()

    await getModerationActions({ kinds: ALL_KINDS, userId: TARGET, limit: 50 })

    expect(queries).toHaveLength(5)
    for (const [kind, pattern] of Object.entries(TARGET_CONDITIONS)) {
      const query = queryFor(queries, kind as QueryKind)
      expect(boundValues(query, pattern)).toEqual([TARGET, TARGET])
      expect(query.text).not.toMatch(/(banned_by|unbanned_by|restricted_by|lifted_by) = \$/)
    }
    const matchmaking = queryFor(queries, ModerationActionKind.MatchmakingBan)
    expect(boundValues(matchmaking, MATCHMAKING_TARGET_CONDITION)).toEqual([TARGET])
  })

  test('the moderator filter matches each kind on its actor and skips matchmaking bans', async () => {
    const queries = mockDb()

    await getModerationActions({ kinds: ALL_KINDS, moderatorId: MODERATOR, limit: 50 })

    expect(queries.map(q => q.kind)).not.toContain(ModerationActionKind.MatchmakingBan)
    expect(queries).toHaveLength(4)
    for (const [kind, pattern] of Object.entries(ACTOR_CONDITIONS)) {
      const query = queryFor(queries, kind as QueryKind)
      expect(boundValues(query, pattern)).toEqual([MODERATOR])
      // Each kind is matched on its own actor column only
      const otherActors = Object.entries(ACTOR_CONDITIONS)
        .filter(([k]) => k !== kind)
        .map(([, p]) => p)
      for (const other of otherActors) {
        expect(query.text).not.toMatch(other)
      }
      expect(query.text).not.toMatch(/cascaded_from = \$/)
    }
  })

  test('the moderator filter alone on matchmaking bans runs no query', async () => {
    const queries = mockDb()

    const result = await getModerationActions({
      kinds: new Set([ModerationActionKind.MatchmakingBan]),
      userId: TARGET,
      moderatorId: MODERATOR,
      limit: 50,
    })

    expect(queries).toHaveLength(0)
    expect(result).toEqual({ actions: [], nextCursor: undefined })
  })

  test('both filters combine with the ban source filter', async () => {
    const queries = mockDb()

    await getModerationActions({
      kinds: new Set([ModerationActionKind.Ban, ModerationActionKind.Unban]),
      banSource: BanSource.Admin,
      userId: TARGET,
      moderatorId: MODERATOR,
      limit: 50,
    })

    expect(queries).toHaveLength(2)
    for (const kind of [ModerationActionKind.Ban, ModerationActionKind.Unban] as const) {
      const query = queryFor(queries, kind)
      expect(boundValues(query, /b\.source = \$(\d+)/)).toEqual([BanSource.Admin])
      expect(boundValues(query, TARGET_CONDITIONS[kind])).toEqual([TARGET, TARGET])
      expect(boundValues(query, ACTOR_CONDITIONS[kind])).toEqual([MODERATOR])
    }
  })

  test('the next page keeps the filters alongside the cursor conditions', async () => {
    const banA = '00000000-0000-4000-8000-00000000000a'
    const banB = '00000000-0000-4000-8000-00000000000b'
    const unbanC = '00000000-0000-4000-8000-00000000000c'
    const unbanD = '00000000-0000-4000-8000-00000000000d'
    const kinds = new Set([ModerationActionKind.Ban, ModerationActionKind.Unban])

    // Ban B and unban C share a time, and the page ends between them
    let queries = mockDb({
      [ModerationActionKind.Ban]: [banRow(banA, 3_000_000), banRow(banB, 2_000_000)],
      [ModerationActionKind.Unban]: [unbanRow(unbanC, 2_000_000), unbanRow(unbanD, 1_000_000)],
    })
    const page1 = await getModerationActions({ kinds, userId: TARGET, limit: 2 })

    expect(page1.actions.map(a => [a.kind, a.id])).toEqual([
      [ModerationActionKind.Ban, banA],
      [ModerationActionKind.Unban, unbanC],
    ])
    expect(page1.nextCursor).toBe(`2000000|${ModerationActionKind.Unban}|${unbanC}`)
    for (const query of queries) {
      expect(query.text).not.toMatch(/TIMESTAMPTZ 'epoch'/)
      expect(boundValues(query, TARGET_CONDITIONS[query.kind as 'ban' | 'unban'])).toEqual([
        TARGET,
        TARGET,
      ])
    }

    queries = mockDb({
      [ModerationActionKind.Ban]: [banRow(banB, 2_000_000)],
      [ModerationActionKind.Unban]: [unbanRow(unbanD, 1_000_000)],
    })
    const page2 = await getModerationActions({
      kinds,
      userId: TARGET,
      cursor: page1.nextCursor,
      limit: 2,
    })

    expect(page2.actions.map(a => [a.kind, a.id])).toEqual([
      [ModerationActionKind.Ban, banB],
      [ModerationActionKind.Unban, unbanD],
    ])
    expect(page2.nextCursor).toBeUndefined()

    // Bans sort below unbans at the same time, so the ban at the cursor's time is still to come
    const bans = queryFor(queries, ModerationActionKind.Ban)
    expect(
      boundValues(
        bans,
        /\(b\.start_time AT TIME ZONE 'UTC'\) <= \(TIMESTAMPTZ 'epoch' \+ \$(\d+)::int8/,
      ),
    ).toEqual(['2000000'])
    expect(boundValues(bans, TARGET_CONDITIONS[ModerationActionKind.Ban])).toEqual([TARGET, TARGET])

    // Unbans resume after the cursor's own row
    const unbans = queryFor(queries, ModerationActionKind.Unban)
    expect(
      boundValues(
        unbans,
        /\(b\.unbanned_at, b\.id\) < \(\(TIMESTAMPTZ 'epoch' \+ \$(\d+)::int8 \* INTERVAL '1 microsecond'\), \$(\d+)::uuid\)/,
      ),
    ).toEqual(['2000000', unbanC])
    expect(boundValues(unbans, TARGET_CONDITIONS[ModerationActionKind.Unban])).toEqual([
      TARGET,
      TARGET,
    ])
  })
})
