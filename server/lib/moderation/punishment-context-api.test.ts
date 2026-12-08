import Router from '@koa/router'
import got from 'got'
import Koa from 'koa'
import { Server } from 'node:http'
import { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { PunishmentContext } from '../../../common/punishment-context'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { applyApiRoutes } from '../http/http-api'
import { findUsersById } from '../users/user-model'
import { getPunishmentContext } from './punishment-context'
import { PunishmentContextApi } from './punishment-context-api'

vi.mock('../users/user-model', () => ({ findUsersById: vi.fn() }))
vi.mock('./punishment-context', () => ({ getPunishmentContext: vi.fn() }))

const moderator = { id: makeSbUserId(1), name: 'moderator', created: 0 }
const ID = '0b7e8a3c-4a3e-4f43-9f43-5d9a4b0b2f10'
const UNKNOWN_ID = '5c1f6a52-2b0e-4d0e-8d7c-0c4b3c1d2e3f'

const context = { kind: 'ban', id: ID, userId: moderator.id } as unknown as PunishmentContext

let server: Server
let baseUrl: string

beforeAll(async () => {
  const app = new Koa()
  const router = new Router()
  applyApiRoutes(router, new PunishmentContextApi())
  app.use(async (ctx, next) => {
    const userId = ctx.get('x-test-user')
    if (userId) {
      const permissions = Object.fromEntries(
        ctx
          .get('x-test-permissions')
          .split(',')
          .filter(p => p)
          .map(p => [p, true]),
      )
      ctx.session = { user: { id: Number(userId) }, permissions } as any
    }
    await next()
  })
  app.use(router.routes()).use(router.allowedMethods())
  server = app.listen(0, '127.0.0.1')
  await new Promise<void>(resolve => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/1/admin/punishments`
})

afterAll(
  () => new Promise<void>((resolve, reject) => server.close(e => (e ? reject(e) : resolve()))),
)

beforeEach(() => {
  vi.resetAllMocks()
  asMockedFunction(findUsersById).mockResolvedValue([moderator])
  asMockedFunction(getPunishmentContext).mockImplementation(async ({ id }) =>
    id === ID ? { context, userIds: [moderator.id] } : undefined,
  )
})

function request(path: string, { permissions = 'banUsers' }: { permissions?: string } = {}) {
  return got(`${baseUrl}/${path}`, {
    headers: { 'x-test-user': String(moderator.id), 'x-test-permissions': permissions },
    throwHttpErrors: false,
    retry: { limit: 0 },
  })
}

describe('GET /:kind/:id/context', () => {
  test('returns the context and its users', async () => {
    const res = await request(`ban/${ID}/context`)

    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.body)).toEqual({ context, users: [moderator] })
    expect(findUsersById).toHaveBeenCalledWith([moderator.id])
  })

  test('requires login', async () => {
    const res = await got(`${baseUrl}/ban/${ID}/context`, {
      throwHttpErrors: false,
      retry: { limit: 0 },
    })
    expect(res.statusCode).toBe(401)
  })

  test('requires the banUsers permission', async () => {
    const res = await request(`ban/${ID}/context`, { permissions: 'manageGameReports' })

    expect(res.statusCode).toBe(403)
    expect(getPunishmentContext).not.toHaveBeenCalled()
  })

  test('responds 404 for an unknown punishment', async () => {
    const res = await request(`restriction/${UNKNOWN_ID}/context`)
    expect(res.statusCode).toBe(404)
  })

  test('rejects an invalid kind', async () => {
    const res = await request(`matchmaking-ban/${ID}/context`)
    expect(res.statusCode).toBe(400)
  })

  test('rejects an id that is not a UUID', async () => {
    const res = await request('ban/not-a-uuid/context')
    expect(res.statusCode).toBe(400)
    expect(getPunishmentContext).not.toHaveBeenCalled()
  })

  test('includes report rows only with manageGameReports', async () => {
    await request(`restriction/${ID}/context`, { permissions: 'banUsers' })
    expect(getPunishmentContext).toHaveBeenLastCalledWith({
      kind: 'restriction',
      id: ID,
      includeReportRows: false,
    })

    await request(`restriction/${ID}/context`, { permissions: 'banUsers,manageGameReports' })
    expect(getPunishmentContext).toHaveBeenLastCalledWith({
      kind: 'restriction',
      id: ID,
      includeReportRows: true,
    })
  })
})
