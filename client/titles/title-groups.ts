import { TFunction } from 'i18next'
import { raceCharToLabel } from '../../common/races'
import { TitleDefinition, TITLES, TitleTrack } from '../../common/titles'

/** The sections that a player's own titles are listed in. */
type TitleGroupId = 'p' | 't' | 'z' | 'r' | 'competition' | 'modes' | 'milestones' | 'special'

/** The tracks in each group, in display order. */
const GROUPS: ReadonlyArray<[id: TitleGroupId, tracks: ReadonlyArray<TitleTrack>]> = [
  ['special', [TitleTrack.Staff, TitleTrack.Community, TitleTrack.Feats]],
  ['p', [TitleTrack.Protoss]],
  ['t', [TitleTrack.Terran]],
  ['z', [TitleTrack.Zerg]],
  ['r', [TitleTrack.Random]],
  ['competition', [TitleTrack.Rank, TitleTrack.Ranked, TitleTrack.League]],
  ['modes', [TitleTrack.Mode]],
  [
    'milestones',
    [
      TitleTrack.EveryRace,
      TitleTrack.GamesPlayed,
      TitleTrack.TimePlayed,
      TitleTrack.Veteran,
      TitleTrack.Starter,
    ],
  ],
]

export interface TitleGroup {
  id: TitleGroupId
  titles: ReadonlyArray<TitleDefinition>
}

/** Sorts the held titles into groups, with the hardest title of each progression first. */
export function groupHeldTitles(heldIds: ReadonlySet<string>): TitleGroup[] {
  return GROUPS.map(([id, tracks]) => ({
    id,
    titles: tracks.flatMap(track =>
      TITLES.filter(title => title.track === track && heldIds.has(title.id)).toReversed(),
    ),
  })).filter(group => group.titles.length > 0)
}

export function getTitleGroupLabel(id: TitleGroupId, t: TFunction): string {
  switch (id) {
    case 'p':
    case 't':
    case 'z':
    case 'r':
      return raceCharToLabel(id, t)
    case 'competition':
      return t('titles.groups.competition', 'Ladder and leagues')
    case 'modes':
      return t('titles.groups.modes', 'Game modes')
    case 'milestones':
      return t('titles.groups.milestones', 'Milestones')
    case 'special':
      return t('titles.groups.special', 'Special')
    default:
      return id satisfies never
  }
}
