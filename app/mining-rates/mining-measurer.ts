import path from 'node:path'
import { Worker } from 'node:worker_threads'
import createDeferred, { Deferred } from '../../common/async/deferred'
import { getErrorStack } from '../../common/errors'
import {
  MapPoint,
  MeasuredMiningBase,
  MiningMeasureProgress,
  RaceMining,
} from '../../common/mining-rates'
import { ALL_ASSIGNED_RACE_CHARS, AssignedRaceChar } from '../../common/races'
import { MeasureRequest, MiningWorkerData, MiningWorkerMessage } from './worker/messages'

/** How many threads measure while StarCraft runs, so the game keeps the rest of the PC. */
export const MAX_THREADS_BESIDE_GAME = 2
/**
 * How long a worker may take to read the map, or to measure one race at one base, before the
 * measurement is taken as failed. Either takes a few seconds at most, even on a slow PC.
 */
export const RESPONSE_TIMEOUT_MS = 2 * 60 * 1000

/**
 * What a measurement rejects with when the file couldn't be read, or isn't the one that was asked
 * for anymore (it was moved or saved again, for example).
 */
export class MinedFileUnavailableError extends Error {}

/** What a measurement rejects with when the map isn't a melee map. */
export class NotMeleeMapError extends Error {}

/** A thread that measures one map file. */
export interface MiningWorker {
  postMessage(request: MeasureRequest): void
  terminate(): Promise<unknown>
  on(event: 'message', listener: (message: MiningWorkerMessage) => void): this
  on(event: 'error', listener: (err: unknown) => void): this
  on(event: 'exit', listener: () => void): this
}

export interface MiningMeasurerOptions {
  /** Absolute path to the SQLite file that keeps the results. */
  dbPath: string
  /** How many threads the PC can run at once. */
  cpuThreads: number
  /** Whether a StarCraft process is running now. */
  isGameRunning: () => boolean
  logger: { verbose(message: string): void; warning(message: string): void }
  createWorker?: (data: MiningWorkerData) => MiningWorker
}

export interface MeasureMapOptions {
  /** The base (by its town hall's place) and race to measure first. */
  first?: { townHall: MapPoint; race: AssignedRaceChar }
  /** Stops the measurement, which then rejects with the signal's reason. */
  signal?: AbortSignal
  /** Called with each base once all of its races are measured, those measured before first. */
  onBase?: (base: MeasuredMiningBase) => void
  /** Called once it's known what there is to measure, and after each `onBase` from then on. */
  onProgress?: (progress: MiningMeasureProgress) => void
}

function startWorker(workerData: MiningWorkerData): MiningWorker {
  // Its own entry in the same build output as this module.
  return new Worker(path.join(__dirname, 'mining-worker.js'), {
    workerData,
    name: 'mining-worker',
  })
}

/**
 * Measures how the bases of map files mine, on threads of their own. Each result is kept as soon as
 * it's there, so measuring a map again, or another map with some of the same bases, only does what
 * is missing.
 */
export class MiningMeasurer {
  private last: Promise<unknown> = Promise.resolve()

  constructor(private readonly options: MiningMeasurerOptions) {}

  /**
   * Measures every base of a melee map file for every race, and returns them in the engine's order.
   * Maps are measured one at a time, in the order they're asked for.
   */
  measure(
    file: { path: string; hash: string },
    options: MeasureMapOptions = {},
  ): Promise<MeasuredMiningBase[]> {
    return this.enqueue(file, options, true)
  }

  /**
   * Returns the bases of a melee map file, in the engine's order, with only what was measured of
   * them before.
   */
  lookUp(
    file: { path: string; hash: string },
    options: Pick<MeasureMapOptions, 'signal'> = {},
  ): Promise<MeasuredMiningBase[]> {
    return this.enqueue(file, options, false)
  }

  private enqueue(
    file: { path: string; hash: string },
    options: MeasureMapOptions,
    measuresMissing: boolean,
  ): Promise<MeasuredMiningBase[]> {
    const result = this.last.then(() => {
      options.signal?.throwIfAborted()
      return new Measurement(this.options, file, options, measuresMissing).run()
    })
    this.last = result.catch(() => {})
    return result
  }
}

function failureError({ reason, error }: Extract<MiningWorkerMessage, { type: 'failed' }>): Error {
  switch (reason) {
    case 'fileUnavailable':
      return new MinedFileUnavailableError(error)
    case 'notMelee':
      return new NotMeleeMapError(error)
    case 'crashed':
      return new Error(error)
    default:
      return reason satisfies never
  }
}

interface PoolWorker {
  worker: MiningWorker
  /** Whether it has read the map, and so can measure. */
  isReady: boolean
  /** What the worker was asked to measure and hasn't answered yet. */
  job?: MeasureRequest
  timer?: NodeJS.Timeout
}

/** One run over one map file. */
class Measurement {
  private readonly done: Deferred<MeasuredMiningBase[]> = createDeferred()
  private readonly workers = new Set<PoolWorker>()
  private bases: MeasuredMiningBase[] | undefined
  /** The indices of the bases, in the order to measure them in. */
  private order: number[] = []
  private jobs: MeasureRequest[] = []
  /** How many races of each base are still to be answered. */
  private missing: number[] = []
  private isOver = false

  constructor(
    private readonly measurer: MiningMeasurerOptions,
    private readonly file: { path: string; hash: string },
    private readonly options: MeasureMapOptions,
    private readonly measuresMissing: boolean,
  ) {}

  async run(): Promise<MeasuredMiningBase[]> {
    const { signal } = this.options
    const onAbort = () => this.done.reject(signal!.reason)
    signal?.addEventListener('abort', onAbort)
    try {
      // The first one says what there is to do before any others start
      this.addWorker()
      return await this.done
    } finally {
      this.isOver = true
      signal?.removeEventListener('abort', onAbort)
      for (const worker of this.workers) {
        this.endWorker(worker)
      }
    }
  }

  private maxThreads(): number {
    const { cpuThreads, isGameRunning } = this.measurer
    const half = Math.max(1, Math.floor(cpuThreads / 2))
    return isGameRunning() ? Math.min(MAX_THREADS_BESIDE_GAME, half) : half
  }

  private addWorker(): void {
    const { createWorker = startWorker, dbPath } = this.measurer
    const added: PoolWorker = {
      worker: createWorker({ ...this.file, dbPath }),
      isReady: false,
    }
    this.workers.add(added)
    this.expectResponse(added)

    let fatalError: unknown
    added.worker
      .on('message', message => {
        if (!this.isOver && this.workers.has(added)) {
          this.onMessage(added, message)
        }
      })
      .on('error', err => {
        // `exit` fires after this and fails the measurement.
        fatalError = err
      })
      .on('exit', () => {
        if (this.workers.has(added)) {
          const cause = fatalError ? `: ${getErrorStack(fatalError) ?? String(fatalError)}` : ''
          this.done.reject(new Error(`mining worker exited while measuring${cause}`))
        }
      })
  }

  private endWorker(worker: PoolWorker): void {
    clearTimeout(worker.timer)
    this.workers.delete(worker)
    worker.worker.terminate().catch(() => {})
  }

  private expectResponse(worker: PoolWorker): void {
    clearTimeout(worker.timer)
    worker.timer = setTimeout(() => {
      this.done.reject(new Error(`mining worker didn't respond within ${RESPONSE_TIMEOUT_MS}ms`))
    }, RESPONSE_TIMEOUT_MS)
  }

  private onMessage(worker: PoolWorker, message: MiningWorkerMessage): void {
    switch (message.type) {
      case 'warning':
        this.measurer.logger.warning(`Measuring mining: ${message.message}`)
        return
      case 'failed':
        this.done.reject(failureError(message))
        return
      case 'opened':
        if (!this.measuresMissing) {
          this.done.resolve(message.bases)
          return
        }
        worker.isReady = true
        if (!this.bases) {
          this.plan(message.bases)
        }
        break
      case 'measured':
        this.finishJob(worker, message.rates)
        break
      case 'unmeasurable': {
        const { base, race } = worker.job!
        this.measurer.logger.warning(
          `Couldn't measure the base at ${this.bases![base].townHall.join(', ')} ` +
            `for '${race}': ${message.error}`,
        )
        this.finishJob(worker, undefined)
        break
      }
      default:
        message satisfies never
    }

    clearTimeout(worker.timer)
    if (this.missing.every(count => count === 0)) {
      this.done.resolve(this.bases!)
      return
    }
    this.assignJobs()
  }

  /** Lists what is missing, in the order to measure it in. */
  private plan(bases: MeasuredMiningBase[]): void {
    this.bases = bases
    const { first } = this.options
    const order = bases.map((_, i) => i)
    const firstBase = first
      ? bases.findIndex(
          ({ townHall: [x, y] }) => x === first.townHall[0] && y === first.townHall[1],
        )
      : -1
    if (firstBase !== -1) {
      order.splice(firstBase, 1)
      order.unshift(firstBase)
    }
    this.order = order
    const races = Array.from(ALL_ASSIGNED_RACE_CHARS)
    if (first) {
      races.sort((a, b) => Number(b === first.race) - Number(a === first.race))
    }

    this.jobs = order.flatMap(base =>
      races.filter(race => !bases[base].races[race]).map(race => ({ base, race })),
    )
    this.missing = bases.map((_, i) => this.jobs.filter(job => job.base === i).length)
    this.measurer.logger.verbose(
      `Measuring mining at ${this.missing.filter(count => count > 0).length} of ` +
        `${bases.length} bases of ${this.file.hash}`,
    )
    for (const base of order) {
      if (this.missing[base] === 0) {
        this.options.onBase?.(bases[base])
      }
    }
    this.reportProgress()
  }

  private finishJob(worker: PoolWorker, rates: RaceMining | undefined): void {
    const { base, race } = worker.job!
    worker.job = undefined
    const bases = this.bases!
    if (rates) {
      bases[base] = { ...bases[base], races: { ...bases[base].races, [race]: rates } }
    }
    this.missing[base] -= 1
    if (this.missing[base] === 0) {
      this.options.onBase?.(bases[base])
      this.reportProgress()
    }
  }

  /**
   * Gives the workers that wait for one a job each, with as many workers as there may be now: that
   * changes when a game starts or ends.
   */
  private assignJobs(): void {
    const maxThreads = this.maxThreads()
    for (const worker of this.workers) {
      if (worker.job) {
        continue
      }
      if (!this.jobs.length || this.workers.size > maxThreads) {
        this.endWorker(worker)
      } else if (worker.isReady) {
        worker.job = this.jobs.shift()!
        worker.worker.postMessage(worker.job)
        this.expectResponse(worker)
      }
    }
    const busy = Array.from(this.workers).filter(({ job }) => job).length
    const wanted = Math.min(maxThreads, busy + this.jobs.length)
    while (this.workers.size < wanted) {
      this.addWorker()
    }
  }

  private reportProgress(): void {
    const bases = this.bases!
    const current = this.order.find(base => this.missing[base] > 0)
    this.options.onProgress?.({
      finishedBases: this.missing.filter(count => count === 0).length,
      totalBases: bases.length,
      current: current !== undefined ? bases[current] : undefined,
    })
  }
}
