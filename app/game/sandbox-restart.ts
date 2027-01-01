import { PlayedSandboxSlot, SandboxRestartRequest } from '../../common/games/sandbox-restart'
import { ALL_ASSIGNED_RACE_CHARS } from '../../common/races'
import { ALL_SANDBOX_CHEATS } from '../../common/sandbox/sandbox-cheats'

function readSlot(value: any): PlayedSandboxSlot | undefined {
  const race = ALL_ASSIGNED_RACE_CHARS.find(r => r === value?.race)
  if (!race || !Number.isInteger(value.slot) || value.slot < 0) {
    return undefined
  }
  const { slot, startLocation } = value
  return Number.isInteger(startLocation) && startLocation >= 0 && startLocation < 8
    ? { slot, race, startLocation }
    : { slot, race }
}

/** Reads the restart request a sandbox game sent, or returns `undefined` if it isn't a valid one. */
export function readSandboxRestart(payload: any): SandboxRestartRequest | undefined {
  if (
    !Array.isArray(payload?.slots) ||
    !Array.isArray(payload.cheats) ||
    typeof payload.inFront !== 'boolean' ||
    typeof payload.carriedOver !== 'object' ||
    payload.carriedOver === null
  ) {
    return undefined
  }
  return {
    slots: payload.slots.map(readSlot).filter((s: PlayedSandboxSlot | undefined) => !!s),
    cheats: ALL_SANDBOX_CHEATS.filter(c => payload.cheats.includes(c)),
    inFront: payload.inFront,
    carriedOver: payload.carriedOver,
  }
}
