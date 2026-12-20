import { describe, expect, test } from 'vitest'
import { makeSbUserId } from '../users/sb-user-id'
import {
  CampaignEntryChange,
  campaignEntryChange,
  CampaignErrorCode,
  campaignProgress,
  campaignPublishBlock,
  canAddScenarioToCampaign,
  isCampaignEntryDone,
} from './campaign-api'
import { makeSbScenarioId } from './scenario-api'

const ME = makeSbUserId(1)
const OTHER = makeSbUserId(2)
const A = makeSbScenarioId('aaaaaaaa-0000-4000-8000-000000000000')
const B = makeSbScenarioId('bbbbbbbb-0000-4000-8000-000000000000')
const C = makeSbScenarioId('cccccccc-0000-4000-8000-000000000000')

describe('common/sandbox/campaign-api/canAddScenarioToCampaign', () => {
  test('takes your own scenarios, listed or not', () => {
    expect(
      canAddScenarioToCampaign({ userId: ME, scenarioAuthorId: ME, listed: false, deleted: false }),
    ).toBe(true)
    expect(
      canAddScenarioToCampaign({ userId: ME, scenarioAuthorId: ME, listed: true, deleted: false }),
    ).toBe(true)
  })

  test("takes others' scenarios only while they're listed", () => {
    expect(
      canAddScenarioToCampaign({
        userId: ME,
        scenarioAuthorId: OTHER,
        listed: true,
        deleted: false,
      }),
    ).toBe(true)
    expect(
      canAddScenarioToCampaign({
        userId: ME,
        scenarioAuthorId: OTHER,
        listed: false,
        deleted: false,
      }),
    ).toBe(false)
  })

  test('never takes deleted scenarios', () => {
    expect(
      canAddScenarioToCampaign({ userId: ME, scenarioAuthorId: ME, listed: false, deleted: true }),
    ).toBe(false)
  })
})

describe('common/sandbox/campaign-api/campaignEntryChange', () => {
  const unchanged = {
    campaignAuthorId: ME,
    scenarioAuthorId: OTHER,
    deleted: false,
    delistedByStaff: false,
    listed: true,
    publicVersion: 2,
    addedVersion: 2,
    addedListed: true,
  }

  test('says nothing of a scenario as it was when added', () => {
    expect(campaignEntryChange(unchanged)).toBeUndefined()
  })

  test('tells of a deleted scenario first', () => {
    expect(
      campaignEntryChange({ ...unchanged, deleted: true, delistedByStaff: true, listed: false }),
    ).toBe(CampaignEntryChange.Deleted)
  })

  test('tells of staff delisting, even for the campaign author’s own scenarios', () => {
    expect(campaignEntryChange({ ...unchanged, delistedByStaff: true, listed: false })).toBe(
      CampaignEntryChange.Delisted,
    )
    expect(
      campaignEntryChange({
        ...unchanged,
        scenarioAuthorId: ME,
        delistedByStaff: true,
        listed: false,
      }),
    ).toBe(CampaignEntryChange.Delisted)
  })

  test('tells of a scenario its author unlisted after it was added', () => {
    expect(campaignEntryChange({ ...unchanged, listed: false, publicVersion: 3 })).toBe(
      CampaignEntryChange.Unlisted,
    )
  })

  test('says nothing of an unlisted scenario that was unlisted when added', () => {
    expect(campaignEntryChange({ ...unchanged, listed: false, addedListed: false })).toBeUndefined()
  })

  test('tells of a newer version than when added', () => {
    expect(campaignEntryChange({ ...unchanged, publicVersion: 3 })).toBe(
      CampaignEntryChange.NewVersion,
    )
  })

  test('says nothing of the campaign author’s own changes to their own scenarios', () => {
    expect(
      campaignEntryChange({
        ...unchanged,
        scenarioAuthorId: ME,
        listed: false,
        publicVersion: 5,
      }),
    ).toBeUndefined()
  })
})

describe('common/sandbox/campaign-api/isCampaignEntryDone', () => {
  test('a scenario with goals is done once passed', () => {
    expect(isCampaignEntryDone({ hasGoals: true, version: 1 }, { attempts: 3, passes: 0 })).toBe(
      false,
    )
    expect(isCampaignEntryDone({ hasGoals: true, version: 1 }, { attempts: 3, passes: 1 })).toBe(
      true,
    )
  })

  test('a scenario without goals is done once played', () => {
    expect(isCampaignEntryDone({ hasGoals: false, version: 1 }, { attempts: 1, passes: 0 })).toBe(
      true,
    )
    expect(isCampaignEntryDone({ hasGoals: false, version: 1 }, undefined)).toBe(false)
  })
})

describe('common/sandbox/campaign-api/campaignProgress', () => {
  const entries = [
    { scenarioId: A, deleted: false, hasGoals: true, version: 2 },
    { scenarioId: B, deleted: true, hasGoals: true, version: 1 },
    { scenarioId: C, deleted: false, hasGoals: true, version: 1 },
  ]

  test('counts nothing done before anything was played, and offers the first scenario', () => {
    expect(campaignProgress(entries, [])).toEqual({ done: 0, total: 2, nextScenarioId: A })
  })

  test('counts only passes at the version the viewer plays', () => {
    expect(
      campaignProgress(entries, [
        { scenarioId: A, version: 1, attempts: 4, passes: 2 },
        { scenarioId: C, version: 1, attempts: 1, passes: 1 },
      ]),
    ).toEqual({ done: 1, total: 2, nextScenarioId: A })
  })

  test('skips deleted scenarios, and offers nothing once everything is done', () => {
    expect(
      campaignProgress(entries, [
        { scenarioId: A, version: 2, attempts: 1, passes: 1 },
        { scenarioId: B, version: 1, attempts: 0, passes: 0 },
        { scenarioId: C, version: 1, attempts: 2, passes: 1 },
      ]),
    ).toEqual({ done: 2, total: 2, nextScenarioId: undefined })
  })
})

describe('common/sandbox/campaign-api/campaignPublishBlock', () => {
  test('lets a campaign with scenarios go public', () => {
    expect(
      campaignPublishBlock({ restricted: false, delistedByStaff: false, scenarioCount: 1 }),
    ).toBeUndefined()
  })

  test('refuses an empty campaign', () => {
    expect(
      campaignPublishBlock({ restricted: false, delistedByStaff: false, scenarioCount: 0 }),
    ).toBe(CampaignErrorCode.Empty)
  })

  test('refuses while staff keep it delisted, or the author is restricted', () => {
    expect(
      campaignPublishBlock({ restricted: false, delistedByStaff: true, scenarioCount: 3 }),
    ).toBe(CampaignErrorCode.DelistedByStaff)
    expect(
      campaignPublishBlock({ restricted: true, delistedByStaff: true, scenarioCount: 0 }),
    ).toBe(CampaignErrorCode.PublishingRestricted)
  })
})
