import { MapSurvey, resultsVersion } from '@shieldbattery/broodling'
import { createHash } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { getErrorStack } from '../../../common/errors'
import { LocalMapKind } from '../../../common/map-library'
import {
  GasSpots,
  MapPoint,
  MeasuredMiningBase,
  PatchRate,
  PlacedUnit,
  RaceMining,
  TimedReturn,
} from '../../../common/mining-rates'
import { AssignedRaceChar } from '../../../common/races'
import { hashMapBytes, readMapSummary, toLocalMapInfo } from '../../map-library/map-summary'
import { MiningRatesDb } from '../mining-rates-db'
import {
  FindGasSpotsRequest,
  MeasureRequest,
  MiningWorkerData,
  MiningWorkerMessage,
  MiningWorkerRequest,
} from './messages'

// Measures how the bases of one map file mine, by playing them in broodling's copy of the StarCraft
// engine. A measurement runs a few of these at once, each with its own copy of the map, and ends
// them all when it's done or stopped, whatever they are in the middle of.

if (isMainThread) {
  throw new Error('mining-worker should not be run in the main thread')
}

const { path, hash, standing, dbPath } = workerData as MiningWorkerData

const BROODLING_RACES: Readonly<Record<AssignedRaceChar, string>> = {
  t: 'terran',
  p: 'protoss',
  z: 'zerg',
}

interface BroodlingPoint {
  x: number
  y: number
}

/** The parts read here of a base as broodling lists it. */
interface BroodlingBase {
  depot: BroodlingPoint
  minerals: BroodlingPoint[]
  geysers: BroodlingPoint[]
}

interface BroodlingTimedReturn {
  per_minute: number
  from: MapPoint | null
  acts: number
  window: [number, number]
  walk: MapPoint[]
  walk_alone: MapPoint[]
}

type FailureReason = Extract<MiningWorkerMessage, { type: 'failed' }>['reason']

function toMapPoint({ x, y }: BroodlingPoint): MapPoint {
  return [x, y]
}

function post(message: MiningWorkerMessage): void {
  parentPort!.postMessage(message)
}

function fail(reason: FailureReason, err: unknown): void {
  post({ type: 'failed', reason, error: getErrorStack(err) ?? String(err) })
}

/** Opens the kept results, starting over if the file can't be read. */
function openDb(): MiningRatesDb | undefined {
  try {
    return new MiningRatesDb(dbPath, resultsVersion())
  } catch (err) {
    post({
      type: 'warning',
      message: `couldn't open the kept mining rates, starting over: ${getErrorStack(err)}`,
    })
  }
  try {
    for (const suffix of ['', '-wal', '-shm']) {
      rmSync(dbPath + suffix, { force: true })
    }
    return new MiningRatesDb(dbPath, resultsVersion())
  } catch (err) {
    post({ type: 'warning', message: `mining rates won't be kept: ${getErrorStack(err)}` })
    return undefined
  }
}

/** What a survey finds the bases of. */
interface SurveyedBases {
  survey: MapSurvey
  bases: BroodlingBase[]
  keys: string[]
}

function findBases(survey: MapSurvey): SurveyedBases {
  const bases = JSON.parse(survey.basesJson()) as BroodlingBase[]
  const keys = bases.map((_, i) =>
    createHash('sha256').update(survey.baseIdentity(i)).digest('hex'),
  )
  return { survey, bases, keys }
}

function toFlatList(units: ReadonlyArray<PlacedUnit>): Uint16Array {
  return Uint16Array.from(units.flat())
}

function start(): void {
  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch (err) {
    fail('fileUnavailable', err)
    return
  }
  if (hashMapBytes(path, bytes) !== hash) {
    fail('fileUnavailable', new Error('the file changed since it was asked for'))
    return
  }

  let ofFile: SurveyedBases
  let surveyed: SurveyedBases
  try {
    if (toLocalMapInfo(readMapSummary(bytes)).kind !== LocalMapKind.Melee) {
      fail('notMelee', new Error('only melee maps can be measured'))
      return
    }
    ofFile = findBases(new MapSurvey(bytes))
    surveyed = standing
      ? findBases(
          ofFile.survey.asItStands(
            toFlatList(standing.gone),
            toFlatList(standing.added),
            toFlatList(standing.townHalls),
          ),
        )
      : ofFile
  } catch (err) {
    fail('crashed', err)
    return
  }

  const db = openDb()
  const fileKeys = new Set(ofFile.keys)
  const withKeptRates = ({ bases, keys }: SurveyedBases) =>
    bases.map((base, i): MeasuredMiningBase => ({
      key: keys[i],
      townHall: toMapPoint(base.depot),
      minerals: base.minerals.map(toMapPoint),
      geysers: base.geysers.map(toMapPoint),
      races: db?.find(keys[i]) ?? {},
      isChanged: !fileKeys.has(keys[i]),
    }))

  const measureBase = ({ base, race }: MeasureRequest) => {
    const key = surveyed.keys[base]
    const isOfFile = fileKeys.has(key)
    const rates = measure(surveyed, base, BROODLING_RACES[race], { withTimedReturns: isOfFile })
    if (isOfFile) {
      try {
        db?.save(key, race, rates)
      } catch (err) {
        post({ type: 'warning', message: `couldn't keep mining rates: ${getErrorStack(err)}` })
      }
    }
    post({ type: 'measured', rates })
  }
  parentPort!.on('message', (request: MiningWorkerRequest) => {
    try {
      switch (request.type) {
        case 'measure':
          measureBase(request)
          break
        case 'findGasSpots':
          post({ type: 'gasSpotsFound', found: findGasSpots(surveyed, request) })
          break
        default:
          request satisfies never
      }
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        // The engine crashed, and its state can't be trusted anymore
        fail('crashed', err)
      } else {
        post({ type: 'unmeasurable', error: getErrorStack(err) ?? String(err) })
      }
    }
  })
  post({
    type: 'opened',
    bases: withKeptRates(surveyed),
    fileBases: withKeptRates(ofFile),
    resultsVersion: resultsVersion(),
  })
}

/**
 * @param withTimedReturns whether to find out what pressing Return Cargo does as well, which takes
 *   more than half as long again.
 */
function measure(
  { survey, bases }: SurveyedBases,
  index: number,
  race: string,
  { withTimedReturns }: { withTimedReturns: boolean },
): RaceMining {
  const base = bases[index]
  const rate = (patch: number): PatchRate | undefined => {
    const best = JSON.parse(survey.bestJson(index, race, patch)) as PatchRate | null
    if (!best) {
      return undefined
    }
    return withTimedReturns
      ? { ...best, timedReturn: findTimedReturn(survey, index, race, patch, best) }
      : best
  }
  const gas = (geyser: number, workers: number) => {
    const income = JSON.parse(survey.gasJson(index, race, geyser, workers, true)) as {
      per_minute: number
    }
    return income.per_minute
  }
  return {
    patches: base.minerals.map((mineral, i) => ({
      position: toMapPoint(mineral),
      rate: rate(i),
    })),
    geysers: base.geysers.map((geyser, i) => ({
      position: toMapPoint(geyser),
      threeWorkers: gas(i, 3),
      fourWorkers: gas(i, 4),
    })),
  }
}

function findTimedReturn(
  survey: MapSurvey,
  base: number,
  race: string,
  patch: number,
  { best, spots }: PatchRate,
): TimedReturn | undefined {
  const found = JSON.parse(
    survey.timedReturnJson(base, race, patch, best, Uint16Array.from(spots.flat())),
  ) as BroodlingTimedReturn | null
  return found
    ? {
        perMinute: found.per_minute,
        from: found.from ?? undefined,
        acts: found.acts,
        window: found.window,
        walk: found.walk,
        walkAlone: found.walk_alone,
      }
    : undefined
}

function findGasSpots(
  { survey, bases }: SurveyedBases,
  { geyser: [x, y], race }: FindGasSpotsRequest,
): GasSpots {
  const isGeyser = (point: BroodlingPoint) => point.x === x && point.y === y
  const base = bases.findIndex(({ geysers }) => geysers.some(isGeyser))
  if (base < 0) {
    throw new Error(`no base has a geyser at ${x}, ${y}`)
  }
  const geyser = bases[base].geysers.findIndex(isGeyser)
  const { building, spots } = JSON.parse(
    survey.gasSpotsJson(base, BROODLING_RACES[race], geyser),
  ) as { building: number; spots: Array<{ pos: MapPoint; per_minute: number }> }
  return {
    building,
    spots: spots.map(spot => ({ position: spot.pos, perMinute: spot.per_minute })),
  }
}

start()
