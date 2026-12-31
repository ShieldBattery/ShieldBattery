import { MapSurvey, resultsVersion } from '@shieldbattery/broodling'
import { createHash } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { getErrorStack } from '../../../common/errors'
import { LocalMapKind } from '../../../common/map-library'
import { MapPoint, MeasuredMiningBase, PatchRate, RaceMining } from '../../../common/mining-rates'
import { AssignedRaceChar } from '../../../common/races'
import { hashMapBytes, readMapSummary, toLocalMapInfo } from '../../map-library/map-summary'
import { MiningRatesDb } from '../mining-rates-db'
import { MeasureRequest, MiningWorkerData, MiningWorkerMessage } from './messages'

// Measures how the bases of one map file mine, by playing them in broodling's copy of the StarCraft
// engine. A measurement runs a few of these at once, each with its own copy of the map, and ends
// them all when it's done or stopped, whatever they are in the middle of.

if (isMainThread) {
  throw new Error('mining-worker should not be run in the main thread')
}

const { path, hash, dbPath } = workerData as MiningWorkerData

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

  let survey: MapSurvey
  let broodlingBases: BroodlingBase[]
  let keys: string[]
  try {
    if (toLocalMapInfo(readMapSummary(bytes)).kind !== LocalMapKind.Melee) {
      fail('notMelee', new Error('only melee maps can be measured'))
      return
    }
    survey = new MapSurvey(bytes)
    broodlingBases = JSON.parse(survey.basesJson()) as BroodlingBase[]
    keys = broodlingBases.map((_, i) =>
      createHash('sha256').update(survey.baseIdentity(i)).digest('hex'),
    )
  } catch (err) {
    fail('crashed', err)
    return
  }

  const db = openDb()
  const bases = broodlingBases.map((base, i): MeasuredMiningBase => ({
    key: keys[i],
    townHall: toMapPoint(base.depot),
    minerals: base.minerals.map(toMapPoint),
    geysers: base.geysers.map(toMapPoint),
    races: db?.find(keys[i]) ?? {},
  }))

  parentPort!.on('message', ({ base, race }: MeasureRequest) => {
    let rates: RaceMining
    try {
      rates = measure(survey, base, broodlingBases[base], BROODLING_RACES[race])
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        // The engine crashed, and its state can't be trusted anymore
        fail('crashed', err)
      } else {
        post({ type: 'unmeasurable', error: getErrorStack(err) ?? String(err) })
      }
      return
    }

    try {
      db?.save(keys[base], race, rates)
    } catch (err) {
      post({ type: 'warning', message: `couldn't keep mining rates: ${getErrorStack(err)}` })
    }
    post({ type: 'measured', rates })
  })
  post({ type: 'opened', bases })
}

function measure(survey: MapSurvey, index: number, base: BroodlingBase, race: string): RaceMining {
  const gas = (geyser: number, workers: number) => {
    const income = JSON.parse(survey.gasJson(index, race, geyser, workers, true)) as {
      per_minute: number
    }
    return income.per_minute
  }
  return {
    patches: base.minerals.map((mineral, i) => ({
      position: toMapPoint(mineral),
      rate: (JSON.parse(survey.bestJson(index, race, i)) as PatchRate | null) ?? undefined,
    })),
    geysers: base.geysers.map((geyser, i) => ({
      position: toMapPoint(geyser),
      threeWorkers: gas(i, 3),
      fourWorkers: gas(i, 4),
    })),
  }
}

start()
