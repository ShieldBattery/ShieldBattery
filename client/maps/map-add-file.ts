import { TFunction } from 'i18next'
import { filterColorCodes } from '../../common/maps'
import { SbUserId } from '../../common/users/sb-user-id'
import { protectedMapText } from './map-publish'

/** What deciding how a file joins a map needs to know about it. */
export interface AddFileFacts {
  listed: boolean
  /** Who published the file, while it's listed. */
  publisherId?: SbUserId
  /** Whether the viewer was the first to upload the file. */
  isOwnVersion: boolean
  /** The map the file is in now. */
  family: {
    id: string
    name: string
    /** How many of the map's files the viewer can see. */
    fileCount: number
    /** Whether any of the map's files is listed. */
    listed: boolean
    ownerId?: SbUserId
    /** Whether staff credited the map to a maker. */
    credited: boolean
  }
}

/** Why a file can't be added to a map. */
export type AddFileUnavailableReason =
  /** It's listed with another map, or published by someone else. */
  | 'listedElsewhere'
  /** It's a version of another map that has published ones. */
  | 'inOtherMap'
  /** Its own map has a maker or a credit, which moving the file would merge away. */
  | 'protected'
  /** Someone else uploaded it first, and the viewer can only add their own versions. */
  | 'uploadedByOther'

/** What lets the viewer add files to a map. */
export type AddFileRole =
  /** They can manage maps. */
  | 'staff'
  /** They're the map's maker. */
  | 'maker'
  /** Nobody is the map's maker, and they uploaded one of its versions. */
  | 'uploader'

/** How a file joins a map the viewer is adding it to. */
export type AddFilePlan =
  /** The file moves in, published or not as it is, leaving the map it's in. */
  | { kind: 'move' }
  /** The file is in the map already. */
  | { kind: 'alreadyHere' }
  | { kind: 'unavailable'; reason: AddFileUnavailableReason; mapName: string }

/**
 * Decides how `file` can join the map `familyId`, which `viewerId` can add files to as `role`. These
 * are the server's rules for linking a file, as far as the client can tell them.
 *
 * Staff can move any file into the map, so neither another map's maker or credit nor the file
 * sharing its map with other files stops them. Of the listed files in their library, though, only
 * one they published that's alone in its map is offered: any other is a file of a map players
 * already know it by, which staff move it out of from that map's Files card.
 */
export function planAddFile(
  file: AddFileFacts,
  familyId: string,
  viewerId: SbUserId,
  role: AddFileRole,
): AddFilePlan {
  if (file.family.id === familyId) {
    return { kind: 'alreadyHere' }
  }
  const unavailable = (reason: AddFileUnavailableReason): AddFilePlan => ({
    kind: 'unavailable',
    reason,
    mapName: file.family.name,
  })
  const alone = file.family.fileCount <= 1
  // Moving a file out of a map it's alone in merges that map away
  const isProtected =
    role !== 'staff' &&
    alone &&
    (file.family.credited ||
      (file.family.ownerId !== undefined && file.family.ownerId !== viewerId))

  if (file.listed) {
    if (role === 'uploader' || file.publisherId !== viewerId || !alone) {
      return unavailable('listedElsewhere')
    }
  } else if (role === 'uploader' && !file.isOwnVersion) {
    return unavailable('uploadedByOther')
  } else if (role !== 'staff' && !alone && file.family.listed) {
    return unavailable('inOtherMap')
  }
  return isProtected ? unavailable('protected') : { kind: 'move' }
}

/** Says why a file can't be added to a map. */
export function addFileUnavailableText(
  plan: Extract<AddFilePlan, { kind: 'unavailable' }>,
  t: TFunction,
): string {
  const mapName = filterColorCodes(plan.mapName)
  switch (plan.reason) {
    case 'listedElsewhere':
      return t(
        'maps.owner.publishedElsewhere',
        'This version is already published in {{mapName}}.',
        {
          mapName,
        },
      )
    case 'inOtherMap':
      return t('maps.owner.inOtherMap', 'This version is already part of {{mapName}}.', { mapName })
    case 'protected':
      return protectedMapText(t)
    case 'uploadedByOther':
      return t(
        'maps.owner.uploadedByOther',
        "Someone else uploaded this version first, so you can't add it to this map.",
      )
    default:
      return plan.reason satisfies never
  }
}

/** What came of making a file that just joined a map its recommended file. */
export type RecommendedOutcome = 'made' | 'failed' | 'skipped'

/** Says that a file was published in `mapName`, and whether it became the recommended file. */
export function publishedInMapMessage(
  { mapName: rawMapName, recommended }: { mapName: string; recommended: RecommendedOutcome },
  t: TFunction,
): string {
  const mapName = filterColorCodes(rawMapName)
  switch (recommended) {
    case 'made':
      return t(
        'maps.publish.publishedJoinedRecommended',
        'Published as the recommended version of {{mapName}}',
        { mapName },
      )
    case 'failed':
      return t(
        'maps.publish.publishedJoinedNotRecommended',
        "Published as a version of {{mapName}}, but couldn't set it as recommended",
        { mapName },
      )
    case 'skipped':
      return t('maps.publish.publishedJoined', 'Published as a version of {{mapName}}', { mapName })
    default:
      return recommended satisfies never
  }
}

/** Says that a file was merged into `mapName`, and whether it became the recommended file. */
export function mergedMessage(
  { mapName: rawMapName, recommended }: { mapName: string; recommended: RecommendedOutcome },
  t: TFunction,
): string {
  const mapName = filterColorCodes(rawMapName)
  switch (recommended) {
    case 'made':
      return t(
        'maps.publish.mergedRecommended',
        'Merged into {{mapName}} as the recommended version',
        { mapName },
      )
    case 'failed':
      return t(
        'maps.publish.mergedNotRecommended',
        "Merged into {{mapName}}, but couldn't set it as recommended",
        { mapName },
      )
    case 'skipped':
      return t('maps.publish.merged', 'Merged into {{mapName}}', { mapName })
    default:
      return recommended satisfies never
  }
}
