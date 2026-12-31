import { AssignedRaceChar } from './races'

/** A place on a map, in pixels. */
export type MapPoint = readonly [x: number, y: number]

/** What one worker alone on a mineral field brings in, in minerals a minute at Fastest. */
export interface PatchRate {
  /** Sent to the field straight from below the town hall. */
  straight: number
  /** Sent there from the best spot; the same as `straight` if no spot makes a difference. */
  best: number
  /** Every spot that gives the best rate. Empty if no spot makes a difference. */
  spots: ReadonlyArray<MapPoint>
}

export interface PatchMining {
  position: MapPoint
  /** Missing if a worker can't mine the field from this town hall. */
  rate?: PatchRate
}

/** What a geyser gives, in gas a minute at Fastest. */
export interface GeyserMining {
  position: MapPoint
  threeWorkers: number
  fourWorkers: number
}

/** How a base mines for one race. */
export interface RaceMining {
  patches: ReadonlyArray<PatchMining>
  geysers: ReadonlyArray<GeyserMining>
}

/** A base of a map file. */
export interface MiningBase {
  /**
   * What tells the base from every other: bases with the same key, in whatever map files, mine the
   * same.
   */
  key: string
  /** The center of where its town hall goes. */
  townHall: MapPoint
  /** The centers of its mineral fields. */
  minerals: ReadonlyArray<MapPoint>
  geysers: ReadonlyArray<MapPoint>
}

export interface MeasuredMiningBase extends MiningBase {
  /** A race is missing if the base couldn't be measured for it. */
  races: Readonly<Partial<Record<AssignedRaceChar, RaceMining>>>
}

export interface MiningMeasureProgress {
  finishedBases: number
  totalBases: number
  /** The base being measured, the first of them if there are several. */
  current: MiningBase | undefined
}

/** What a running demo wants to know of how its map mines. */
export type DemoMiningRequest =
  /** The rates that were measured before. */
  | { want: 'saved' }
  /** Every rate, measuring those that are missing, from the base and race in `first` on. */
  | { want: 'measured'; first?: { townHall: MapPoint; race: AssignedRaceChar } }
  /** No more than was measured so far. */
  | { want: 'nothing' }

/** What a running demo is told of how its map mines. */
export interface DemoMiningUpdate {
  /**
   * - `incomplete`: some bases aren't measured, and nothing is measuring them
   * - `measuring`: the bases that aren't measured yet are being measured
   * - `complete`: there's nothing left to measure
   * - `failed`: what isn't measured yet can't be
   */
  state: 'incomplete' | 'measuring' | 'complete' | 'failed'
  finishedBases: number
  totalBases: number
  /** The base being measured. */
  current?: MiningBase
  /** The bases with something the demo wasn't told before. */
  bases: ReadonlyArray<MeasuredMiningBase>
}
