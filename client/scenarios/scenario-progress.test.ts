import { describe, expect, test } from 'vitest'
import { makeSbScenarioId, ScenarioProgressJson } from '../../common/sandbox/scenario-api'
import { shownProgress } from './scenario-progress'

const ID = makeSbScenarioId('f2711872-03ac-4b64-8059-b596a3ab0d5e')

function row(version: number, extra: Partial<ScenarioProgressJson> = {}): ScenarioProgressJson {
  return { scenarioId: ID, version, attempts: 1, passes: 0, lastPlayedAt: version * 1000, ...extra }
}

const GOLD = { value: 100, tier: 'gold' as const, mmr: 1500 }
const SILVER = { value: 200, tier: 'silver' as const, mmr: 900 }

describe('client/scenarios/scenario-progress', () => {
  test('shows nothing without progress', () => {
    expect(shownProgress(2, [])).toEqual({
      row: undefined,
      best: undefined,
      lastPlayedAt: undefined,
    })
  })

  test("shows the current version's row and best", () => {
    const current = row(2, { passes: 1, best: GOLD })
    const shown = shownProgress(2, [row(1, { best: SILVER }), current])
    expect(shown.row).toBe(current)
    expect(shown.best).toEqual({ best: GOLD, version: 2 })
    expect(shown.lastPlayedAt).toBe(2000)
  })

  test('falls back to the newest older version where the current one has nothing', () => {
    const shown = shownProgress(3, [row(1, { best: GOLD }), row(2, { best: SILVER })])
    expect(shown.row?.version).toBe(2)
    expect(shown.best).toEqual({ best: SILVER, version: 2 })
  })

  test('takes an older best where the current version has attempts but no best yet', () => {
    const shown = shownProgress(2, [row(1, { best: GOLD }), row(2)])
    expect(shown.row?.version).toBe(2)
    expect(shown.best).toEqual({ best: GOLD, version: 1 })
  })
})
