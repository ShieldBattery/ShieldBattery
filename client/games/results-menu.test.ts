import { describe, expect, test } from 'vitest'
import { getResultsMenuGroups, ResultsMenuContext } from './results-menu'

const NOBODY: ResultsMenuContext = {
  hasReplay: true,
  isElectron: false,
  canManageGameReports: false,
  hasDebugPermission: false,
  isDisputable: false,
  isMatchmaking: true,
  isReviewPending: false,
}

describe('client/games/results-menu/getResultsMenuGroups', () => {
  test('a logged-out or web viewer with a replay can only download it', () => {
    expect(getResultsMenuGroups(NOBODY)).toEqual([['downloadReplay']])
  })

  test('the desktop app adds saving to the library', () => {
    expect(getResultsMenuGroups({ ...NOBODY, isElectron: true })).toEqual([
      ['saveReplay', 'downloadReplay'],
    ])
  })

  test('has no menu without a replay and without staff permissions', () => {
    expect(getResultsMenuGroups({ ...NOBODY, hasReplay: false, isElectron: true })).toEqual([])
  })

  test('has no replay items when there is no replay, even for staff', () => {
    const groups = getResultsMenuGroups({
      ...NOBODY,
      hasReplay: false,
      isElectron: true,
      canManageGameReports: true,
      hasDebugPermission: true,
      isDisputable: true,
      isReviewPending: true,
    })
    expect(groups).toEqual([
      ['resolveResults', 'refundPoints', 'dismissReviewRequest', 'copyGameId'],
    ])
  })

  test('staff items follow the game state', () => {
    const staff = { ...NOBODY, hasReplay: false, canManageGameReports: true }
    expect(getResultsMenuGroups(staff)).toEqual([['refundPoints']])
    expect(getResultsMenuGroups({ ...staff, isMatchmaking: false })).toEqual([])
    expect(getResultsMenuGroups({ ...staff, isMatchmaking: false, isDisputable: true })).toEqual([
      ['resolveResults'],
    ])
    expect(getResultsMenuGroups({ ...staff, isMatchmaking: false, isReviewPending: true })).toEqual(
      [['dismissReviewRequest']],
    )
  })

  test('report items need the manage permission', () => {
    expect(
      getResultsMenuGroups({
        ...NOBODY,
        hasReplay: false,
        isDisputable: true,
        isReviewPending: true,
      }),
    ).toEqual([])
  })

  test('copying the id needs the debug permission and nothing else', () => {
    expect(
      getResultsMenuGroups({
        ...NOBODY,
        hasReplay: false,
        isMatchmaking: false,
        hasDebugPermission: true,
      }),
    ).toEqual([['copyGameId']])
  })

  test('a full staff menu keeps its groups in order', () => {
    expect(
      getResultsMenuGroups({
        ...NOBODY,
        isElectron: true,
        canManageGameReports: true,
        hasDebugPermission: true,
        isDisputable: true,
        isReviewPending: true,
      }),
    ).toEqual([
      ['saveReplay', 'downloadReplay'],
      ['resolveResults', 'refundPoints', 'dismissReviewRequest', 'copyGameId'],
    ])
  })
})
