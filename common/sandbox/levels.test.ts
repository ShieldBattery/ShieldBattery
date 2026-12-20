import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import {
  getAllDivisionsWithBounds,
  getDivisionColor,
  MatchmakingDivision,
  POINTS_FOR_RATING_TARGET_FACTOR,
} from '../matchmaking'
import { ALL_LEVEL_TIERS, LevelTier } from './scenario'

const LEVELS_SOURCE = path.join(__dirname, '..', '..', 'game', 'src', 'sandbox_levels.rs')

interface ParsedTier {
  tier: LevelTier
  points: number
  color: string
}

interface ParsedLevels {
  factor: number
  tiers: ParsedTier[]
}

/** Reads the ladder constants out of the text of the game's `sandbox_levels.rs`. */
function parseLevelsSource(text: string): ParsedLevels {
  const factor = /pub const POINTS_FOR_RATING_TARGET_FACTOR: u32 = (\d+);/.exec(text)
  if (!factor) {
    throw new Error('The points for rating factor is not in the source.')
  }
  const tiers = Array.from(
    text.matchAll(/\(LevelTier::(\w+), (\d+), 0x([0-9A-Fa-f]{6})\)/g),
    ([, name, points, color]) => ({
      tier: name.toLowerCase() as LevelTier,
      points: Number(points),
      color: color.toLowerCase(),
    }),
  )
  return { factor: Number(factor[1]), tiers }
}

const SOURCE_TEXT = `
pub const POINTS_FOR_RATING_TARGET_FACTOR: u32 = 4;
const TIERS: [(LevelTier, u32, u32); 6] = [
    (LevelTier::Bronze, 0, 0xBD7956),
    (LevelTier::Silver, 2400, 0x9CA1A3),
    (LevelTier::Gold, 5600, 0xD5BF6D),
    (LevelTier::Platinum, 6560, 0x72CBF4),
    (LevelTier::Diamond, 7520, 0xB96CED),
    (LevelTier::Champion, 8480, 0xF27537),
];
`

const FIRST_DIVISION: Record<LevelTier, MatchmakingDivision> = {
  bronze: MatchmakingDivision.Bronze1,
  silver: MatchmakingDivision.Silver1,
  gold: MatchmakingDivision.Gold1,
  platinum: MatchmakingDivision.Platinum1,
  diamond: MatchmakingDivision.Diamond1,
  champion: MatchmakingDivision.Champion,
}

const DIVISIONS = getAllDivisionsWithBounds(true, { bonusPool: 0, tableVersion: 2 })

function divisionBounds(division: MatchmakingDivision) {
  const bounds = DIVISIONS.find(([d]) => d === division)
  if (!bounds) {
    throw new Error(`No bounds for ${division}`)
  }
  return bounds
}

/** What `parseLevelsSource` has to read for the ladder constants of the app. */
function expectMatchesLadder(parsed: ParsedLevels) {
  expect(parsed.factor).toBe(POINTS_FOR_RATING_TARGET_FACTOR)
  expect(parsed.tiers.map(t => t.tier)).toEqual(ALL_LEVEL_TIERS)
  for (const { tier, points, color } of parsed.tiers) {
    const division = FIRST_DIVISION[tier]
    expect(points, `${tier} points`).toBe(divisionBounds(division)[1])
    expect(color, `${tier} color`).toBe(getDivisionColor(division).replace('#', '').toLowerCase())
  }
}

describe('common/sandbox/levels', () => {
  test('the tiers start where the first division of each does, with no gap between them', () => {
    const lastDivision: Record<LevelTier, MatchmakingDivision> = {
      bronze: MatchmakingDivision.Bronze3,
      silver: MatchmakingDivision.Silver3,
      gold: MatchmakingDivision.Gold3,
      platinum: MatchmakingDivision.Platinum3,
      diamond: MatchmakingDivision.Diamond3,
      champion: MatchmakingDivision.Champion,
    }
    ALL_LEVEL_TIERS.slice(0, -1).forEach((tier, i) => {
      const next = ALL_LEVEL_TIERS[i + 1]
      expect(divisionBounds(lastDivision[tier])[2], `${tier} to ${next}`).toBe(
        divisionBounds(FIRST_DIVISION[next])[1],
      )
    })
    expect(divisionBounds(FIRST_DIVISION.bronze)[1]).toBe(0)
  })

  test('the source text of the table is read', () => {
    const parsed = parseLevelsSource(SOURCE_TEXT)
    expect(parsed.factor).toBe(4)
    expect(parsed.tiers).toEqual([
      { tier: 'bronze', points: 0, color: 'bd7956' },
      { tier: 'silver', points: 2400, color: '9ca1a3' },
      { tier: 'gold', points: 5600, color: 'd5bf6d' },
      { tier: 'platinum', points: 6560, color: '72cbf4' },
      { tier: 'diamond', points: 7520, color: 'b96ced' },
      { tier: 'champion', points: 8480, color: 'f27537' },
    ])
  })

  test('the source text of the table matches the ladder of the app', () => {
    expectMatchesLadder(parseLevelsSource(SOURCE_TEXT))
  })

  test.skipIf(!existsSync(LEVELS_SOURCE))("the game's table matches the ladder of the app", () => {
    expectMatchesLadder(parseLevelsSource(readFileSync(LEVELS_SOURCE, 'utf8')))
  })
})
