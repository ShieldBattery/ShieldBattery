import { timeoutPromise } from '../../common/async/timeout-promise'
import { getErrorStack } from '../../common/errors'
import {
  LookUpMiningRatesRequest,
  LookUpMiningRatesResponse,
  MeasuredMiningBase,
  MiningBase,
  SendMiningRatesRequest,
  SendMiningRatesResponse,
} from '../../common/mining-rates'
import { ALL_ASSIGNED_RACE_CHARS } from '../../common/races'

/** How long to wait for what others measured before going on without it. */
export const LOOK_UP_TIMEOUT_MS = 5 * 1000

/** The server that what is measured is shared through. Its methods reject if it can't be reached. */
export interface MiningRatesServer {
  lookUp(request: LookUpMiningRatesRequest): Promise<LookUpMiningRatesResponse>
  /** Resolves with how long to wait if the server wants to be asked again later. */
  send(request: SendMiningRatesRequest): Promise<SendMiningRatesResponse | { retryAfterMs: number }>
}

export interface SharedMiningRatesOptions {
  server: MiningRatesServer
  logger: {
    verbose(message: string): void
    warning(message: string): void
    error(message: string): void
  }
}

/** A map file the server was asked about. */
interface AskedFile {
  resultsVersion: number
  /** Whether the server takes what is measured of it. `false` until it answers. */
  takesRates: boolean
  /** Whether the server refused anything that was sent of it. */
  isRefused?: boolean
  /** Settles with the server's answer, or once that takes too long. Unset after that. */
  answered?: Promise<void>
}

/**
 * What is measured of map files on this PC, and by everyone else, shared through the server.
 *
 * What others measured is only kept until the app is closed. It is asked for again in the next
 * session, which is also when the server gets what couldn't be sent before.
 */
export class SharedMiningRates {
  /** The map files the server was asked about, by their hash. */
  private readonly files = new Map<string, AskedFile>()
  /** What others measured, by the key of the base. */
  private readonly found = new Map<string, MeasuredMiningBase['races']>()
  /** What is still to be sent, by the key of the base. */
  private readonly unsent = new Map<string, SendMiningRatesRequest>()
  /** Settles once there's nothing left to be sent, with whether all of it was. */
  private sending: Promise<boolean> | undefined

  constructor(private readonly options: SharedMiningRatesOptions) {}

  /** What others measured of the base with `key`, as far as the server was asked. */
  get(key: string): MeasuredMiningBase['races'] | undefined {
    return this.found.get(key)
  }

  /**
   * Asks the server what it knows of the bases of a map file, and sends it what it doesn't. `bases`
   * have what was measured of them on this PC.
   *
   * Returns `undefined` if that was done already. Otherwise this resolves once `get` has what there
   * is, or the server can't be reached.
   */
  exchange(
    mapHash: string,
    resultsVersion: number,
    bases: ReadonlyArray<MeasuredMiningBase>,
  ): Promise<void> | undefined {
    const asked = this.files.get(mapHash)
    if (asked) {
      return asked.answered
    }
    const file: AskedFile = { resultsVersion, takesRates: false }
    this.files.set(mapHash, file)

    const [timeout, clear] = timeoutPromise(LOOK_UP_TIMEOUT_MS)
    const answered = this.lookUp(mapHash, file, bases).catch(err => {
      this.options.logger.warning(
        `Couldn't ask for the mining rates of ${mapHash}: ${getErrorStack(err)}`,
      )
      if (this.files.get(mapHash) === file) {
        this.files.delete(mapHash)
      }
    })
    file.answered = Promise.race([answered, timeout]).finally(() => {
      clear()
      file.answered = undefined
    })
    return file.answered
  }

  /** Has the server asked again about a map file it didn't have before. */
  forget(mapHash: string): void {
    this.files.delete(mapHash)
  }

  /** Sends the server what was just measured of a base, if it takes that. */
  add(mapHash: string, base: MiningBase, races: MeasuredMiningBase['races']): void {
    const file = this.files.get(mapHash)
    if (!file?.takesRates) {
      return
    }
    this.unsent.set(base.key, {
      mapHash,
      resultsVersion: file.resultsVersion,
      townHall: base.townHall,
      races: { ...this.unsent.get(base.key)?.races, ...races },
    })
    this.sending ??= this.sendAll()
      .then(
        () => true,
        err => {
          this.options.logger.warning(`Couldn't send mining rates: ${getErrorStack(err)}`)
          // Asking about the files again finds what the server is missing
          this.unsent.clear()
          this.files.clear()
          return false
        },
      )
      .finally(() => {
        this.sending = undefined
      })
  }

  /** Waits until all that was measured of a map file is sent. Returns whether the server took it. */
  async isAllTaken(mapHash: string): Promise<boolean> {
    const file = this.files.get(mapHash)
    if (!file?.takesRates) {
      return false
    }
    const isAllSent = !this.sending || (await this.sending)
    return isAllSent && !file.isRefused
  }

  private async lookUp(
    mapHash: string,
    file: AskedFile,
    bases: ReadonlyArray<MeasuredMiningBase>,
  ): Promise<void> {
    const { resultsVersion } = file
    const response = await this.options.server.lookUp({
      mapHash,
      resultsVersion,
      bases: bases.map(({ key, races }) => ({
        key,
        have: ALL_ASSIGNED_RACE_CHARS.filter(race => races[race]),
      })),
    })
    file.takesRates = response.takesRates
    const known = new Map(response.bases.map(base => [base.key, base]))
    for (const base of bases) {
      const { races = [], rates } = known.get(base.key) ?? {}
      if (rates) {
        this.found.set(base.key, { ...this.found.get(base.key), ...rates })
      }
      const missing = ALL_ASSIGNED_RACE_CHARS.filter(
        race => base.races[race] && !races.includes(race),
      )
      if (missing.length) {
        this.add(mapHash, base, Object.fromEntries(missing.map(race => [race, base.races[race]])))
      }
    }
  }

  /** Sends one base after another, until there are none left. */
  private async sendAll(): Promise<void> {
    const { server, logger } = this.options
    for (const [key, request] of this.unsent) {
      this.unsent.delete(key)
      const response = await server.send(request)
      if ('retryAfterMs' in response) {
        const races = { ...request.races, ...this.unsent.get(key)?.races }
        this.unsent.set(key, { ...request, races })
        await timeoutPromise(response.retryAfterMs)[0]
        continue
      }
      for (const race of ALL_ASSIGNED_RACE_CHARS) {
        if (response.outcomes[race] === 'refused') {
          const file = this.files.get(request.mapHash)
          if (file) {
            file.isRefused = true
          }
          logger.error(
            `The server refused the mining rates for '${race}' at ${request.townHall.join(', ')} ` +
              `of ${request.mapHash}`,
          )
        }
      }
    }
  }
}
