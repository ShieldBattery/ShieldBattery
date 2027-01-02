import path from 'node:path'
import { Worker } from 'node:worker_threads'
import createDeferred, { Deferred } from '../../common/async/deferred'
import { getErrorStack } from '../../common/errors'
import {
  GasSpots,
  MapPoint,
  MeasuredMiningBase,
  MiningBase,
  RaceMining,
  StandingOnMap,
} from '../../common/mining-rates'
import { ALL_ASSIGNED_RACE_CHARS, AssignedRaceChar } from '../../common/races'
import { SharedMiningRates } from './shared-mining-rates'
import {
  MeasureRequest,
  MiningWorkerData,
  MiningWorkerMessage,
  MiningWorkerRequest,
} from './worker/messages'

/** How many threads measure while StarCraft runs, so the game keeps the rest of the PC. */
export const MAX_THREADS_BESIDE_GAME = 2
/** How often a paused measurement looks whether it can go on. */
export const PAUSE_CHECK_MS = 1000

/**
 * What maps are measured for, the most urgent first. Maps are measured one at a time for each, and
 * a measurement pauses for as long as there are any for something more urgent:
 *
 * - `demo`: a running demo shows the rates
 * - `staff`: someone who manages maps asked for it
 * - `publishing`: the map was just published. This pauses while StarCraft runs, too.
 */
const MEASURE_PURPOSES = ['demo', 'staff', 'publishing'] as const
export type MeasurePurpose = (typeof MEASURE_PURPOSES)[number]

/**
 * How long a worker may take to read the map, or to do one thing it's asked, before that is taken as
 * failed. Either takes a few seconds at most, even on a slow PC.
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
  postMessage(request: MiningWorkerRequest): void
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
  /** What others measured, which is used as if it was measured here. Left out, nothing is shared. */
  shared?: Pick<SharedMiningRates, 'exchange' | 'forget' | 'get' | 'add'>
  logger: { verbose(message: string): void; warning(message: string): void }
  createWorker?: (data: MiningWorkerData) => MiningWorker
}

/** A map file, in the version that has this hash. */
export interface MinedFile {
  path: string
  hash: string
}

/**
 * What a running demo was told of its map's bases. It is gone with the demo, other than what was
 * measured of the map file.
 */
export interface KnownToDemo {
  /** The rates of bases the demo has or had that no map file does, by their keys. */
  changed: Map<string, MeasuredMiningBase['races']>
  /** The bases of the versions of the map file the demo had before. */
  earlier: ReadonlyArray<MeasuredMiningBase>
}

/** What a running demo makes of its map file. */
export interface DemoedMap {
  /** Left out if everything is as the map file has it. */
  standing?: StandingOnMap
  known: KnownToDemo
}

/** How far a measurement is. */
export interface MeasureProgress {
  /** Every base, in the engine's order, with all that is known of it. */
  bases: ReadonlyArray<MeasuredMiningBase>
  /** Those something was measured of since the progress was last reported. */
  measured: ReadonlyArray<MeasuredMiningBase>
  /** How many bases there's nothing left to measure of, and those being measured again. */
  finishedBases: number
  /** The next one of the other bases that is measured, and all that are measured again. */
  measuring: ReadonlyArray<MeasuredMiningBase>
}

export interface LookUpOptions {
  demoed?: DemoedMap
  /** Stops the measurement, which then rejects with the signal's reason. */
  signal?: AbortSignal
}

export interface FindGasSpotsOptions {
  /** The center of the geyser. */
  geyser: MapPoint
  /** The race of the workers and the building. */
  race: AssignedRaceChar
  /** What stands on the map in a running game. Left out if everything is as the file has it. */
  standing?: StandingOnMap
  /** Stops the search, which then rejects with the signal's reason. */
  signal?: AbortSignal
}

export interface MeasureMapOptions extends LookUpOptions {
  /** What the map is measured for. `demo` if left out. */
  purpose?: MeasurePurpose
  /**
   * What to measure:
   *
   * - `everything`: every base for every race that isn't yet, other than those changed in a demo
   * - `anew`: every base of a map file for every race, whatever was measured before
   * - `again`: only the bases that had rates before they changed, for those races. One changed in a
   *   demo counts as having had some if none of the map file's is where it is, but others have some
   *
   * Either way, a base changed in a demo is only measured for `race`.
   */
  what?: 'everything' | 'anew' | 'again'
  /** The base to measure before those that weren't measured before, by its town hall's place. */
  first?: MapPoint
  /** The race to measure before the others. */
  race?: AssignedRaceChar
  /** Called once it's known what there is to measure, and as each base is done. */
  onProgress?: (progress: MeasureProgress) => void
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
  /** The last measurement for each purpose, and how many there are that go on or wait. */
  private readonly queues: Record<MeasurePurpose, { last: Promise<unknown>; count: number }> = {
    demo: { last: Promise.resolve(), count: 0 },
    staff: { last: Promise.resolve(), count: 0 },
    publishing: { last: Promise.resolve(), count: 0 },
  }
  /** How many searches for spots are going on, each of which takes a thread. */
  private searches = 0
  /** The spots that were found, by the base, the geyser and the race. */
  private readonly foundGasSpots = new Map<string, GasSpots>()

  constructor(private readonly options: MiningMeasurerOptions) {}

  /**
   * Measures the bases of a melee map file, and returns them in the engine's order. Maps are
   * measured in the order they're asked for, other than that the more urgent ones go first.
   */
  measure(file: MinedFile, options: MeasureMapOptions = {}): Promise<MeasuredMiningBase[]> {
    const { purpose = 'demo', signal } = options
    const queue = this.queues[purpose]
    queue.count += 1
    const result = queue.last
      .then(() => {
        signal?.throwIfAborted()
        return new Measurement(this.options, file, options, () => this.maxThreads(purpose)).run()
      })
      .finally(() => {
        queue.count -= 1
      })
    queue.last = result.catch(() => {})
    return result
  }

  /**
   * Returns the bases of a melee map file, in the engine's order, with only what was measured of
   * them before. This doesn't wait for anything that is being measured.
   */
  async lookUp(file: MinedFile, options: LookUpOptions = {}): Promise<MeasuredMiningBase[]> {
    options.signal?.throwIfAborted()
    return new Measurement(this.options, file, options).run()
  }

  /**
   * Finds where one building has a geyser give more to three workers, without taking from the base's
   * minerals. This doesn't wait for a measurement, which leaves a thread to it where it can. What is
   * found is remembered, as most of what changes on a map leaves the base of the geyser as it was.
   */
  async findGasSpots(
    file: MinedFile,
    { geyser, race, standing, signal }: FindGasSpotsOptions,
  ): Promise<GasSpots> {
    signal?.throwIfAborted()
    const done = createDeferred<GasSpots>()
    const onAbort = () => done.reject(signal!.reason)
    signal?.addEventListener('abort', onAbort)
    this.searches += 1
    let key: string | undefined
    const worker = new WorkerOnMap(this.options, file, standing, {
      onAnswer: answer => {
        if (answer.type === 'opened') {
          const base = answer.bases.find(b => b.geysers.some(g => isSamePoint(g, geyser)))
          key = base && [base.key, ...geyser, race].join()
          const found = key && this.foundGasSpots.get(key)
          if (found) {
            done.resolve(found)
          } else {
            worker.ask({ type: 'findGasSpots', geyser, race })
          }
        } else if (answer.type === 'gasSpotsFound') {
          if (key) {
            this.foundGasSpots.set(key, answer.found)
          }
          done.resolve(answer.found)
        } else if (answer.type === 'unmeasurable') {
          done.reject(new Error(answer.error))
        }
      },
      onFailure: err => done.reject(err),
    })
    try {
      return await done
    } finally {
      this.searches -= 1
      signal?.removeEventListener('abort', onAbort)
      worker.end()
    }
  }

  /** Sends the server what was measured of a map file before the server had it. */
  async shareKept(file: MinedFile): Promise<void> {
    const { shared } = this.options
    if (!shared) {
      return
    }
    const done = createDeferred<void>()
    const worker = new WorkerOnMap(this.options, file, undefined, {
      onAnswer: answer => {
        if (answer.type === 'opened') {
          shared.forget(file.hash)
          done.resolve(shared.exchange(file.hash, answer.resultsVersion, answer.fileBases))
        }
      },
      onFailure: err => done.reject(err),
    })
    try {
      await done
    } finally {
      worker.end()
    }
  }

  /** How many threads a measurement may have now. It has to pause if that is none. */
  private maxThreads(purpose: MeasurePurpose): number {
    const { cpuThreads, isGameRunning } = this.options
    const moreUrgent = MEASURE_PURPOSES.slice(0, MEASURE_PURPOSES.indexOf(purpose))
    if (
      moreUrgent.some(other => this.queues[other].count > 0) ||
      (purpose === 'publishing' && isGameRunning())
    ) {
      return 0
    }
    const half = Math.floor(cpuThreads / 2)
    const all = isGameRunning() ? Math.min(MAX_THREADS_BESIDE_GAME, half) : half
    return Math.max(1, all - this.searches)
  }
}

function isSamePoint(a: MapPoint, b: MapPoint): boolean {
  return a[0] === b[0] && a[1] === b[1]
}

/** Whether one of the bases is what became of the other: they share a resource or the town hall. */
function isSameBase(a: MiningBase, b: MiningBase): boolean {
  const shares = (x: ReadonlyArray<MapPoint>, y: ReadonlyArray<MapPoint>) =>
    x.some(p => y.some(q => isSamePoint(p, q)))
  return (
    isSamePoint(a.townHall, b.townHall) ||
    shares(a.minerals, b.minerals) ||
    shares(a.geysers, b.geysers)
  )
}

function hasRates(base: MeasuredMiningBase): boolean {
  return ALL_ASSIGNED_RACE_CHARS.some(race => !!base.races[race])
}

/** What there is to measure of a base. */
interface BasePlan {
  /** Whether it is measured because it changed, after it had rates. */
  isAgain: boolean
  /** The races to measure, the first one first. */
  races: AssignedRaceChar[]
  /** Whether there's nothing left to measure of it, besides what is measured again. */
  isFinished: boolean
  /** Whether that is so once `races` are measured. */
  willBeFinished: boolean
}

function planBase(
  base: MeasuredMiningBase,
  fileBases: ReadonlyArray<MeasuredMiningBase>,
  { what = 'everything', race: firstRace, demoed }: MeasureMapOptions,
): BasePlan {
  if (what === 'anew') {
    return {
      isAgain: false,
      races: [...ALL_ASSIGNED_RACE_CHARS],
      isFinished: false,
      willBeFinished: true,
    }
  }
  const missing = ALL_ASSIGNED_RACE_CHARS.filter(race => !base.races[race]).sort(
    (a, b) => Number(b === firstRace) - Number(a === firstRace),
  )
  const earlier = demoed?.known.earlier ?? []
  const were = (base.isChanged ? [...fileBases, ...earlier] : earlier).filter(b =>
    isSameBase(b, base),
  )

  if (base.isChanged) {
    const isAgain = were.length ? were.some(hasRates) : [...fileBases, ...earlier].some(hasRates)
    const wanted = missing.filter(race => race === firstRace)
    const races = isAgain || what === 'everything' ? wanted : []
    return {
      isAgain,
      races,
      isFinished: isAgain || !wanted.length,
      willBeFinished: races.length === wanted.length,
    }
  }
  const before = missing.filter(race => were.some(b => b.races[race]))
  const races = what === 'everything' ? missing : before
  return {
    isAgain: before.length > 0,
    races,
    isFinished: before.length === missing.length,
    willBeFinished: races.length === missing.length,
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

/** What a worker says once it has done what it was last to do. */
type Answer = Exclude<MiningWorkerMessage, { type: 'warning' | 'failed' }>

interface WorkerListener {
  onAnswer: (answer: Answer) => void
  /** Called if the worker can't go on, or takes too long to. */
  onFailure: (err: Error) => void
}

/** A worker that reads a map file, and then does what it is asked, one thing at a time. */
class WorkerOnMap {
  private readonly worker: MiningWorker
  private timer: NodeJS.Timeout | undefined
  private isEnded = false

  constructor(
    { createWorker = startWorker, dbPath, logger }: MiningMeasurerOptions,
    { path, hash }: MinedFile,
    standing: StandingOnMap | undefined,
    private readonly listener: WorkerListener,
  ) {
    this.worker = createWorker({ path, hash, standing, dbPath })
    this.expectAnswer()

    let fatalError: unknown
    this.worker
      .on('message', message => {
        if (this.isEnded) {
          return
        }
        if (message.type === 'warning') {
          logger.warning(`Measuring mining: ${message.message}`)
        } else if (message.type === 'failed') {
          listener.onFailure(failureError(message))
        } else {
          clearTimeout(this.timer)
          listener.onAnswer(message)
        }
      })
      .on('error', err => {
        // `exit` fires after this and is the failure.
        fatalError = err
      })
      .on('exit', () => {
        if (!this.isEnded) {
          const cause = fatalError ? `: ${getErrorStack(fatalError) ?? String(fatalError)}` : ''
          listener.onFailure(new Error(`mining worker exited while measuring${cause}`))
        }
      })
  }

  ask(request: MiningWorkerRequest): void {
    this.worker.postMessage(request)
    this.expectAnswer()
  }

  /** Ends the worker, whatever it's in the middle of. */
  end(): void {
    this.isEnded = true
    clearTimeout(this.timer)
    this.worker.terminate().catch(() => {})
  }

  private expectAnswer(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.listener.onFailure(
        new Error(`mining worker didn't respond within ${RESPONSE_TIMEOUT_MS}ms`),
      )
    }, RESPONSE_TIMEOUT_MS)
  }
}

interface PoolWorker {
  worker: WorkerOnMap
  /** Whether it has read the map, and so can measure. */
  isReady: boolean
  /** What the worker was asked to measure and hasn't answered yet. */
  job?: MeasureRequest
}

/** One run over one map file. */
class Measurement {
  private readonly done: Deferred<MeasuredMiningBase[]> = createDeferred()
  private readonly workers = new Set<PoolWorker>()
  private bases: MeasuredMiningBase[] | undefined
  private plans: BasePlan[] = []
  /** The indices of the bases, in the order to measure them in. */
  private order: number[] = []
  private jobs: MeasureRequest[] = []
  /** How many races of each base are still to be answered. */
  private missing: number[] = []
  /** The indices of the bases something was measured of since the progress was last reported. */
  private unreported = new Set<number>()
  /** Runs out when it's time to look whether it can go on, while it's paused. */
  private pauseTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly measurer: MiningMeasurerOptions,
    private readonly file: MinedFile,
    private readonly options: MeasureMapOptions,
    /**
     * How many threads it may have now. Left out, it only has what was measured before, and measures
     * nothing.
     */
    private readonly maxThreads?: () => number,
  ) {}

  async run(): Promise<MeasuredMiningBase[]> {
    const { signal } = this.options
    const onAbort = () => this.done.reject(signal!.reason)
    signal?.addEventListener('abort', onAbort)
    try {
      this.addFirstWorker()
      return await this.done
    } finally {
      signal?.removeEventListener('abort', onAbort)
      clearTimeout(this.pauseTimer)
      for (const worker of this.workers) {
        this.endWorker(worker)
      }
    }
  }

  /** Adds the worker that says what there is to do before any others start. */
  private addFirstWorker(): void {
    if (this.maxThreads?.() === 0) {
      this.pauseTimer = setTimeout(() => this.addFirstWorker(), PAUSE_CHECK_MS)
    } else {
      this.addWorker()
    }
  }

  private addWorker(): void {
    const added: PoolWorker = {
      worker: new WorkerOnMap(this.measurer, this.file, this.options.demoed?.standing, {
        onAnswer: answer => this.onAnswer(added, answer),
        onFailure: err => this.done.reject(err),
      }),
      isReady: false,
    }
    this.workers.add(added)
  }

  private endWorker(worker: PoolWorker): void {
    this.workers.delete(worker)
    worker.worker.end()
  }

  private onAnswer(worker: PoolWorker, answer: Answer): void {
    switch (answer.type) {
      case 'opened':
        if (!this.maxThreads) {
          this.done.resolve(this.withOtherRates(answer.bases))
          return
        }
        worker.isReady = true
        if (!this.bases) {
          const { resultsVersion, fileBases } = answer
          const exchange = this.measurer.shared?.exchange(this.file.hash, resultsVersion, fileBases)
          if (exchange) {
            exchange.then(() => this.start(answer)).catch(err => this.done.reject(err))
          } else {
            this.start(answer)
          }
          return
        }
        break
      case 'measured':
        this.finishJob(worker, answer.rates)
        break
      case 'unmeasurable': {
        const { base, race } = worker.job!
        this.measurer.logger.warning(
          `Couldn't measure the base at ${this.bases![base].townHall.join(', ')} ` +
            `for '${race}': ${answer.error}`,
        )
        this.finishJob(worker, undefined)
        break
      }
      case 'gasSpotsFound':
        return
      default:
        answer satisfies never
    }
    this.goOn()
  }

  /** Starts measuring what is missing, now that the first worker has read the map. */
  private start({ bases, fileBases }: Extract<Answer, { type: 'opened' }>): void {
    if (!this.workers.size) {
      // It was stopped in the meantime
      return
    }
    this.plan(this.withOtherRates(bases), this.withOtherRates(fileBases))
    this.goOn()
  }

  private goOn(): void {
    if (this.missing.every(count => count === 0)) {
      this.done.resolve(this.bases!)
      return
    }
    this.assignJobs(this.maxThreads!())
  }

  /** Adds the rates that aren't among those kept on this PC: a demo's own, and what others measured. */
  private withOtherRates(bases: MeasuredMiningBase[]): MeasuredMiningBase[] {
    const changed = this.options.demoed?.known.changed
    const { shared } = this.measurer
    return bases.map(base => ({
      ...base,
      races: base.isChanged
        ? (changed?.get(base.key) ?? {})
        : { ...shared?.get(base.key), ...base.races },
    }))
  }

  /** Lists what is missing, in the order to measure it in. */
  private plan(bases: MeasuredMiningBase[], fileBases: MeasuredMiningBase[]): void {
    this.bases = bases
    const plans = bases.map(base => planBase(base, fileBases, this.options))
    this.plans = plans
    const { first } = this.options
    const rank = (base: number) => {
      if (plans[base].isAgain) {
        return 0
      }
      return first && isSamePoint(bases[base].townHall, first) ? 1 : 2
    }
    this.order = bases.map((_, i) => i).sort((a, b) => rank(a) - rank(b))
    this.jobs = this.order.flatMap(base =>
      plans[base].races.map(race => ({ type: 'measure' as const, base, race })),
    )
    this.missing = plans.map(({ races }) => races.length)
    this.measurer.logger.verbose(
      `Measuring mining at ${this.missing.filter(count => count > 0).length} of ` +
        `${bases.length} bases of ${this.file.hash}`,
    )
    this.reportProgress()
  }

  private finishJob(worker: PoolWorker, rates: RaceMining | undefined): void {
    const { base, race } = worker.job!
    worker.job = undefined
    const bases = this.bases!
    if (rates) {
      const { key, races, isChanged } = bases[base]
      bases[base] = { ...bases[base], races: { ...races, [race]: rates } }
      if (isChanged) {
        this.options.demoed?.known.changed.set(key, bases[base].races)
      } else {
        this.measurer.shared?.add(this.file.hash, bases[base], { [race]: rates })
      }
      this.unreported.add(base)
    }
    this.missing[base] -= 1
    if (this.missing[base] === 0) {
      this.reportProgress()
    }
  }

  /**
   * Gives the workers that wait for one a job each, with as many workers as there may be now: that
   * changes when a game starts or ends, with a search for spots, and with other measurements. If
   * there may be none, this is tried again later.
   */
  private assignJobs(maxThreads: number): void {
    for (const worker of this.workers) {
      if (worker.job) {
        continue
      }
      if (!this.jobs.length || this.workers.size > maxThreads) {
        this.endWorker(worker)
      } else if (worker.isReady) {
        worker.job = this.jobs.shift()!
        worker.worker.ask(worker.job)
      }
    }
    const busy = Array.from(this.workers).filter(({ job }) => job).length
    const wanted = Math.min(maxThreads, busy + this.jobs.length)
    while (this.workers.size < wanted) {
      this.addWorker()
    }
    if (!this.workers.size) {
      this.pauseTimer = setTimeout(() => this.goOn(), PAUSE_CHECK_MS)
    }
  }

  private reportProgress(): void {
    const bases = this.bases!
    const unfinished = this.order.filter(base => this.missing[base] > 0)
    const next = unfinished.find(base => !this.plans[base].isAgain)
    const measuring = unfinished.filter(base => base === next || this.plans[base].isAgain)
    const finished = this.plans.filter(
      (plan, base) => plan.isFinished || (plan.willBeFinished && this.missing[base] === 0),
    )
    const measured = Array.from(this.unreported, base => bases[base])
    this.unreported.clear()
    this.options.onProgress?.({
      bases: [...bases],
      measured,
      finishedBases: finished.length,
      measuring: measuring.map(base => bases[base]),
    })
  }
}
