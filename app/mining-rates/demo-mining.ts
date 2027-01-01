import { getErrorStack } from '../../common/errors'
import {
  DemoGasSpotsRequest,
  DemoGasSpotsUpdate,
  DemoMiningRequest,
  DemoMiningUpdate,
  MapPoint,
  MeasuredMiningBase,
  PlacedUnit,
  StandingOnMap,
} from '../../common/mining-rates'
import { ALL_ASSIGNED_RACE_CHARS } from '../../common/races'
import {
  KnownToDemo,
  MeasureProgress,
  MinedFile,
  MiningMeasurer,
  NotMeleeMapError,
} from './mining-measurer'

/** How many units StarCraft can have on a map. */
const MAX_UNITS = 3400
/** The largest width or height of a map, in pixels. */
const MAX_MAP_SIZE = 256 * 32
const UNIT_TYPES = 228

function isWholeNumberBelow(end: number) {
  return (value: unknown) => Number.isInteger(value) && Number(value) >= 0 && Number(value) < end
}

const isCoordinate = isWholeNumberBelow(MAX_MAP_SIZE)
const isUnitType = isWholeNumberBelow(UNIT_TYPES)

function readMapPoint(value: any): MapPoint | undefined {
  return Array.isArray(value) && value.length === 2 && value.every(isCoordinate)
    ? [value[0], value[1]]
    : undefined
}

function isPlacedUnit(value: any): value is PlacedUnit {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    isUnitType(value[0]) &&
    isCoordinate(value[1]) &&
    isCoordinate(value[2])
  )
}

function readStanding(value: any): StandingOnMap | undefined {
  const isUnits = (units: any): units is PlacedUnit[] =>
    Array.isArray(units) && units.length <= MAX_UNITS && units.every(isPlacedUnit)
  const { gone, added, townHalls } = value ?? {}
  return isUnits(gone) && isUnits(added) && isUnits(townHalls)
    ? { gone, added, townHalls }
    : undefined
}

/** Reads what a demo asked of its map's mining, or returns `undefined` if that isn't valid. */
export function readDemoMiningRequest(payload: any): DemoMiningRequest | undefined {
  const { id, mapPath, want } = payload ?? {}
  if (!Number.isInteger(id) || typeof mapPath !== 'string') {
    return undefined
  }
  switch (want) {
    case 'saved':
    case 'measured':
    case 'nothing': {
      const standing = readStanding(payload.standing)
      if (payload.standing && !standing) {
        return undefined
      }
      const first = readMapPoint(payload.first)
      const race = ALL_ASSIGNED_RACE_CHARS.find(r => r === payload.race)
      return {
        id,
        mapPath,
        want,
        ...(first && { first }),
        ...(race && { race }),
        ...(standing && { standing }),
      }
    }
    default:
      return undefined
  }
}

/** Reads what a demo asked of a geyser, or returns `undefined` if that isn't valid. */
export function readDemoGasSpotsRequest(payload: any): DemoGasSpotsRequest | undefined {
  const { id, mapPath } = payload ?? {}
  const geyser = readMapPoint(payload?.geyser)
  const race = ALL_ASSIGNED_RACE_CHARS.find(r => r === payload?.race)
  const standing = readStanding(payload?.standing)
  return Number.isInteger(id) &&
    typeof mapPath === 'string' &&
    geyser &&
    race &&
    (standing || !payload.standing)
    ? { id, mapPath, geyser, race, ...(standing && { standing }) }
    : undefined
}

/** The copy of a map file a demo is played on. */
export interface DemoedFile extends MinedFile {
  /** The path of the file on this PC it was copied from, if it is of one that the demo follows. */
  source?: string
}

export interface DemoMiningOptions {
  measurer: Pick<MiningMeasurer, 'measure' | 'lookUp' | 'findGasSpots'>
  /** Tells the demo `gameId` something about how its map mines. */
  tell: (gameId: string, update: DemoMiningUpdate) => void
  /** Tells the demo `gameId` what it asked of a geyser. */
  tellGasSpots: (gameId: string, update: DemoGasSpotsUpdate) => void
  logger: { verbose(message: string): void; error(message: string): void }
}

interface Demo {
  gameId: string
  /** The version of its map file it asked about last. */
  file: DemoedFile
  known: KnownToDemo
  /** What the last measurement that got to them had for bases. */
  bases: ReadonlyArray<MeasuredMiningBase>
  /** Whether another game is to go on from where it is. */
  isReplaced: boolean
}

/** A measurement that was started for a demo. It stays after it's done, until the next one. */
interface Run {
  demo: Demo
  file: DemoedFile
  /** The last of the demo's requests this does what is asked by. */
  request: DemoMiningRequest
  abort: AbortController
  progress?: MeasureProgress
  isFailed: boolean
  /** The request the demo was last told of every base for. */
  toldAllFor?: number
}

/**
 * Gets the running demo how its map mines, measuring it if the demo asks for that. There's only
 * ever one demo, and only the last thing it asked for counts.
 *
 * A demo asks again whenever something on its map changes that could make a difference to a base.
 * Mostly it makes none, so what is being measured goes on until that is known.
 */
export class DemoMining {
  private demo: Demo | undefined
  private run: Run | undefined
  /** Stops finding out whether the last request makes a difference to what is being measured. */
  private comparing: AbortController | undefined
  /** Stops the last search for where a building has a geyser give more. */
  private searching: { gameId: string; abort: AbortController } | undefined

  constructor(private readonly options: DemoMiningOptions) {}

  /** Does what the demo `gameId`, played on the map file `file`, asked for. */
  handle(gameId: string, file: DemoedFile, request: DemoMiningRequest): void {
    this.comparing?.abort()
    const demo = this.demoOn(gameId, file)
    const { run } = this
    if (request.want === 'nothing') {
      run?.abort.abort()
      this.run = undefined
      this.searching?.abort.abort()
      return
    }
    const asksForTheSame =
      run?.demo === demo &&
      run.file.hash === file.hash &&
      run.request.want === request.want &&
      run.request.race === request.race
    if (!asksForTheSame || !run.progress || run.isFailed) {
      this.start(demo, file, request)
      return
    }

    const comparing = new AbortController()
    this.comparing = comparing
    const { signal } = comparing
    this.options.measurer
      .lookUp(file, { demoed: { standing: request.standing, known: demo.known }, signal })
      .then(bases => {
        const before = run.progress?.bases ?? []
        return bases.length === before.length && bases.every((b, i) => b.key === before[i].key)
      })
      .catch(() => false) // Measuring it says what is wrong
      .then(isSame => {
        if (signal.aborted) {
          return
        }
        if (isSame && !run.isFailed) {
          run.request = request
          this.tell(run)
        } else {
          this.start(demo, file, request)
        }
      })
      .catch(err => {
        this.options.logger.error(`Error while telling a demo how it mines: ${getErrorStack(err)}`)
      })
  }

  /** Finds what the demo `gameId`, played on the map file `file`, asked of a geyser. */
  handleGasSpots(gameId: string, file: DemoedFile, request: DemoGasSpotsRequest): void {
    this.searching?.abort.abort()
    const abort = new AbortController()
    this.searching = { gameId, abort }
    const { signal } = abort
    const { id, geyser, race, standing } = request
    this.options.measurer
      .findGasSpots(file, { geyser, race, standing, signal })
      .then(found => {
        if (!signal.aborted) {
          this.options.tellGasSpots(gameId, { request: id, ...found })
        }
      })
      .catch(err => {
        if (!signal.aborted) {
          this.options.logger.error(
            `Couldn't find where a building speeds up the geyser at ${geyser.join(', ')} ` +
              `of ${file.hash}: ${getErrorStack(err)}`,
          )
        }
      })
  }

  /** Keeps what the demo `gameId` was told for the game that is started in place of it. */
  willBeReplaced(gameId: string): void {
    if (this.demo?.gameId === gameId) {
      this.demo.isReplaced = true
    }
  }

  /** Stops what the demo `gameId` asked for. */
  stop(gameId: string): void {
    if (this.searching?.gameId === gameId) {
      this.searching.abort.abort()
      this.searching = undefined
    }
    if (this.demo?.gameId !== gameId) {
      return
    }
    this.comparing?.abort()
    this.run?.abort.abort()
    this.run = undefined
    if (!this.demo.isReplaced) {
      this.demo = undefined
    }
  }

  private demoOn(gameId: string, file: DemoedFile): Demo {
    const last = this.demo
    const goesOn =
      last?.gameId === gameId ||
      (last?.isReplaced && last.file.source !== undefined && last.file.source === file.source)
    if (!last || !goesOn) {
      this.demo = {
        gameId,
        file,
        known: { changed: new Map(), earlier: [] },
        bases: [],
        isReplaced: false,
      }
      return this.demo
    }

    if (last.gameId !== gameId) {
      last.gameId = gameId
      last.isReplaced = false
    }
    if (last.file.hash !== file.hash) {
      const earlier = [...last.known.earlier, ...last.bases.filter(base => !base.isChanged)]
      last.known.earlier = Array.from(new Map(earlier.map(base => [base.key, base])).values())
    }
    last.file = file
    return last
  }

  private start(demo: Demo, file: DemoedFile, request: DemoMiningRequest): void {
    this.run?.abort.abort()
    const { want, first, race, standing } = request
    const abort = new AbortController()
    const run: Run = { demo, file, request, abort, isFailed: false }
    this.run = run
    this.options.measurer
      .measure(file, {
        what: want === 'measured' ? 'everything' : 'again',
        first,
        race,
        demoed: { standing, known: demo.known },
        signal: abort.signal,
        onProgress: progress => {
          if (!abort.signal.aborted) {
            run.progress = progress
            demo.bases = progress.bases
            this.tell(run)
          }
        },
      })
      .catch(err => {
        if (abort.signal.aborted) {
          return
        }
        if (err instanceof NotMeleeMapError) {
          this.options.logger.verbose(`Not measuring the mining of ${file.hash}: ${err.message}`)
        } else {
          this.options.logger.error(
            `Couldn't get the mining rates of ${file.hash}: ${getErrorStack(err)}`,
          )
        }
        run.isFailed = true
        this.options.tell(demo.gameId, {
          request: run.request.id,
          state: 'failed',
          finishedBases: 0,
          totalBases: 0,
          measuring: [],
          bases: [],
          areAllBases: false,
        })
      })
  }

  /** Tells the demo how far the measurement is, and what it wasn't told yet. */
  private tell(run: Run): void {
    const { request, progress, demo } = run
    const { bases, measured, finishedBases, measuring } = progress!
    const areAllBases = run.toldAllFor !== request.id
    run.toldAllFor = request.id
    const unfinished = request.want === 'measured' ? 'measuring' : 'incomplete'
    this.options.tell(demo.gameId, {
      request: request.id,
      state: finishedBases === bases.length ? 'complete' : unfinished,
      finishedBases,
      totalBases: bases.length,
      measuring: measuring.map(({ townHall }) => townHall),
      bases: areAllBases ? bases : measured,
      areAllBases,
    })
  }
}
