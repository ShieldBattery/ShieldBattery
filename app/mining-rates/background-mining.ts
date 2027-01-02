import { getErrorStack } from '../../common/errors'
import { MapMeasuring } from '../../common/mining-rates'
import { MinedFile, MiningMeasurer, NotMeleeMapError } from './mining-measurer'
import { SharedMiningRates } from './shared-mining-rates'

export interface BackgroundMiningOptions {
  measurer: Pick<MiningMeasurer, 'measure'>
  shared: Pick<SharedMiningRates, 'forget' | 'isAllTaken'>
  /** Says how far measuring all rates of the map with this hash is. */
  tell: (hash: string, measuring: MapMeasuring) => void
  logger: { verbose(message: string): void; error(message: string): void }
}

/** Measures maps without a demo of them, so that the server has their rates before there is one. */
export class BackgroundMining {
  /** The maps all rates are measured of, by their hash. */
  private readonly measuredAnew = new Map<string, { abort: AbortController; last: MapMeasuring }>()

  constructor(private readonly options: BackgroundMiningOptions) {}

  /** Measures what the server doesn't have of a map that was just published. */
  measureMissing(file: MinedFile): void {
    const { measurer, shared, logger } = this.options
    // The server may not have had the map yet when it was asked before
    shared.forget(file.hash)
    measurer.measure(file, { purpose: 'publishing' }).catch(err => {
      if (err instanceof NotMeleeMapError) {
        logger.verbose(`Not measuring the mining of ${file.hash}: ${err.message}`)
      } else {
        logger.error(`Couldn't measure the mining of ${file.hash}: ${getErrorStack(err)}`)
      }
    })
  }

  /** Measures all rates of a map for someone who manages maps, whatever is known of it. */
  measureAnew(file: MinedFile): void {
    const { hash } = file
    const ongoing = this.measuredAnew.get(hash)
    if (ongoing) {
      this.options.tell(hash, ongoing.last)
      return
    }

    const { measurer, shared, logger } = this.options
    const abort = new AbortController()
    const tell = (measuring: MapMeasuring) => {
      if (!abort.signal.aborted) {
        this.measuredAnew.set(hash, { abort, last: measuring })
        this.options.tell(hash, measuring)
      }
    }
    tell({ state: 'measuring' })
    shared.forget(hash)
    measurer
      .measure(file, {
        purpose: 'staff',
        what: 'anew',
        signal: abort.signal,
        onProgress: ({ bases, finishedBases }) =>
          tell({ state: 'measuring', finishedBases, totalBases: bases.length }),
      })
      .then(() => shared.isAllTaken(hash))
      .then(isAllTaken => {
        if (!isAllTaken) {
          throw new Error("the server didn't take all rates")
        }
        return { state: 'done' } as const
      })
      .catch(err => {
        if (!abort.signal.aborted) {
          logger.error(`Couldn't measure the mining of ${hash}: ${getErrorStack(err)}`)
        }
        return { state: 'failed' } as const
      })
      .then(result => {
        tell(result)
        if (this.measuredAnew.get(hash)?.abort === abort) {
          this.measuredAnew.delete(hash)
        }
      })
      .catch(err => {
        logger.error(`Error while telling of a measured map: ${getErrorStack(err)}`)
      })
  }

  /** Stops measuring all rates of the map with this hash. */
  stop(hash: string): void {
    const ongoing = this.measuredAnew.get(hash)
    if (ongoing) {
      this.measuredAnew.delete(hash)
      ongoing.abort.abort()
      this.options.tell(hash, { state: 'stopped' })
    }
  }
}
