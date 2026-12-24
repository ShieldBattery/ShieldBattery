/** A cheat a sandbox game can start with turned on. */
export type SandboxCheat =
  | 'revealMap'
  | 'invincible'
  | 'fastBuild'
  | 'noSupplyLimit'
  | 'noTechRequirements'
  | 'unlimitedEnergy'

export const ALL_SANDBOX_CHEATS: ReadonlyArray<SandboxCheat> = [
  'revealMap',
  'invincible',
  'fastBuild',
  'noSupplyLimit',
  'noTechRequirements',
  'unlimitedEnergy',
]
