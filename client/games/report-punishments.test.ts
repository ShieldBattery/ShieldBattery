import { describe, expect, test } from 'vitest'
import { RestrictionKind, RestrictionReason } from '../../common/users/restrictions'
import { makeSbUserId } from '../../common/users/sb-user-id'
import {
  BanHistoryEntryJson,
  BanSource,
  UserRestrictionHistoryJson,
} from '../../common/users/user-network'
import { GameReportReason, GameReportResolution } from '../gql/graphql'
import {
  activePunishmentLabel,
  activePunishments,
  initialPunishment,
  punishmentsForReport,
  punishmentStatus,
  reasonForPickedKind,
  resolutionForPunishedRole,
  resolvesReportByDefault,
} from './report-punishments'

const REPORT_ID = '11111111-2222-4333-8444-555555555555'
const OTHER_REPORT_ID = '99999999-2222-4333-8444-555555555555'
const REPORTED = makeSbUserId(3)
const REPORTER = makeSbUserId(9)
const LINKED = makeSbUserId(42)
const ADMIN = makeSbUserId(1)

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 8, 12, 40)

function ban(overrides: Partial<BanHistoryEntryJson>): BanHistoryEntryJson {
  return {
    id: 'ban',
    userId: REPORTED,
    bannedBy: ADMIN,
    startTime: NOW - HOUR,
    endTime: NOW + 3 * DAY,
    source: BanSource.Admin,
    ...overrides,
  }
}

function restriction(overrides: Partial<UserRestrictionHistoryJson>): UserRestrictionHistoryJson {
  return {
    id: 'restriction',
    userId: REPORTED,
    kind: RestrictionKind.Chat,
    restrictedBy: ADMIN,
    startTime: NOW - HOUR,
    endTime: NOW + 3 * DAY,
    ...overrides,
  }
}

describe('client/games/report-punishments', () => {
  test('initialPunishment picks a restriction matching the report reason, never a ban', () => {
    expect(initialPunishment('reported', GameReportReason.AbusiveChat)).toEqual({
      kind: RestrictionKind.Chat,
      reason: RestrictionReason.Toxicity,
    })
    expect(initialPunishment('reported', GameReportReason.Cheating)).toEqual({
      kind: RestrictionKind.Matchmaking,
      reason: RestrictionReason.Cheating,
    })
    expect(initialPunishment('reported', GameReportReason.Griefing)).toEqual({
      kind: RestrictionKind.Matchmaking,
      reason: RestrictionReason.Griefing,
    })
    expect(initialPunishment('reported', GameReportReason.Abandoning)).toEqual({
      kind: RestrictionKind.Matchmaking,
      reason: RestrictionReason.LeftGame,
    })
    expect(initialPunishment('reported', GameReportReason.Other)).toEqual({
      kind: RestrictionKind.Chat,
      reason: RestrictionReason.Other,
    })
  })

  test('initialPunishment gives a reporter a reporting restriction, which takes no reason', () => {
    for (const reason of Object.values(GameReportReason)) {
      expect(initialPunishment('reporter', reason)).toEqual({
        kind: RestrictionKind.Reporting,
        reason: undefined,
      })
    }
  })

  test('reasonForPickedKind keeps, restores or resets the reason', () => {
    const initial = initialPunishment('reported', GameReportReason.AbusiveChat)

    // Picking the selected kind again keeps whatever reason the moderator chose
    expect(
      reasonForPickedKind({
        kind: RestrictionKind.Chat,
        currentKind: RestrictionKind.Chat,
        currentReason: RestrictionReason.HateSpeech,
        initial,
      }),
    ).toBe(RestrictionReason.HateSpeech)
    // Going back to the report's kind restores the report's reason, not the first preset
    expect(
      reasonForPickedKind({
        kind: RestrictionKind.Chat,
        currentKind: RestrictionKind.Matchmaking,
        currentReason: RestrictionReason.Cheating,
        initial,
      }),
    ).toBe(RestrictionReason.Toxicity)
    expect(
      reasonForPickedKind({
        kind: RestrictionKind.Chat,
        currentKind: 'ban',
        currentReason: undefined,
        initial,
      }),
    ).toBe(RestrictionReason.Toxicity)
    // Any other kind starts on its first preset
    expect(
      reasonForPickedKind({
        kind: RestrictionKind.AvatarUpload,
        currentKind: RestrictionKind.Chat,
        currentReason: RestrictionReason.Toxicity,
        initial,
      }),
    ).toBe(RestrictionReason.InappropriateContent)
    // Kinds without reasons have none
    expect(
      reasonForPickedKind({
        kind: RestrictionKind.Reporting,
        currentKind: RestrictionKind.Chat,
        currentReason: RestrictionReason.Toxicity,
        initial,
      }),
    ).toBeUndefined()
  })

  test('resolutionForPunishedRole', () => {
    expect(resolutionForPunishedRole('reported')).toBe(GameReportResolution.Actioned)
    expect(resolutionForPunishedRole('reporter')).toBe(GameReportResolution.Abusive)
  })

  describe('resolvesReportByDefault', () => {
    test('a reported player is always resolved', () => {
      expect(resolvesReportByDefault('reported', RestrictionKind.Chat)).toBe(true)
      expect(resolvesReportByDefault('reported', 'ban')).toBe(true)
    })

    test('a reporter is resolved only for a reporting restriction', () => {
      expect(resolvesReportByDefault('reporter', RestrictionKind.Reporting)).toBe(true)
      expect(resolvesReportByDefault('reporter', RestrictionKind.Chat)).toBe(false)
      expect(resolvesReportByDefault('reporter', 'ban')).toBe(false)
    })
  })

  test("punishmentsForReport keeps the report's own rows, newest first", () => {
    const result = punishmentsForReport(
      REPORT_ID,
      [REPORTED, REPORTER],
      [
        {
          bans: [
            ban({ id: 'b1', gameReportId: REPORT_ID, startTime: NOW - 2 * DAY }),
            ban({ id: 'b-other', gameReportId: OTHER_REPORT_ID }),
            ban({ id: 'b-none' }),
          ],
          restrictions: [
            restriction({ id: 'r1', gameReportId: REPORT_ID, startTime: NOW - DAY }),
            restriction({ id: 'r-other', gameReportId: OTHER_REPORT_ID }),
          ],
        },
        {
          bans: [],
          restrictions: [
            restriction({
              id: 'r2',
              userId: REPORTER,
              kind: RestrictionKind.Reporting,
              gameReportId: REPORT_ID,
              startTime: NOW - HOUR,
            }),
          ],
        },
      ],
    )

    expect(result.map(p => `${p.type}:${p.entry.id}`)).toEqual([
      'restriction:r2',
      'restriction:r1',
      'ban:b1',
    ])
  })

  test("punishmentsForReport drops bans cascaded from the other player's listed ban", () => {
    const result = punishmentsForReport(
      REPORT_ID,
      [REPORTED, REPORTER],
      [
        { bans: [ban({ id: 'direct', gameReportId: REPORT_ID })], restrictions: [] },
        {
          bans: [
            ban({
              id: 'cascade',
              userId: REPORTER,
              cascadedFrom: REPORTED,
              gameReportId: REPORT_ID,
            }),
            ban({
              id: 'from-elsewhere',
              userId: REPORTER,
              cascadedFrom: LINKED,
              gameReportId: REPORT_ID,
            }),
          ],
          restrictions: [],
        },
      ],
    )

    expect(result.map(p => p.entry.id).sort()).toEqual(['direct', 'from-elsewhere'])
  })

  test('punishmentsForReport lists a row once even if it shows up in two histories', () => {
    const entry = ban({ id: 'dupe', gameReportId: REPORT_ID })
    const result = punishmentsForReport(
      REPORT_ID,
      [REPORTED, REPORTER],
      [
        { bans: [entry], restrictions: [] },
        { bans: [entry], restrictions: [] },
      ],
    )
    expect(result).toHaveLength(1)
  })

  test('punishmentStatus', () => {
    expect(punishmentStatus({ type: 'ban', entry: ban({}) }, NOW)).toEqual({
      status: 'active',
      endTime: NOW + 3 * DAY,
    })
    expect(punishmentStatus({ type: 'ban', entry: ban({ endTime: NOW - 1 }) }, NOW)).toEqual({
      status: 'ended',
    })
    expect(
      punishmentStatus(
        { type: 'ban', entry: ban({ unbannedBy: ADMIN, unbannedAt: NOW - 10 }) },
        NOW,
      ),
    ).toEqual({ status: 'lifted', liftedBy: ADMIN, liftedAt: NOW - 10 })
    expect(
      punishmentStatus(
        { type: 'restriction', entry: restriction({ liftedAt: NOW - 10, endTime: NOW - 10 }) },
        NOW,
      ),
    ).toEqual({ status: 'lifted', liftedBy: undefined, liftedAt: NOW - 10 })
  })

  test('activePunishments puts a ban first, then the latest-ending restriction per kind', () => {
    const result = activePunishments(
      {
        bans: [ban({ endTime: NOW + DAY }), ban({ endTime: NOW + 2 * DAY })],
        restrictions: [
          restriction({ kind: RestrictionKind.Chat, endTime: NOW + 5 * DAY }),
          restriction({ kind: RestrictionKind.Chat, endTime: NOW + 7 * DAY }),
          restriction({ kind: RestrictionKind.Matchmaking, endTime: NOW + 9 * DAY }),
        ],
      },
      NOW,
    )

    expect(result).toEqual([
      { kind: 'ban', endTime: NOW + 2 * DAY },
      { kind: RestrictionKind.Matchmaking, endTime: NOW + 9 * DAY },
    ])
  })

  test('activePunishments skips lifted and ended punishments', () => {
    const result = activePunishments(
      {
        bans: [ban({ unbannedAt: NOW - 10 }), ban({ endTime: NOW - 10 })],
        restrictions: [
          restriction({ liftedAt: NOW - 10 }),
          restriction({ kind: RestrictionKind.Reporting, endTime: NOW + DAY }),
          restriction({ kind: RestrictionKind.Chat, endTime: NOW + 2 * DAY }),
          restriction({ kind: RestrictionKind.AvatarUpload, endTime: NOW + 3 * DAY }),
        ],
      },
      NOW,
    )

    expect(result).toEqual([
      { kind: RestrictionKind.AvatarUpload, endTime: NOW + 3 * DAY },
      { kind: RestrictionKind.Chat, endTime: NOW + 2 * DAY },
    ])
  })

  test('activePunishments counts a punishment applied after a stale `now`', () => {
    expect(
      activePunishments(
        { bans: [], restrictions: [restriction({ startTime: NOW + 30_000, endTime: NOW + DAY })] },
        NOW,
      ),
    ).toEqual([{ kind: RestrictionKind.Chat, endTime: NOW + DAY }])
  })

  test('activePunishmentLabel', () => {
    const formatDate = (time: number) => `<${time}>`
    expect(activePunishmentLabel({ kind: 'ban', endTime: 5 }, formatDate)).toBe('Banned until <5>')
    expect(
      activePunishmentLabel({ kind: RestrictionKind.AvatarUpload, endTime: 5 }, formatDate),
    ).toBe('Avatar upload restricted until <5>')
    expect(
      activePunishmentLabel(
        { kind: RestrictionKind.Chat, endTime: Date.UTC(9001, 0, 1) },
        formatDate,
      ),
    ).toBe('Chat restricted permanently')
  })
})
