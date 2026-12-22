import { ProgressValues } from '../../common/progress'
import {
  getRequirementMetrics,
  getTitleProgress,
  isRequirementMet,
  TitleDefinition,
  TITLES,
} from '../../common/titles'

/** Titles that unlock one after another as the same measurements grow, lowest first. */
export interface TitleProgression {
  /** Identifies the progression among all of them. */
  key: string
  tiers: ReadonlyArray<TitleDefinition>
  /** The next title in the progression to unlock. */
  next: TitleDefinition
  /** How much of what `next` takes has been done, from 0 to 1. */
  completion: number
  /** What `next` takes, in the units of what it measures. */
  target: number
}

function groupIntoProgressions(
  titles: ReadonlyArray<TitleDefinition>,
): Map<string, TitleDefinition[]> {
  const byKey = new Map<string, TitleDefinition[]>()
  for (const title of titles) {
    const metrics = getRequirementMetrics(title.requirement)
    if (!metrics.length || title.secret) {
      continue
    }
    const key = `${title.track}:${metrics.join(',')}`
    const tiers = byKey.get(key)
    if (tiers) {
      tiers.push(title)
    } else {
      byKey.set(key, [title])
    }
  }
  return byKey
}

const PROGRESSIONS = groupIntoProgressions(TITLES)

/**
 * Returns the progressions that still have a title to unlock, the ones closest to their next title
 * first. Those that are equally close (usually because nothing has been done toward them) are
 * ordered by how little their next title takes. Secret titles are left out, and so are titles that
 * can't be worked toward.
 *
 * A title that's been earned but isn't held was revoked, and is never the next one, since nothing
 * the player does can unlock it again.
 */
export function getOpenProgressions(
  heldIds: ReadonlySet<string>,
  progress: Readonly<ProgressValues>,
): TitleProgression[] {
  const result: TitleProgression[] = []
  for (const [key, tiers] of PROGRESSIONS) {
    const next = tiers.find(
      tier => !heldIds.has(tier.id) && !isRequirementMet(tier.requirement, progress),
    )
    if (!next) {
      continue
    }
    const { current, target } = getTitleProgress(next.requirement, progress)!
    result.push({ key, tiers, next, completion: current / target, target })
  }
  return result.sort((a, b) => b.completion - a.completion || a.target - b.target)
}
