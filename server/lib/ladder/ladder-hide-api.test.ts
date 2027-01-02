import Router from '@koa/router'
import got, { Method } from 'got'
import Koa from 'koa'
import koaBody from 'koa-body'
import { Server } from 'node:http'
import { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { LadderHide } from '../../../common/ladder/ladder'
import { makeSeasonId, MatchmakingSeason, MatchmakingType } from '../../../common/matchmaking'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { StaffActionKind } from '../../../common/users/staff-actions'
import { applyApiRoutes } from '../http/http-api'
import { MatchmakingSeasonsService } from '../matchmaking/matchmaking-seasons'
import { recordStaffAction } from '../moderation/staff-action-models'
import { findUserById, findUsersById } from '../users/user-model'
import { LadderHideApi } from './ladder-hide-api'
import { addLadderHides, deleteLadderHide, getLadderHidesForUser } from './ladder-hide-models'

const DB_CLIENT = {}

vi.mock('../db/transaction', () => ({ default: (next: (client: any) => any) => next(DB_CLIENT) }))
vi.mock('../users/user-model', () => ({ findUserById: vi.fn(), findUsersById: vi.fn() }))
vi.mock('../moderation/staff-action-models', () => ({ recordStaffAction: vi.fn() }))
vi.mock('./ladder-hide-models', () => ({
  addLadderHides: vi.fn(),
  deleteLadderHide: vi.fn(),
  getLadderHidesForUser: vi.fn(),
}))

const moderator = { id: makeSbUserId(1), name: 'moderator', created: 0 }
const target = { id: makeSbUserId(7), name: 'target', created: 0 }

function makeSeason(id: number, startDate: Date): MatchmakingSeason {
  return {
    id: makeSeasonId(id),
    name: `Season ${id}`,
    startDate,
    resetMmr: false,
    divisionTableVersion: 1,
  } as MatchmakingSeason
}

const futureSeason = makeSeason(3, new Date(3000))
const currentSeason = makeSeason(2, new Date(2000))
const pastSeason = makeSeason(1, new Date(1000))

function makeHide(matchmakingType: MatchmakingType): LadderHide {
  return {
    userId: target.id,
    seasonId: currentSeason.id,
    matchmakingType,
    hiddenBy: moderator.id,
    hiddenAt: new Date(5000),
    reason: 'win trading',
  }
}

let server: Server
let baseUrl: string

beforeAll(async () => {
  const app = new Koa()
  const router = new Router()
  applyApiRoutes(
    router,
    new LadderHideApi({
      getAllSeasons: async () => [futureSeason, currentSeason, pastSeason],
      getCurrentSeason: async () => currentSeason,
    } as any as MatchmakingSeasonsService),
  )
  app.use(koaBody())
  app.use(async (ctx, next) => {
    const userId = ctx.get('x-test-user')
    if (userId) {
      ctx.session = {
        user: { id: Number(userId) },
        permissions: { [ctx.get('x-test-permission')]: true },
      } as any
    }
    await next()
  })
  app.use(router.routes()).use(router.allowedMethods())
  server = app.listen(0, '127.0.0.1')
  await new Promise<void>(resolve => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/1/admin/ladder-hides`
})

afterAll(
  () => new Promise<void>((resolve, reject) => server.close(e => (e ? reject(e) : resolve()))),
)

beforeEach(() => {
  vi.resetAllMocks()
  const users = [moderator, target]
  asMockedFunction(findUserById).mockImplementation(async id => users.find(u => u.id === id))
  asMockedFunction(findUsersById).mockImplementation(async ids =>
    users.filter(u => ids.includes(u.id)),
  )
  asMockedFunction(getLadderHidesForUser).mockResolvedValue([])
  asMockedFunction(addLadderHides).mockResolvedValue([])
  asMockedFunction(deleteLadderHide).mockResolvedValue(true)
})

function request(
  method: Method,
  path: string,
  {
    as = moderator.id,
    permission = 'banUsers',
    form,
  }: {
    as?: SbUserId | null
    permission?: string
    form?: Record<string, string | string[]>
  } = {},
) {
  const body = new URLSearchParams()
  for (const [key, value] of Object.entries(form ?? {})) {
    for (const v of Array.isArray(value) ? value : [value]) {
      body.append(key, v)
    }
  }
  return got(`${baseUrl}/${path}`, {
    method,
    headers: {
      ...(as !== null ? { 'x-test-user': String(as), 'x-test-permission': permission } : {}),
      ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: form ? body.toString() : undefined,
    throwHttpErrors: false,
    retry: { limit: 0 },
  })
}

const HIDE_FORM = { seasonId: '2', matchmakingTypes: MatchmakingType.Match1v1 }
const LIFT_FORM = { seasonId: '2', matchmakingType: MatchmakingType.Match1v1 }

describe('server/lib/ladder/ladder-hide-api', () => {
  test.each([
    ['GET', '7', undefined],
    ['POST', '7', HIDE_FORM],
    ['POST', '7/lift', LIFT_FORM],
  ] as const)('%s %s needs a session with the banUsers permission', async (method, path, form) => {
    expect((await request(method, path, { as: null, form })).statusCode).toBe(401)
    const response = await request(method, path, { permission: 'manageGameReports', form })
    expect(response.statusCode).toBe(403)
    expect(addLadderHides).not.toHaveBeenCalled()
    expect(deleteLadderHide).not.toHaveBeenCalled()
  })

  test('returns the hides with the staff who made them and the seasons that have started', async () => {
    asMockedFunction(getLadderHidesForUser).mockResolvedValue([makeHide(MatchmakingType.Match1v1)])

    const response = await request('GET', '7')

    expect(response.statusCode).toBe(200)
    const body = JSON.parse(response.body)
    expect(body.hides).toEqual([
      {
        userId: 7,
        seasonId: 2,
        matchmakingType: '1v1',
        hiddenBy: 1,
        hiddenAt: 5000,
        reason: 'win trading',
      },
    ])
    expect(body.seasons.map((s: { id: number }) => s.id)).toEqual([2, 1])
    expect(body.currentSeasonId).toBe(2)
    expect(body.users.map((u: { id: number }) => u.id)).toEqual([1, 7])
  })

  test('hides from several modes and records an action for each that was added', async () => {
    // Already hidden from 2v2, so only 1v1 is added
    asMockedFunction(addLadderHides).mockResolvedValue([makeHide(MatchmakingType.Match1v1)])

    const response = await request('POST', '7', {
      form: {
        seasonId: '2',
        matchmakingTypes: [MatchmakingType.Match1v1, MatchmakingType.Match2v2],
        reason: ' win trading ',
      },
    })

    expect(response.statusCode).toBe(200)
    expect(addLadderHides).toHaveBeenCalledWith(
      {
        userId: 7,
        seasonId: 2,
        matchmakingTypes: [MatchmakingType.Match1v1, MatchmakingType.Match2v2],
        hiddenBy: 1,
        reason: 'win trading',
      },
      DB_CLIENT,
    )
    expect(asMockedFunction(recordStaffAction).mock.calls).toEqual([
      [
        {
          kind: StaffActionKind.LadderHide,
          actorId: 1,
          targetUserId: 7,
          reason: 'win trading',
          details: { matchmakingType: '1v1', seasonId: 2, seasonName: 'Season 2' },
        },
        DB_CLIENT,
      ],
    ])
  })

  test('accepts a single mode', async () => {
    expect((await request('POST', '7', { form: HIDE_FORM })).statusCode).toBe(200)
    expect(asMockedFunction(addLadderHides).mock.calls[0][0].matchmakingTypes).toEqual(['1v1'])
  })

  test('records lifting a hide only if there was one', async () => {
    expect((await request('POST', '7/lift', { form: LIFT_FORM })).statusCode).toBe(200)
    expect(recordStaffAction).toHaveBeenCalledTimes(1)
    expect(recordStaffAction).toHaveBeenCalledWith(
      expect.objectContaining({ kind: StaffActionKind.LadderUnhide, targetUserId: 7 }),
      DB_CLIENT,
    )

    asMockedFunction(deleteLadderHide).mockResolvedValue(false)
    expect((await request('POST', '7/lift', { form: LIFT_FORM })).statusCode).toBe(200)
    expect(recordStaffAction).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['1', HIDE_FORM],
    ['1/lift', LIFT_FORM],
  ])("refuses to change the staff member's own visibility (%s)", async (path, form) => {
    const response = await request('POST', path, { form })
    expect(response.statusCode).toBe(403)
    expect(addLadderHides).not.toHaveBeenCalled()
    expect(deleteLadderHide).not.toHaveBeenCalled()
  })

  test('returns 404 for an unknown user or season', async () => {
    expect((await request('GET', '999')).statusCode).toBe(404)
    expect((await request('POST', '999', { form: HIDE_FORM })).statusCode).toBe(404)
    expect((await request('POST', '7', { form: { ...HIDE_FORM, seasonId: '9' } })).statusCode).toBe(
      404,
    )
    expect(addLadderHides).not.toHaveBeenCalled()
  })

  test.each<Record<string, string>>([
    { seasonId: '2' },
    { seasonId: '2', matchmakingTypes: 'nope' },
    { ...HIDE_FORM, reason: 'a'.repeat(501) },
  ])('rejects an invalid request', async form => {
    expect((await request('POST', '7', { form })).statusCode).toBe(400)
  })
})
