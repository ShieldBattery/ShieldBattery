import { TFunction } from 'i18next'
import { describe, expect, test } from 'vitest'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { MapPublishBlockedReason } from '../gql/graphql'
import {
  AddFileFacts,
  AddFileRole,
  AddFileUnavailableReason,
  addFileUnavailableText,
  planAddFile,
  publishedInMapMessage,
} from './map-add-file'
import { fileChangeErrorText, publishErrorText } from './map-publish'

/** Returns each string's default text with its `{{placeholders}}` filled in. */
const t = ((_key: string, defaultValue: string, options?: Record<string, unknown>) =>
  defaultValue.replace(/\{\{(\w+)\}\}/g, (_match, name: string) =>
    String(options?.[name] ?? ''),
  )) as unknown as TFunction

const VIEWER = makeSbUserId(1)
const SOMEONE_ELSE = makeSbUserId(2)
const TARGET = 'target-family'

function file({
  family,
  ...overrides
}: Partial<Omit<AddFileFacts, 'family'>> & {
  family?: Partial<AddFileFacts['family']>
} = {}): AddFileFacts {
  return {
    listed: false,
    isOwnVersion: true,
    ...overrides,
    family: {
      id: 'own-family',
      name: 'Eclipse 1.3',
      fileCount: 1,
      listed: false,
      credited: false,
      ...family,
    },
  }
}

const ROLES: ReadonlyArray<AddFileRole> = ['staff', 'maker', 'uploader']
const MOVE = { kind: 'move' }

function unavailable(reason: AddFileUnavailableReason, mapName = 'Eclipse 1.3') {
  return { kind: 'unavailable', reason, mapName }
}

describe('maps/map-add-file/planAddFile', () => {
  test.each(ROLES)('moves in an unlisted file the viewer uploaded, as %s', role => {
    expect(planAddFile(file(), TARGET, VIEWER, role)).toEqual(MOVE)
  })

  test.each(ROLES)('knows a file of the map is already there, listed or not, as %s', role => {
    const family = { id: TARGET, fileCount: 3 }
    expect(planAddFile(file({ family }), TARGET, VIEWER, role)).toEqual({ kind: 'alreadyHere' })
    expect(
      planAddFile(
        file({ listed: true, publisherId: SOMEONE_ELSE, isOwnVersion: false, family }),
        TARGET,
        VIEWER,
        role,
      ),
    ).toEqual({ kind: 'alreadyHere' })
  })

  test('takes an unlisted file someone else uploaded only from the maker and staff', () => {
    const theirs = file({ isOwnVersion: false })
    expect(planAddFile(theirs, TARGET, VIEWER, 'staff')).toEqual(MOVE)
    expect(planAddFile(theirs, TARGET, VIEWER, 'maker')).toEqual(MOVE)
    expect(planAddFile(theirs, TARGET, VIEWER, 'uploader')).toEqual(unavailable('uploadedByOther'))
  })

  test('takes a listed file the viewer published that is alone in its map', () => {
    const published = file({ listed: true, publisherId: VIEWER })
    expect(planAddFile(published, TARGET, VIEWER, 'staff')).toEqual(MOVE)
    expect(planAddFile(published, TARGET, VIEWER, 'maker')).toEqual(MOVE)
    expect(planAddFile(published, TARGET, VIEWER, 'uploader')).toEqual(
      unavailable('listedElsewhere'),
    )
  })

  test.each(ROLES)(
    "won't take a listed file someone else published, or one sharing its map, as %s",
    role => {
      expect(
        planAddFile(file({ listed: true, publisherId: SOMEONE_ELSE }), TARGET, VIEWER, role),
      ).toEqual(unavailable('listedElsewhere'))
      expect(
        planAddFile(
          file({ listed: true, publisherId: VIEWER, family: { fileCount: 2 } }),
          TARGET,
          VIEWER,
          role,
        ),
      ).toEqual(unavailable('listedElsewhere'))
    },
  )

  test('merges away a map with another maker or a credit only for staff', () => {
    for (const family of [{ ownerId: SOMEONE_ELSE }, { credited: true }]) {
      for (const facts of [{ family }, { family, listed: true, publisherId: VIEWER }]) {
        expect(planAddFile(file(facts), TARGET, VIEWER, 'staff')).toEqual(MOVE)
        expect(planAddFile(file(facts), TARGET, VIEWER, 'maker')).toEqual(unavailable('protected'))
      }
      expect(planAddFile(file({ family }), TARGET, VIEWER, 'uploader')).toEqual(
        unavailable('protected'),
      )
    }
  })

  test("takes a file from a map the viewer makes, which they're free to merge away", () => {
    expect(planAddFile(file({ family: { ownerId: VIEWER } }), TARGET, VIEWER, 'maker')).toEqual(
      MOVE,
    )
  })

  test('takes an unlisted version out of a map with listed ones only for staff', () => {
    const shared = file({ family: { fileCount: 2, listed: true, name: 'Eclipse' } })
    expect(planAddFile(shared, TARGET, VIEWER, 'staff')).toEqual(MOVE)
    expect(planAddFile(shared, TARGET, VIEWER, 'maker')).toEqual(
      unavailable('inOtherMap', 'Eclipse'),
    )
    expect(planAddFile(shared, TARGET, VIEWER, 'uploader')).toEqual(
      unavailable('inOtherMap', 'Eclipse'),
    )
  })

  test.each(ROLES)(
    "takes a file out of a map it shares while none of that map's files is listed, as %s",
    role => {
      expect(planAddFile(file({ family: { fileCount: 2 } }), TARGET, VIEWER, role)).toEqual(MOVE)
      // Its map stays, so the file moving out merges nothing away
      expect(
        planAddFile(file({ family: { fileCount: 2, credited: true } }), TARGET, VIEWER, role),
      ).toEqual(MOVE)
    },
  )
})

describe('maps/map-add-file/addFileUnavailableText', () => {
  test('names the map the file is in', () => {
    expect(
      addFileUnavailableText(
        { kind: 'unavailable', reason: 'listedElsewhere', mapName: '\u0003Eclipse' },
        t,
      ),
    ).toBe('This version is already published in Eclipse.')
    expect(
      addFileUnavailableText({ kind: 'unavailable', reason: 'inOtherMap', mapName: 'Eclipse' }, t),
    ).toBe('This version is already part of Eclipse.')
  })
})

describe('maps/map-add-file/publishedInMapMessage', () => {
  test('says whether the file became the recommended one', () => {
    expect(publishedInMapMessage({ mapName: 'Eclipse', recommended: 'made' }, t)).toBe(
      'Published as the recommended version of Eclipse',
    )
    expect(publishedInMapMessage({ mapName: 'Eclipse', recommended: 'failed' }, t)).toBe(
      "Published as a version of Eclipse, but couldn't set it as recommended",
    )
    expect(publishedInMapMessage({ mapName: 'Eclipse', recommended: 'skipped' }, t)).toBe(
      'Published as a version of Eclipse',
    )
  })
})

describe('maps/map-publish/publishErrorText', () => {
  test('explains the codes the server sends', () => {
    expect(publishErrorText(MapPublishBlockedReason.RateLimited, t)).toBe(
      "You've published a lot of maps today. Try again tomorrow.",
    )
    expect(publishErrorText(MapPublishBlockedReason.OthersVersion, t)).toBe(
      "Only the person who made this map's versions can publish them.",
    )
    expect(publishErrorText('MAP_HAS_OWNER', t)).toBe(
      "Only this map's maker can add versions to it.",
    )
    expect(publishErrorText('PROTECTED_MAP', t)).toBe(
      "This map has a maker, so it can't be merged into another map.",
    )
    expect(publishErrorText('NOT_SUGGESTED', t)).toBe(
      'That map is no longer a suggested match for this version.',
    )
    expect(publishErrorText('HAS_EXISTING_MAP', t)).toBe(
      "This version is already part of another map, so it can't be added here.",
    )
    expect(publishErrorText('BAD_REQUEST', t)).toBe('Something went wrong. Try again later.')
    expect(publishErrorText(undefined, t)).toBe('Something went wrong. Try again later.')
  })

  test('explains why a file in a ladder map pool stays put', () => {
    expect(fileChangeErrorText('IN_LADDER_POOL', 'Failed', t)).toBe(
      "This version is in a current or upcoming ladder pool, so it can't be unpublished or removed from its map.",
    )
    expect(fileChangeErrorText('BAD_REQUEST', 'Failed', t)).toBe('Failed')
    expect(fileChangeErrorText(undefined, 'Failed', t)).toBe('Failed')
  })
})
