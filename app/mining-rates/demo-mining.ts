import { getErrorStack } from '../../common/errors'
import {
  DemoMiningRequest,
  DemoMiningUpdate,
  MapPoint,
  MeasuredMiningBase,
} from '../../common/mining-rates'
import { ALL_ASSIGNED_RACE_CHARS } from '../../common/races'
import { MiningMeasurer, NotMeleeMapError } from './mining-measurer'

function readMapPoint(value: any): MapPoint | undefined {
  return Array.isArray(value) && value.length === 2 && value.every(n => Number.isInteger(n))
    ? [value[0], value[1]]
    : undefined
}

/** Reads what a demo asked of its map's mining, or returns `undefined` if that isn't valid. */
export function readDemoMiningRequest(payload: any): DemoMiningRequest | undefined {
  switch (payload?.want) {
    case 'saved':
    case 'nothing':
      return { want: payload.want }
    case 'measured': {
      const townHall = readMapPoint(payload.first?.townHall)
      const race = ALL_ASSIGNED_RACE_CHARS.find(r => r === payload.first?.race)
      return townHall && race
        ? { want: 'measured', first: { townHall, race } }
        : { want: 'measured' }
    }
    default:
      return undefined
  }
}

function isMeasured(base: MeasuredMiningBase): boolean {
  return ALL_ASSIGNED_RACE_CHARS.every(race => !!base.races[race])
}

export interface DemoMiningOptions {
  measurer: Pick<MiningMeasurer, 'measure' | 'lookUp'>
  /** Tells the demo `gameId` something about how its map mines. */
  tell: (gameId: string, update: DemoMiningUpdate) => void
  logger: { verbose(message: string): void; error(message: string): void }
}

/**
 * Gets the running demo how its map mines, measuring it if the demo asks for that. There's only
 * ever one demo, and only the last thing it asked for counts.
 */
export class DemoMining {
  private current: { gameId: string; abort: AbortController } | undefined

  constructor(private readonly options: DemoMiningOptions) {}

  /** Does what the demo `gameId`, played on the map file `file`, asked for. */
  handle(gameId: string, file: { path: string; hash: string }, request: DemoMiningRequest): void {
    this.current?.abort.abort()
    const abort = new AbortController()
    this.current = { gameId, abort }

    const tell = (update: DemoMiningUpdate) => {
      if (!abort.signal.aborted) {
        this.options.tell(gameId, update)
      }
    }
    let answer: Promise<void>
    switch (request.want) {
      case 'saved':
      case 'nothing':
        answer = this.tellSaved(file, abort.signal, tell)
        break
      case 'measured':
        answer = this.measure(file, request.first, abort.signal, tell)
        break
      default:
        answer = request satisfies never
    }
    answer.catch(err => {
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
      tell({ state: 'failed', finishedBases: 0, totalBases: 0, bases: [] })
    })
  }

  /** Stops what the demo `gameId` asked for. */
  stop(gameId: string): void {
    if (this.current?.gameId === gameId) {
      this.current.abort.abort()
      this.current = undefined
    }
  }

  private async tellSaved(
    file: { path: string; hash: string },
    signal: AbortSignal,
    tell: (update: DemoMiningUpdate) => void,
  ): Promise<void> {
    const bases = await this.options.measurer.lookUp(file, { signal })
    const finishedBases = bases.filter(isMeasured).length
    tell({
      state: finishedBases === bases.length ? 'complete' : 'incomplete',
      finishedBases,
      totalBases: bases.length,
      bases,
    })
  }

  private async measure(
    file: { path: string; hash: string },
    first: Extract<DemoMiningRequest, { want: 'measured' }>['first'],
    signal: AbortSignal,
    tell: (update: DemoMiningUpdate) => void,
  ): Promise<void> {
    let untold: MeasuredMiningBase[] = []
    const bases = await this.options.measurer.measure(file, {
      first,
      signal,
      onBase: base => {
        untold.push(base)
      },
      onProgress: ({ finishedBases, totalBases, current }) => {
        tell({
          state: 'measuring',
          finishedBases,
          totalBases,
          current,
          bases: untold,
        })
        untold = []
      },
    })
    tell({
      state: 'complete',
      finishedBases: bases.length,
      totalBases: bases.length,
      bases: untold,
    })
  }
}
