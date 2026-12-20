import { TFunction } from 'i18next'
import { describe, expect, test } from 'vitest'
import { MatchmakingDivision } from '../../common/matchmaking'
import { SandboxScenario } from '../../common/sandbox/scenario'
import {
  formatHeadlineValue,
  framesToGameTime,
  goalText,
  levelDivision,
  matchupText,
} from './scenario-text'

/** Returns each string's default text with its `{{placeholders}}` filled in. */
const t = ((_key: string, defaultOrOptions: unknown, maybeOptions?: Record<string, unknown>) => {
  const options = (
    typeof defaultOrOptions === 'object' ? defaultOrOptions : (maybeOptions ?? {})
  ) as Record<string, unknown>
  const text =
    typeof defaultOrOptions === 'string' ? defaultOrOptions : String(options.defaultValue)
  return text.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options[name] ?? ''))
}) as unknown as TFunction

const format = (value: number) => String(value)

const SCENARIO = { areas: [{ name: 'Natural', left: 0, top: 0, right: 1, bottom: 1 }] } as Pick<
  SandboxScenario,
  'areas'
> as SandboxScenario

describe('client/scenarios/scenario-text', () => {
  test('framesToGameTime counts 24 frames a second', () => {
    expect(framesToGameTime(0)).toBe('0:00')
    expect(framesToGameTime(24 * 75)).toBe('1:15')
    expect(framesToGameTime(24 * 3725)).toBe('1:02:05')
  })

  test('formatHeadlineValue shows times as times and the rest as numbers', () => {
    expect(formatHeadlineValue('timeTaken', 24 * 90, format)).toBe('1:30')
    expect(formatHeadlineValue('valueLost', 450, format)).toBe('450')
  })

  test('levelDivision places MMR on the solo ladder', () => {
    expect(levelDivision(0)).toBe(MatchmakingDivision.Bronze1)
    expect(levelDivision(1400)).toBe(MatchmakingDivision.Gold1)
    expect(levelDivision(2200)).toBe(MatchmakingDivision.Champion)
  })

  test('matchupText', () => {
    expect(matchupText('z', ['t'], t)).toBe('Zerg vs Terran')
    expect(matchupText('p', ['t', 'z'], t)).toBe('Protoss vs Terran, Zerg')
    expect(matchupText('t', [], t)).toBe('Terran')
  })

  test('goalText words goals as the game lists them', () => {
    expect(
      goalText({ kind: 'kill', owner: 1, count: 8, label: 'Marines' }, SCENARIO, t, format),
    ).toBe('Marines to kill: 8')
    expect(goalText({ kind: 'reach', area: 0, count: 2 }, SCENARIO, t, format)).toBe(
      'Units in Natural: 2',
    )
    expect(goalText({ kind: 'loseMoreThan', count: 0 }, SCENARIO, t, format)).toBe(
      'Units lost: none',
    )
    expect(goalText({ kind: 'timeRunsOut', frame: 24 * 60 }, SCENARIO, t, format)).toBe(
      'Time limit: 1:00',
    )
    expect(
      goalText(
        { kind: 'gather', resource: 'gas', amount: 100, byFrame: 24 * 120 },
        SCENARIO,
        t,
        format,
      ),
    ).toBe('Gas to gather: 100 by 2:00')
  })
})
