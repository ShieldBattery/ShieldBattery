import { describe, expect, test } from 'vitest'
import { makeSbUserId } from '../../common/users/sb-user-id'
import { GameReportReason, GameReportResolution } from '../gql/graphql'
import { filtersFromQuery, GameReportListFilters, gameReportListUrl } from './game-report-list-url'

const PATH = '/admin/game-reports'

function parseUrl(url: string): GameReportListFilters {
  expect(url.startsWith(PATH)).toBe(true)
  return filtersFromQuery(url.slice(PATH.length))
}

describe('client/games/game-report-list-url/gameReportListUrl', () => {
  test('no filters is the plain list', () => {
    expect(gameReportListUrl({})).toBe(PATH)
    expect(parseUrl(gameReportListUrl({}))).toEqual({
      reportedUserId: undefined,
      reporterId: undefined,
      reason: undefined,
      resolution: undefined,
      includeResolved: false,
    })
  })

  test('round-trips every filter', () => {
    const filters: GameReportListFilters = {
      reportedUserId: makeSbUserId(42),
      reporterId: makeSbUserId(7),
      reason: GameReportReason.Griefing,
      resolution: GameReportResolution.Actioned,
      includeResolved: true,
    }
    expect(parseUrl(gameReportListUrl(filters))).toEqual(filters)
  })

  test('round-trips a reported player with resolved reports included', () => {
    const url = gameReportListUrl({ reportedUserId: makeSbUserId(42), includeResolved: true })
    expect(url).toBe(`${PATH}?reportedUserId=42&resolved=true`)
    expect(parseUrl(url)).toEqual({
      reportedUserId: makeSbUserId(42),
      reporterId: undefined,
      reason: undefined,
      resolution: undefined,
      includeResolved: true,
    })
  })

  test('round-trips a reported player and reason', () => {
    const url = gameReportListUrl({
      reportedUserId: makeSbUserId(42),
      reason: GameReportReason.AbusiveChat,
      includeResolved: true,
    })
    expect(parseUrl(url)).toEqual({
      reportedUserId: makeSbUserId(42),
      reporterId: undefined,
      reason: GameReportReason.AbusiveChat,
      resolution: undefined,
      includeResolved: true,
    })
  })

  test('round-trips a reported player and reporter', () => {
    const url = gameReportListUrl({
      reportedUserId: makeSbUserId(42),
      reporterId: makeSbUserId(9),
      includeResolved: true,
    })
    expect(parseUrl(url)).toEqual({
      reportedUserId: makeSbUserId(42),
      reporterId: makeSbUserId(9),
      reason: undefined,
      resolution: undefined,
      includeResolved: true,
    })
  })

  test('leaves resolved out when not included, which a resolution still implies', () => {
    const url = gameReportListUrl({
      reporterId: makeSbUserId(42),
      resolution: GameReportResolution.Abusive,
    })
    expect(url).toBe(`${PATH}?reporterId=42&resolution=ABUSIVE`)
    expect(parseUrl(url).includeResolved).toBe(true)
  })
})
