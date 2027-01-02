import {
  GasSpots,
  MapPoint,
  MeasuredMiningBase,
  RaceMining,
  StandingOnMap,
} from '../../../common/mining-rates'
import { AssignedRaceChar } from '../../../common/races'

/** The data handed to a mining worker at construction time (via `workerData`). */
export interface MiningWorkerData {
  /** The map file to measure, which must still hash to `hash`. */
  path: string
  hash: string
  /** What stands on the map in a running game, to measure the bases that makes. */
  standing?: StandingOnMap
  /** Absolute path to the SQLite file that keeps the results. */
  dbPath: string
}

/**
 * Asks a mining worker to measure the base at this index for a race, and to keep the result if it's
 * one of the map file's.
 */
export interface MeasureRequest {
  type: 'measure'
  base: number
  race: AssignedRaceChar
}

/** Asks a mining worker where a building has the geyser at this place give more. */
export interface FindGasSpotsRequest {
  type: 'findGasSpots'
  geyser: MapPoint
  race: AssignedRaceChar
}

export type MiningWorkerRequest = MeasureRequest | FindGasSpotsRequest

export type MiningWorkerMessage =
  /**
   * Posted once the worker has read the map: its bases as they stand and as the file has them, with
   * the results already kept. `resultsVersion` is the version of what the engine measures.
   */
  | {
      type: 'opened'
      bases: MeasuredMiningBase[]
      fileBases: MeasuredMiningBase[]
      resultsVersion: number
    }
  /** The answer to a `MeasureRequest`. */
  | { type: 'measured'; rates: RaceMining }
  /** The answer to a `FindGasSpotsRequest`. */
  | { type: 'gasSpotsFound'; found: GasSpots }
  /** The answer to either, if it can't be done. */
  | { type: 'unmeasurable'; error: string }
  /** The worker can't go on. */
  | { type: 'failed'; reason: 'fileUnavailable' | 'notMelee' | 'crashed'; error: string }
  | { type: 'warning'; message: string }
