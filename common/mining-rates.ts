import { AssignedRaceChar } from './races'

/** A place on a map, in pixels. */
export type MapPoint = readonly [x: number, y: number]

/**
 * What one worker alone on a mineral field brings in with Return Cargo pressed on every trip, and
 * when to press it.
 */
export interface TimedReturn {
  /** In minerals a minute at Fastest, with each press a little early or late, as a person's are. */
  perMinute: number
  /** Where it is sent to the field from first. Left out if that's straight from the town hall. */
  from?: MapPoint
  /**
   * When the command best acts, in frames after the worker has its cargo. The key has to be pressed
   * before that, by as long as a command takes to act.
   */
  acts: number
  /** The first and the last such moment that keeps at least half of what is gained. */
  window: readonly [first: number, last: number]
  /** Where the worker is on each frame from when it has its cargo until it hands it in. */
  walk: ReadonlyArray<MapPoint>
  /** The same of a worker that is left alone. */
  walkAlone: ReadonlyArray<MapPoint>
}

/** What one worker alone on a mineral field brings in, in minerals a minute at Fastest. */
export interface PatchRate {
  /** Sent to the field straight from below the town hall. */
  straight: number
  /** Sent there from the best spot; the same as `straight` if no spot makes a difference. */
  best: number
  /** Every spot that gives the best rate. Empty if no spot makes a difference. */
  spots: ReadonlyArray<MapPoint>
  /**
   * What pressing Return Cargo does, if it gains enough over `best`. It is never known of a base
   * that was changed in a demo.
   */
  timedReturn?: TimedReturn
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
  /** A race is missing if the base wasn't or couldn't be measured for it. */
  races: Readonly<Partial<Record<AssignedRaceChar, RaceMining>>>
  /** Whether it was made or changed in a running demo, so that the map file has no such base. */
  isChanged?: boolean
}

/** What someone who manages maps is told of a map that is measured for them. */
export type MapMeasuring =
  /** It goes on, or waits for another map. How many bases there are isn't known until it starts. */
  | { state: 'measuring'; finishedBases?: number; totalBases?: number }
  /** Every base was measured, and the server has the rates. */
  | { state: 'done' }
  | { state: 'failed' }
  | { state: 'stopped' }

/** What is asked of the server about the bases of a map file, which it may not have. */
export interface LookUpMiningRatesRequest {
  /** The hash of the map file, in hex. */
  mapHash: string
  /** The version of what the engine measures. Rates of another one aren't given. */
  resultsVersion: number
  /** The keys of the bases, each with the races that don't have to be given. */
  bases: ReadonlyArray<{ key: string; have: ReadonlyArray<AssignedRaceChar> }>
}

export interface LookUpMiningRatesResponse {
  /** Whether the server has the map file, and so takes what is measured of it. */
  takesRates: boolean
  /** The bases that were asked about, in their order. */
  bases: ReadonlyArray<{
    key: string
    /** The races the server has rates for. */
    races: ReadonlyArray<AssignedRaceChar>
    /** The rates for those of `races` that were asked for. */
    rates: Readonly<Partial<Record<AssignedRaceChar, RaceMining>>>
  }>
}

/** What was measured of one base of a map file, for the server to check and give to everyone. */
export interface SendMiningRatesRequest {
  mapHash: string
  resultsVersion: number
  /** The place of the base's town hall. */
  townHall: MapPoint
  races: Readonly<Partial<Record<AssignedRaceChar, RaceMining>>>
}

export interface SendMiningRatesResponse {
  /**
   * What became of the rates for each race:
   *
   * - `kept`: they are right, and given to everyone now
   * - `known`: the server had some at least as good already
   * - `refused`: they aren't what the server finds the base to give
   */
  outcomes: Readonly<Partial<Record<AssignedRaceChar, 'kept' | 'known' | 'refused'>>>
}

/** Something the app's main process has the page ask the server, which only the page logs in to. */
export type MiningRatesServerRequest =
  | { type: 'lookUp'; body: LookUpMiningRatesRequest }
  | { type: 'send'; body: SendMiningRatesRequest }

export type MiningRatesServerAnswer =
  /** The response to the kind of request that was made. */
  | { type: 'response'; body: LookUpMiningRatesResponse | SendMiningRatesResponse }
  /** The server is to be asked again, no sooner than this. */
  | { type: 'retry'; afterMs: number }
  | { type: 'failed'; error: string }

/** A unit on a map, by its type and where its center is. */
export type PlacedUnit = readonly [unitType: number, x: number, y: number]

/**
 * What a running demo has on its map besides units that move: mineral fields, geysers (one with a
 * gas building on it too) and buildings, whoever owns them.
 */
export interface StandingOnMap {
  /** What the map file places that isn't there. */
  gone: ReadonlyArray<PlacedUnit>
  /** What is there that the map file doesn't place, besides town halls. */
  added: ReadonlyArray<PlacedUnit>
  townHalls: ReadonlyArray<PlacedUnit>
}

/** What a running demo wants to know of how its map mines, in place of what it wanted before. */
export interface DemoMiningRequest {
  /** What the updates about this request will have as their `request`. */
  id: number
  /** The path of the copy of its map file the demo has on, which a save of the file changes. */
  mapPath: string
  /**
   * - `saved`: the rates that were measured before, and again those of bases that had some before
   *   they changed
   * - `measured`: every rate, measuring those that are missing
   * - `nothing`: no more than was measured so far
   */
  want: 'saved' | 'measured' | 'nothing'
  /** The base to measure before the others, by the place of its town hall. */
  first?: MapPoint
  /**
   * The race the demo shows rates for. It is measured before the others, and is the only one a base
   * that was changed in the demo is measured for.
   */
  race?: AssignedRaceChar
  /** What stands on the map. Left out, it is as its file has it. */
  standing?: StandingOnMap
}

/** A place for a building beside a geyser. */
export interface GasSpot {
  /** Where the building's center goes. */
  position: MapPoint
  /** What the geyser gives with the building there and 3 workers, in gas a minute at Fastest. */
  perMinute: number
}

/** Where a building has a geyser give more. */
export interface GasSpots {
  /** The unit type of the building. */
  building: number
  /**
   * Every place for it that makes a difference, the best one first. Some may be closed to it in the
   * game: what has creep, and where units are, isn't taken into account.
   */
  spots: ReadonlyArray<GasSpot>
}

/** What a running demo wants to know of a geyser, in place of any it wanted to know of before. */
export interface DemoGasSpotsRequest {
  /** What the answer will have as its `request`. */
  id: number
  /** The path of the copy of its map file the demo has on, which a save of the file changes. */
  mapPath: string
  /** The center of the geyser. */
  geyser: MapPoint
  /** The race of the workers and the building. */
  race: AssignedRaceChar
  /** What stands on the map. Left out, it is as its file has it. */
  standing?: StandingOnMap
}

/** What a running demo is told of a geyser it asked about. */
export interface DemoGasSpotsUpdate extends GasSpots {
  /** The `id` of the request this answers. */
  request: number
}

/** What a running demo is told of how its map mines. */
export interface DemoMiningUpdate {
  /** The `id` of the request this is about. */
  request: number
  /**
   * - `incomplete`: some bases were never measured, and aren't being measured
   * - `measuring`: the bases that aren't measured yet are being measured
   * - `complete`: there's nothing left to measure
   * - `failed`: what isn't measured yet can't be
   */
  state: 'incomplete' | 'measuring' | 'complete' | 'failed'
  finishedBases: number
  totalBases: number
  /**
   * The places of the town halls of the bases being measured: the next one of those never measured,
   * and all that are measured again because they changed. Those can be there in any state but
   * `failed`, and count as finished.
   */
  measuring: ReadonlyArray<MapPoint>
  /** The bases with something the demo wasn't told before. */
  bases: ReadonlyArray<MeasuredMiningBase>
  /** Whether `bases` are all there are, in place of any the demo was told of before. */
  areAllBases: boolean
}
