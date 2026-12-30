import { Tagged } from 'type-fest'
import { AssignedRaceChar } from '../races'
import { SandboxCheat } from '../sandbox/sandbox-cheats'

/**
 * What a sandbox game hands to the one started in its place (its speed, where its view is, and so
 * on). Only the game reads it.
 */
export type SandboxCarriedOver = Tagged<object, 'SandboxCarriedOver'>

/** How a player of a sandbox game is played, whatever of it was left to chance. */
export interface PlayedSandboxSlot {
  /** The index into `GameSetup.slots`. */
  slot: number
  race: AssignedRaceChar
  /** The player slot (0-7) the map placed the start location they started at for. */
  startLocation?: number
}

/**
 * A sandbox game's request to be started again on its map file, which changed in ways a running
 * game can't take on, played as it's being played now.
 */
export interface SandboxRestartRequest {
  slots: PlayedSandboxSlot[]
  /** The cheats that are on. */
  cheats: SandboxCheat[]
  /** Whether the game's window is in front, as the new game's is then to be. */
  inFront: boolean
  carriedOver: SandboxCarriedOver
}
