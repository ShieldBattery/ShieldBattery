import { describe, expect, test, vi } from 'vitest'
import { BanReasonKind } from '../../../common/users/ban-reasons'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { BanSource } from '../../../common/users/user-network'
import { DbClient } from '../db'
import { banUsers } from './ban-models'

const TARGET = makeSbUserId(7)
const LINKED = makeSbUserId(8)
const END_TIME = new Date('9001-01-01T00:00:00.000Z')

/* eslint-disable eslint-core/camelcase */
function storedRow(id: string, userId: number, cascadedFrom: number | null) {
  return {
    id,
    user_id: userId,
    start_time: new Date(),
    end_time: END_TIME,
    banned_by: 1,
    reason: 'Cheating or exploiting',
    reason_kind: BanReasonKind.Cheating,
    admin_notes: 'Confirmed with replays',
    source: BanSource.Admin,
    cascaded_from: cascadedFrom,
    game_id: null,
    game_report_id: null,
    unbanned_by: null,
    unbanned_at: null,
    unban_reason: null,
  }
}
/* eslint-enable eslint-core/camelcase */

describe('users/ban-models/banUsers', () => {
  test('writes the reason preset and admin notes to the target and linked accounts', async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [storedRow('linked-ban', LINKED, TARGET), storedRow('target-ban', TARGET, null)],
    })

    const bans = await banUsers(
      {
        users: [LINKED, TARGET],
        target: TARGET,
        bannedBy: makeSbUserId(1),
        endTime: END_TIME,
        reason: 'Cheating or exploiting',
        reasonKind: BanReasonKind.Cheating,
        adminNotes: 'Confirmed with replays',
        source: BanSource.Admin,
      },
      { query } as unknown as DbClient,
    )

    const { text, values } = query.mock.calls[0][0] as { text: string; values: unknown[] }
    // Every row unnested from the per-user arrays gets the same kind, notes and source
    const match =
      /\(user_id, start_time, end_time, banned_by, reason, reason_kind, admin_notes, source,\s+cascaded_from, game_id, game_report_id\)\s+SELECT t\.\*, \$(\d+)::text, \$(\d+)::text, \$(\d+),/.exec(
        text,
      )
    expect(match).not.toBeNull()
    const [kind, notes, source] = match!.slice(1).map(n => values[Number(n) - 1])
    expect(kind).toBe(BanReasonKind.Cheating)
    expect(notes).toBe('Confirmed with replays')
    expect(source).toBe(BanSource.Admin)
    expect(values).toContainEqual(['Cheating or exploiting', 'Cheating or exploiting'])

    expect(bans).toEqual([
      expect.objectContaining({
        userId: LINKED,
        cascadedFrom: TARGET,
        reason: 'Cheating or exploiting',
        reasonKind: BanReasonKind.Cheating,
        adminNotes: 'Confirmed with replays',
      }),
      expect.objectContaining({
        userId: TARGET,
        cascadedFrom: undefined,
        reason: 'Cheating or exploiting',
        reasonKind: BanReasonKind.Cheating,
        adminNotes: 'Confirmed with replays',
      }),
    ])
  })

  test('stores no kind or notes for a ban given neither', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] })

    await banUsers(
      {
        users: [TARGET],
        target: TARGET,
        endTime: END_TIME,
        reason: 'Legacy reason',
        source: BanSource.Admin,
      },
      { query } as unknown as DbClient,
    )

    const { text, values } = query.mock.calls[0][0] as { text: string; values: unknown[] }
    const match = /SELECT t\.\*, \$(\d+)::text, \$(\d+)::text,/.exec(text)
    expect(match).not.toBeNull()
    expect(match!.slice(1).map(n => values[Number(n) - 1])).toEqual([null, null])
  })
})
