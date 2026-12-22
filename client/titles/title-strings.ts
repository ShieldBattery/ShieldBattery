import { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { ProgressMetric, ProgressValues, UPSET_RATING_GAP } from '../../common/progress'
import {
  getTitleProgress,
  isTitleId,
  TitleDefinition,
  TitleDivision,
  TitleId,
  TitleProgress,
  TitleRequirement,
} from '../../common/titles'
import { listFormat, numberFormat, useFormat } from '../i18n/locale-formats'

const HOUR_MS = 60 * 60 * 1000

const countFormat = numberFormat()
const requirementListFormat = listFormat({ type: 'conjunction' })

/**
 * Returns the display name of a title, or an empty string for an id this build doesn't know.
 * `created` is the holder's account creation timestamp, which the `established` title shows the
 * year of.
 */
export function getTitleName(id: string, t: TFunction, created?: number): string {
  if (!isTitleId(id)) {
    return ''
  }

  switch (id) {
    case 'novice':
      return t('users.titles.novice', 'Novice')
    case 'additionalPylons':
      return t('titles.names.additionalPylons', 'Additional Pylons')
    case 'enTaroAdun':
      return t('titles.names.enTaroAdun', 'En Taro Adun')
    case 'stormCaller':
      return t('titles.names.stormCaller', 'Storm Caller')
    case 'powerOverwhelming':
      return t('titles.names.powerOverwhelming', 'Power Overwhelming')
    case 'khalasChosen':
      return t('titles.names.khalasChosen', "Khala's Chosen")
    case 'executor':
      return t('titles.names.executor', 'Executor')
    case 'spawnMoreOverlords':
      return t('titles.names.spawnMoreOverlords', 'Spawn More Overlords')
    case 'lingFlood':
      return t('titles.names.lingFlood', 'Ling Flood')
    case 'mutaStacker':
      return t('titles.names.mutaStacker', 'Muta Stacker')
    case 'darkSwarm':
      return t('titles.names.darkSwarm', 'Dark Swarm')
    case 'hiveMind':
      return t('titles.names.hiveMind', 'Hive Mind')
    case 'cerebrate':
      return t('titles.names.cerebrate', 'Cerebrate')
    case 'supplyBlocked':
      return t('titles.names.supplyBlocked', 'Supply Blocked')
    case 'stimJunkie':
      return t('titles.names.stimJunkie', 'Stim Junkie')
    case 'spiderMiner':
      return t('titles.names.spiderMiner', 'Spider Miner')
    case 'siegeMode':
      return t('titles.names.siegeMode', 'Siege Mode')
    case 'nuclearLaunchDetected':
      return t('titles.names.nuclearLaunchDetected', 'Nuclear Launch Detected')
    case 'magistrate':
      return t('titles.names.magistrate', 'Magistrate')
    case 'coinFlip':
      return t('titles.names.coinFlip', 'Coin Flip')
    case 'wildcard':
      return t('titles.names.wildcard', 'Wildcard')
    case 'identityCrisis':
      return t('titles.names.identityCrisis', 'Identity Crisis')
    case 'agentOfChaos':
      return t('titles.names.agentOfChaos', 'Agent of Chaos')
    case 'chimera':
      return t('titles.names.chimera', 'Chimera')
    case 'xelNaga':
      return t('titles.names.xelNaga', "Xel'Naga")
    case 'dabbler':
      return t('titles.names.dabbler', 'Dabbler')
    case 'offRacer':
      return t('titles.names.offRacer', 'Off-Racer')
    case 'tripleThreat':
      return t('titles.names.tripleThreat', 'Triple Threat')
    case 'triumvirate':
      return t('titles.names.triumvirate', 'Triumvirate')
    case 'initiate':
      return t('titles.names.initiate', 'Initiate')
    case 'contender':
      return t('titles.names.contender', 'Contender')
    case 'skirmisher':
      return t('titles.names.skirmisher', 'Skirmisher')
    case 'tactician':
      return t('titles.names.tactician', 'Tactician')
    case 'virtuoso':
      return t('titles.names.virtuoso', 'Virtuoso')
    case 'gosu':
      return t('titles.names.gosu', 'Gosu')
    case 'onTheBoard':
      return t('titles.names.onTheBoard', 'On the Board')
    case 'upAndComer':
      return t('titles.names.upAndComer', 'Up-and-Comer')
    case 'ace':
      return t('titles.names.ace', 'Ace')
    case 'leagueMenace':
      return t('titles.names.leagueMenace', 'League Menace')
    case 'finalBoss':
      return t('titles.names.finalBoss', 'Final Boss')
    case 'giantKiller':
      return t('titles.names.giantKiller', 'Giant Killer')
    case 'cartographer':
      return t('titles.names.cartographer', 'Cartographer')
    case 'grandTour':
      return t('titles.names.grandTour', 'Grand Tour')
    case 'loneWolf':
      return t('titles.names.loneWolf', 'Lone Wolf')
    case 'gladiator':
      return t('titles.names.gladiator', 'Gladiator')
    case 'wingman':
      return t('titles.names.wingman', 'Wingman')
    case 'bigGameHunter':
      return t('titles.names.bigGameHunter', 'Big Game Hunter')
    case 'freeForAllStar':
      return t('titles.names.freeForAllStar', 'Free-for-All-Star')
    case 'funMapFanatic':
      return t('titles.names.funMapFanatic', 'Fun Map Fanatic')
    case 'freshMeat':
      return t('titles.names.freshMeat', 'Fresh Meat')
    case 'oneMoreGame':
      return t('titles.names.oneMoreGame', 'One More Game')
    case 'battleTested':
      return t('titles.names.battleTested', 'Battle-Tested')
    case 'ggNoRe':
      return t('titles.names.ggNoRe', 'gg no re')
    case 'oldHabits':
      return t('titles.names.oldHabits', 'Old Habits')
    case 'broodWarLifer':
      return t('titles.names.broodWarLifer', 'Brood War Lifer')
    case 'clockedIn':
      return t('titles.names.clockedIn', 'Clocked In')
    case 'overtime':
      return t('titles.names.overtime', 'Overtime')
    case 'noLifer':
      return t('titles.names.noLifer', 'No-Lifer')
    case 'touchGrass':
      return t('titles.names.touchGrass', 'Touch Grass')
    case 'established':
      return t('titles.names.established', {
        defaultValue: 'Est. {{year}}',
        year: new Date(created ?? Date.now()).getFullYear(),
      })
    case 'seasonTicketHolder':
      return t('titles.names.seasonTicketHolder', 'Season Ticket Holder')
    case 'oldGuard':
      return t('titles.names.oldGuard', 'Old Guard')
    case 'cheesemonger':
      return t('titles.names.cheesemonger', 'Cheesemonger')
    case 'minedOut':
      return t('titles.names.minedOut', 'Mined Out')
    case 'siblingRivalry':
      return t('titles.names.siblingRivalry', 'Sibling Rivalry')
    case 'grudgeMatch':
      return t('titles.names.grudgeMatch', 'Grudge Match')
    case 'hatTrick':
      return t('titles.names.hatTrick', 'Hat Trick')
    case 'stillGotIt':
      return t('titles.names.stillGotIt', 'Still Got It')
    case 'keyboardWarrior':
      return t('titles.names.keyboardWarrior', 'Keyboard Warrior')
    case 'leagueChampion':
      return t('titles.names.leagueChampion', 'League Champion')
    case 'exterminator':
      return t('titles.names.exterminator', 'Exterminator')
    case 'caster':
      return t('titles.names.caster', 'Caster')
    case 'administrator':
      return t('titles.names.administrator', 'Administrator')
    case 'moderator':
      return t('titles.names.moderator', 'Moderator')
    case 'developer':
      return t('titles.names.developer', 'Developer')
    default:
      id satisfies never
      return ''
  }
}

/** Whether `value` is a `TitleDivision`, which `peakDivision` progress values should always be. */
export function isTitleDivision(value: number): value is TitleDivision {
  return Number.isInteger(value) && value >= TitleDivision.Bronze && value <= TitleDivision.Champion
}

function getDivisionRequirement(division: TitleDivision, t: TFunction): string {
  switch (division) {
    case TitleDivision.Bronze:
      return t('titles.requirements.reachBronze', 'Reach Bronze in any ranked mode')
    case TitleDivision.Silver:
      return t('titles.requirements.reachSilver', 'Reach Silver in any ranked mode')
    case TitleDivision.Gold:
      return t('titles.requirements.reachGold', 'Reach Gold in any ranked mode')
    case TitleDivision.Platinum:
      return t('titles.requirements.reachPlatinum', 'Reach Platinum in any ranked mode')
    case TitleDivision.Diamond:
      return t('titles.requirements.reachDiamond', 'Reach Diamond in any ranked mode')
    case TitleDivision.Champion:
      return t('titles.requirements.reachChampion', 'Reach Champion in any ranked mode')
    default:
      division satisfies never
      return ''
  }
}

function getGrantedRequirement(id: TitleId, t: TFunction): string {
  switch (id) {
    case 'leagueChampion':
      return t('titles.requirements.leagueChampion', 'Won a ShieldBattery league')
    case 'exterminator':
      return t('titles.requirements.exterminator', 'Reported a bug that got fixed')
    case 'caster':
      return t('titles.requirements.caster', 'Casts ShieldBattery games and events')
    case 'administrator':
      return t('titles.requirements.administrator', 'A ShieldBattery administrator')
    case 'moderator':
      return t('titles.requirements.moderator', 'A ShieldBattery moderator')
    case 'developer':
      return t('titles.requirements.developer', 'A ShieldBattery developer')
    default:
      return t('titles.requirements.granted', 'Awarded by ShieldBattery staff')
  }
}

/** Returns a description of reaching `value` in `metric`. */
function getMetricRequirement(
  metric: ProgressMetric,
  value: number,
  t: TFunction,
  locale: string,
): string {
  const count = value
  const number = countFormat.forLocale(locale).format(value)
  switch (metric) {
    case 'raceWinsP':
      return t('titles.requirements.winsAsProtoss', {
        defaultValue: 'Win {{number}} games as Protoss',
        defaultValue_one: 'Win {{number}} game as Protoss',
        count,
        number,
      })
    case 'raceWinsZ':
      return t('titles.requirements.winsAsZerg', {
        defaultValue: 'Win {{number}} games as Zerg',
        defaultValue_one: 'Win {{number}} game as Zerg',
        count,
        number,
      })
    case 'raceWinsT':
      return t('titles.requirements.winsAsTerran', {
        defaultValue: 'Win {{number}} games as Terran',
        defaultValue_one: 'Win {{number}} game as Terran',
        count,
        number,
      })
    case 'raceWinsR':
      return t('titles.requirements.winsAsRandom', {
        defaultValue: 'Win {{number}} games as Random',
        defaultValue_one: 'Win {{number}} game as Random',
        count,
        number,
      })
    case 'peakDivision':
      return isTitleDivision(value) ? getDivisionRequirement(value, t) : ''
    case 'leagueWins':
      return t('titles.requirements.leagueWins', {
        defaultValue: 'Win {{number}} league games',
        defaultValue_one: 'Win {{number}} league game',
        count,
        number,
      })
    case 'rankedWins1v1':
      return t('titles.requirements.winsIn1v1', {
        defaultValue: 'Win {{number}} games in 1v1',
        defaultValue_one: 'Win {{number}} game in 1v1',
        count,
        number,
      })
    case 'rankedWins2v2':
      return t('titles.requirements.winsIn2v2', {
        defaultValue: 'Win {{number}} games in 2v2',
        defaultValue_one: 'Win {{number}} game in 2v2',
        count,
        number,
      })
    case 'rankedWinsBgh':
      return t('titles.requirements.winsInBgh', {
        defaultValue: 'Win {{number}} games in 2v2 or 3v3 BGH',
        defaultValue_one: 'Win {{number}} game in 2v2 or 3v3 BGH',
        count,
        number,
      })
    case 'ffaWins':
      return t('titles.requirements.ffaWins', {
        defaultValue: 'Win {{number}} Free for all games',
        defaultValue_one: 'Win {{number}} Free for all game',
        count,
        number,
      })
    case 'umsGames':
      return t('titles.requirements.umsGames', {
        defaultValue: 'Complete {{number}} Use map settings games',
        defaultValue_one: 'Complete {{number}} Use map settings game',
        count,
        number,
      })
    case 'gamesPlayed':
      return t('titles.requirements.gamesPlayed', {
        defaultValue: 'Play {{number}} games',
        defaultValue_one: 'Play {{number}} game',
        count,
        number,
      })
    case 'msPlayed': {
      const hours = value / HOUR_MS
      return t('titles.requirements.hoursPlayed', {
        defaultValue: 'Spend {{number}} hours in game',
        defaultValue_one: 'Spend {{number}} hour in game',
        count: hours,
        number: countFormat.forLocale(locale).format(hours),
      })
    }
    case 'rankedSeasons':
      return t('titles.requirements.rankedSeasons', {
        defaultValue: 'Play ranked in {{number}} seasons',
        defaultValue_one: 'Play ranked in {{number}} season',
        count,
        number,
      })
    case 'rankedQuickWins':
      return t('titles.requirements.rankedQuickWins', {
        defaultValue: 'Win {{number}} ranked games that end in under 4 minutes',
        defaultValue_one: 'Win {{number}} ranked game that ends in under 4 minutes',
        count,
        number,
      })
    case 'rankedLongWins':
      return t('titles.requirements.rankedLongWins', {
        defaultValue: 'Win {{number}} ranked games lasting over 60 minutes',
        defaultValue_one: 'Win {{number}} ranked game lasting over 60 minutes',
        count,
        number,
      })
    case 'rankedMirrorWins':
      return t('titles.requirements.rankedMirrorWins', {
        defaultValue: 'Win {{number}} ranked mirror matchups',
        defaultValue_one: 'Win {{number}} ranked mirror matchup',
        count,
        number,
      })
    case 'rankedUpsetWins':
      return t('titles.requirements.rankedUpsetWins', {
        defaultValue: 'Beat {{number}} ranked 1v1 opponents rated {{gap}}+ above you',
        defaultValue_one: 'Beat {{number}} ranked 1v1 opponent rated {{gap}}+ above you',
        count,
        number,
        gap: UPSET_RATING_GAP,
      })
    case 'rankedRematchWins':
      return t('titles.requirements.rankedRematchWins', {
        defaultValue: 'Avenge {{number}} ranked 1v1 losses in the very next game',
        defaultValue_one: 'Avenge {{number}} ranked 1v1 loss in the very next game',
        count,
        number,
      })
    case 'rankedMapsWon':
      return t('titles.requirements.rankedMapsWon', {
        defaultValue: 'Win ranked games on {{number}} different maps',
        defaultValue_one: 'Win a ranked game on {{number}} map',
        count,
        number,
      })
    case 'rankedModesInSeason':
      return t('titles.requirements.rankedModesInSeason', {
        defaultValue: 'Win in {{number}} different ranked modes in one season',
        defaultValue_one: 'Win in {{number}} ranked mode in one season',
        count,
        number,
      })
    case 'rankedRandomHatTrick':
      return t(
        'titles.requirements.rankedRandomHatTrick',
        'Win 3 ranked games in a row as Random, once per race',
      )
    case 'rankedComeback':
      return t('titles.requirements.rankedComeback', 'Win a ranked game after a year or more away')
    case 'chatDays':
      return t('titles.requirements.chatDays', {
        defaultValue: 'Chat on {{number}} different days',
        defaultValue_one: 'Chat on {{number}} day',
        count,
        number,
      })
    case 'lastChatDay':
      // Only kept to count `chatDays`: no title can sensibly require a particular day.
      return ''
    default:
      metric satisfies never
      return ''
  }
}

const EVERY_RACE_WIN_METRICS: ReadonlySet<ProgressMetric> = new Set([
  'raceWinsP',
  'raceWinsT',
  'raceWinsZ',
])

function isEveryRaceWins(metrics: ReadonlyArray<ProgressMetric>): boolean {
  return (
    metrics.length === EVERY_RACE_WIN_METRICS.size &&
    metrics.every(m => EVERY_RACE_WIN_METRICS.has(m))
  )
}

/** Returns a description of what it takes to unlock a title. */
export function getTitleRequirement(
  definition: TitleDefinition,
  t: TFunction,
  locale: string,
): string {
  if (definition.id === 'established') {
    return t('titles.requirements.established', 'Play your first game. Shows the year you joined.')
  }

  const { requirement } = definition
  switch (requirement.kind) {
    case 'default':
      return t('titles.requirements.novice', 'Everyone starts here')
    case 'granted':
      return getGrantedRequirement(definition.id, t)
    case 'atLeast':
      return getMetricRequirement(requirement.metric, requirement.value, t, locale)
    case 'eachAtLeast':
      if (isEveryRaceWins(requirement.metrics)) {
        return t('titles.requirements.winsEveryRace', {
          defaultValue: 'Win {{number}} games with each of Protoss, Terran, and Zerg',
          defaultValue_one: 'Win {{number}} game with each of Protoss, Terran, and Zerg',
          count: requirement.value,
          number: countFormat.forLocale(locale).format(requirement.value),
        })
      }
      return requirementListFormat
        .forLocale(locale)
        .format(requirement.metrics.map(m => getMetricRequirement(m, requirement.value, t, locale)))
    default:
      requirement satisfies never
      return ''
  }
}

/**
 * Returns progress toward a requirement in the units its description uses, or `undefined` if
 * counting it says nothing the description doesn't: a division isn't a count, and neither is
 * something that only has to happen once.
 */
export function getCountedProgress(
  requirement: TitleRequirement,
  values: Readonly<ProgressValues>,
): TitleProgress | undefined {
  const progress = getTitleProgress(requirement, values)
  if (!progress || progress.target === 1) {
    return undefined
  }
  if (requirement.kind === 'atLeast') {
    if (requirement.metric === 'peakDivision') {
      return undefined
    }
    if (requirement.metric === 'msPlayed') {
      return {
        current: Math.floor(progress.current / HOUR_MS),
        target: progress.target / HOUR_MS,
      }
    }
  }
  return progress
}

/** Returns counted progress as text, e.g. "88 / 100". */
export function useTitleProgressText(progress: TitleProgress | undefined): string | undefined {
  const { t } = useTranslation()
  const formatter = useFormat(countFormat)
  return progress
    ? t('titles.picker.progress', {
        defaultValue: '{{current}} / {{target}}',
        current: formatter.format(progress.current),
        target: formatter.format(progress.target),
      })
    : undefined
}
