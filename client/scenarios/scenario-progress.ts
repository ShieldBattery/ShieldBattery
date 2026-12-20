import { ScenarioBest, ScenarioProgressJson } from '../../common/sandbox/scenario-api'

/** What a viewer's progress at a scenario shows, from their rows at each version they played. */
export interface ShownProgress {
  /**
   * The row whose attempts and passes are shown: the one at the version the viewer plays, or, if
   * they haven't played it yet, the one at the newest version they did play.
   */
  row?: ScenarioProgressJson
  /**
   * The best level shown, and the version it was earned on: the one at the version the viewer
   * plays, or else the one at the newest older version that has one.
   */
  best?: { best: ScenarioBest; version: number }
  /** When the viewer last played any version. */
  lastPlayedAt?: number
}

/**
 * Picks what to show of a viewer's progress at a scenario they play at `version`. Results stay with
 * the version they were earned on, so older ones are shown only where the current version has none
 * yet, and are then marked with their version.
 */
export function shownProgress(
  version: number,
  rows: ReadonlyArray<ScenarioProgressJson>,
): ShownProgress {
  const newestFirst = rows.toSorted((a, b) => b.version - a.version)
  const current = newestFirst.find(r => r.version === version)
  const row = current ?? newestFirst.find(r => r.version < version)
  const bestRow =
    current?.best !== undefined
      ? current
      : newestFirst.find(r => r.version < version && r.best !== undefined)
  const lastPlayedAt = rows.length ? Math.max(...rows.map(r => r.lastPlayedAt)) : undefined
  return {
    row,
    best: bestRow?.best ? { best: bestRow.best, version: bestRow.version } : undefined,
    lastPlayedAt,
  }
}
