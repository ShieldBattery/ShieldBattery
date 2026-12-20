import { TFunction } from 'i18next'
import {
  MatchmakingDivision,
  POINTS_FOR_RATING_TARGET_FACTOR,
  pointsToMatchmakingDivision,
} from '../../common/matchmaking'
import { AssignedRaceChar, raceCharToLabel } from '../../common/races'
import {
  FailGoal,
  HeadlineMetric,
  LevelTier,
  PassGoal,
  SandboxScenario,
} from '../../common/sandbox/scenario'
import { ScenarioVisibility } from '../../common/sandbox/scenario-api'

/** Game frames in a second of game time, as scenario goals and levels count them. */
const FRAMES_PER_SECOND = 24

/** Formats a number of game frames as game time: `m:ss`, or `h:mm:ss` from an hour up. */
export function framesToGameTime(frames: number): string {
  const totalSeconds = Math.floor(Math.max(0, frames) / FRAMES_PER_SECOND)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const ss = String(seconds).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${ss}` : `${minutes}:${ss}`
}

/** Whether a headline metric counts game time rather than minerals and gas. */
export function isTimeMetric(metric: HeadlineMetric): boolean {
  return metric === 'timeTaken' || metric === 'timeSurvived'
}

/** A headline value as the game shows it: a game time, or a number of minerals and gas. */
export function formatHeadlineValue(
  metric: HeadlineMetric,
  value: number,
  formatNumber: (value: number) => string,
): string {
  return isTimeMetric(metric) ? framesToGameTime(value) : formatNumber(value)
}

export function headlineLabel(metric: HeadlineMetric, t: TFunction): string {
  switch (metric) {
    case 'timeTaken':
      return t('scenarios.headline.timeTaken', 'Time taken')
    case 'valueLost':
      return t('scenarios.headline.valueLost', 'Value lost')
    case 'valueKilled':
      return t('scenarios.headline.valueKilled', 'Enemy value killed')
    case 'mined':
      return t('scenarios.headline.mined', 'Resources mined')
    case 'timeSurvived':
      return t('scenarios.headline.timeSurvived', 'Time survived')
    default:
      return metric satisfies never
  }
}

export function levelTierLabel(tier: LevelTier, t: TFunction): string {
  switch (tier) {
    case 'bronze':
      return t('scenarios.level.bronze', 'Bronze')
    case 'silver':
      return t('scenarios.level.silver', 'Silver')
    case 'gold':
      return t('scenarios.level.gold', 'Gold')
    case 'platinum':
      return t('scenarios.level.platinum', 'Platinum')
    case 'diamond':
      return t('scenarios.level.diamond', 'Diamond')
    case 'champion':
      return t('scenarios.level.champion', 'Champion')
    default:
      return tier satisfies never
  }
}

/**
 * The ladder division whose icon a level is shown with: the one a solo ladder player with the
 * level's MMR settles in, as the game places levels on the ladder's divisions.
 */
export function levelDivision(mmr: number): MatchmakingDivision {
  return pointsToMatchmakingDivision(true, mmr * POINTS_FOR_RATING_TARGET_FACTOR, { bonusPool: 0 })
}

/** "Zerg vs Terran", "Zerg vs Terran, Protoss", or just "Zerg" with no opponents. */
export function matchupText(
  race: AssignedRaceChar,
  opponentRaces: ReadonlyArray<AssignedRaceChar>,
  t: TFunction,
): string {
  if (!opponentRaces.length) {
    return raceCharToLabel(race, t)
  }
  return t('scenarios.matchup', '{{race}} vs {{opponents}}', {
    race: raceCharToLabel(race, t),
    opponents: opponentRaces.map(r => raceCharToLabel(r, t)).join(', '),
  })
}

export function visibilityLabel(visibility: ScenarioVisibility, t: TFunction): string {
  switch (visibility) {
    case ScenarioVisibility.Unlisted:
      return t('scenarios.visibility.unlisted', 'Unlisted')
    case ScenarioVisibility.Public:
      return t('scenarios.visibility.public', 'Public')
    case ScenarioVisibility.Official:
      return t('scenarios.visibility.official', 'Official')
    default:
      return visibility satisfies never
  }
}

function areaName(scenario: SandboxScenario, area: number, t: TFunction): string {
  return scenario.areas?.[area]?.name || t('scenarios.goals.theArea', 'the area')
}

/** What a goal asks, in the words the game's goal list uses. */
export function goalText(
  goal: PassGoal | FailGoal,
  scenario: SandboxScenario,
  t: TFunction,
  formatNumber: (value: number) => string,
): string {
  const units = goal.label || t('scenarios.goals.units', 'Units')
  switch (goal.kind) {
    case 'kill':
      return t('scenarios.goals.kill', '{{units}} to kill: {{number}}', {
        units,
        number: formatNumber(goal.count),
      })
    case 'have': {
      const text = t('scenarios.goals.have', '{{units}} to have: {{number}}', {
        units,
        number: formatNumber(goal.count),
      })
      return goal.byFrame !== undefined
        ? t('scenarios.goals.byTime', '{{goal}} by {{time}}', {
            goal: text,
            time: framesToGameTime(goal.byFrame),
          })
        : text
    }
    case 'reach':
      return t('scenarios.goals.reach', '{{units}} in {{area}}: {{number}}', {
        units,
        area: areaName(scenario, goal.area, t),
        number: formatNumber(goal.count),
      })
    case 'spot':
      return t('scenarios.goals.spot', 'Spot {{units}}', {
        units: goal.label || t('scenarios.goals.aUnit', 'a unit'),
      })
    case 'gather': {
      const text = t('scenarios.goals.gather', '{{resource}} to gather: {{number}}', {
        resource:
          goal.resource === 'gas'
            ? t('scenarios.goals.gas', 'Gas')
            : t('scenarios.goals.minerals', 'Minerals'),
        number: formatNumber(goal.amount),
      })
      return goal.byFrame !== undefined
        ? t('scenarios.goals.byTime', '{{goal}} by {{time}}', {
            goal: text,
            time: framesToGameTime(goal.byFrame),
          })
        : text
    }
    case 'survive':
      return t('scenarios.goals.survive', 'Last until {{time}}', {
        time: framesToGameTime(goal.untilFrame),
      })
    case 'loseMoreThan':
      return goal.count === 0
        ? t('scenarios.goals.loseNone', '{{units}} lost: none', { units })
        : t('scenarios.goals.lose', '{{units}} lost: at most {{number}}', {
            units,
            number: formatNumber(goal.count),
          })
    case 'enemyEnters': {
      const text = t('scenarios.goals.enemyEnters', 'Keep enemies out of {{area}}', {
        area: areaName(scenario, goal.area, t),
      })
      return goal.byFrame !== undefined
        ? t('scenarios.goals.untilTime', '{{goal}} until {{time}}', {
            goal: text,
            time: framesToGameTime(goal.byFrame),
          })
        : text
    }
    case 'timeRunsOut':
      return t('scenarios.goals.timeLimit', 'Time limit: {{time}}', {
        time: framesToGameTime(goal.frame),
      })
    default:
      return goal satisfies never
  }
}
