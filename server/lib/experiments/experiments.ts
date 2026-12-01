import { createHash } from 'node:crypto'
import { inject, singleton } from 'tsyringe'
import { SbUserId } from '../../../common/users/sb-user-id'
import logger from '../logging/logger'

export enum Experiment {
  RankedEmailVerification = 'rankedEmailVerification',
}

const EXPERIMENT_NAMES: ReadonlySet<string> = new Set(Object.values(Experiment))

/** Maps each experiment to the percentage (0-100) of users enrolled in it. */
export type ExperimentRollouts = ReadonlyMap<Experiment, number>

export const EXPERIMENT_ROLLOUTS_TOKEN = 'ExperimentRollouts'

/**
 * Parses a `name=percent,name=percent` list. Unknown names and unparsable percentages are logged
 * and skipped; percentages are clamped to 0-100.
 */
export function parseExperimentRollouts(spec: string | undefined): Map<Experiment, number> {
  const rollouts = new Map<Experiment, number>()
  for (const entry of (spec ?? '').split(',')) {
    const trimmed = entry.trim()
    if (!trimmed) {
      continue
    }

    const [name, percentStr, ...rest] = trimmed.split('=').map(s => s.trim())
    const percent = percentStr ? Number(percentStr) : NaN
    if (!EXPERIMENT_NAMES.has(name) || rest.length || !Number.isFinite(percent)) {
      logger.warn(`ignoring invalid SB_EXPERIMENTS entry: "${trimmed}"`)
      continue
    }

    rollouts.set(name as Experiment, Math.min(100, Math.max(0, percent)))
  }
  return rollouts
}

/**
 * Maps a user to a stable position in [0, 100) for an experiment. Each experiment buckets users
 * independently of the others.
 */
export function getExperimentBucket(experiment: string, userId: SbUserId): number {
  const digest = createHash('sha256').update(`${experiment}:${userId}`).digest()
  // 48 bits keeps the integer exactly representable in a double.
  return (digest.readUIntBE(0, 6) / 2 ** 48) * 100
}

/** A deterministic percentage rollout: a user gets the same answer for an experiment every time. */
@singleton()
export class ExperimentService {
  private rollouts: ExperimentRollouts

  constructor(
    @inject(EXPERIMENT_ROLLOUTS_TOKEN, { isOptional: true }) rollouts?: ExperimentRollouts,
  ) {
    this.rollouts = rollouts ?? parseExperimentRollouts(process.env.SB_EXPERIMENTS)
  }

  async isEnrolled(experiment: Experiment, userId: SbUserId): Promise<boolean> {
    const percent = this.rollouts.get(experiment) ?? 0
    return getExperimentBucket(experiment, userId) < percent
  }
}
