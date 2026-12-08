import Router from '@koa/router'
import got, { Method } from 'got'
import Koa from 'koa'
import koaBody from 'koa-body'
import { Server } from 'node:http'
import { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeSbChannelId } from '../../../common/chat'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { StaffAction, StaffActionKind } from '../../../common/users/staff-actions'
import { applyApiRoutes } from '../http/http-api'
import { getStaffActionsForUser } from '../moderation/staff-action-models'
import { AdminUserApi } from './user-api'
import { findUserById, findUsersById } from './user-model'
import { UserService } from './user-service'

vi.mock('../mail/mailer', () => ({ sendMailTemplate: vi.fn() }))
vi.mock('./user-model', () => ({ findUserById: vi.fn(), findUsersById: vi.fn() }))
vi.mock('../moderation/staff-action-models', () => ({ getStaffActionsForUser: vi.fn() }))

const moderator = { id: makeSbUserId(1), name: 'moderator', created: 0 }
const channelOwner = { id: makeSbUserId(2), name: 'channel-owner', created: 0 }
const formerBanner = { id: makeSbUserId(3), name: 'former-banner', created: 0 }
const target = { id: makeSbUserId(7), name: 'target', created: 0 }
const allUsers = [moderator, channelOwner, formerBanner, target]

const CHANNEL_ID = makeSbChannelId(5)
const actions: StaffAction[] = [
  {
    id: 'a3',
    kind: StaffActionKind.ChannelUnban,
    actorId: channelOwner.id,
    targetUserId: target.id,
    channelId: CHANNEL_ID,
    details: { channelName: 'test', bannedBy: formerBanner.id, banTime: 1000 },
    createdAt: 3000,
  },
  {
    id: 'a2',
    kind: StaffActionKind.ChannelKick,
    actorId: moderator.id,
    targetUserId: target.id,
    channelId: CHANNEL_ID,
    reason: 'spamming',
    details: { channelName: 'test' },
    createdAt: 2000,
  },
  {
    id: 'a1',
    kind: StaffActionKind.AvatarRemoval,
    targetUserId: target.id,
    details: {},
    createdAt: 1000,
  },
]

const userService = {
  removeUserAvatarAsStaff: vi.fn(),
  updateUserStaffBadge: vi.fn(),
}

let server: Server
let baseUrl: string

beforeAll(async () => {
  const app = new Koa()
  const router = new Router()
  applyApiRoutes(
    router,
    new AdminUserApi({} as any, {} as any, {} as any, userService as any as UserService),
  )
  app.use(koaBody())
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
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/1/admin/users`
})

afterAll(
  () => new Promise<void>((resolve, reject) => server.close(e => (e ? reject(e) : resolve()))),
)

beforeEach(() => {
  vi.resetAllMocks()
  asMockedFunction(findUserById).mockImplementation(async id => allUsers.find(u => u.id === id))
  asMockedFunction(findUsersById).mockImplementation(async ids =>
    allUsers.filter(u => ids.includes(u.id)),
  )
  asMockedFunction(getStaffActionsForUser).mockResolvedValue({ actions, total: 120 })
  userService.removeUserAvatarAsStaff.mockResolvedValue({ user: target, permissions: {} })
  userService.updateUserStaffBadge.mockResolvedValue({ ...target, staffBadge: true })
})

function request(
  method: Method,
  path: string,
  {
    as = moderator.id,
    permissions = 'banUsers',
    form,
  }: { as?: SbUserId | null; permissions?: string; form?: Record<string, string> } = {},
) {
  return got(`${baseUrl}/${path}`, {
    method,
    headers: as !== null ? { 'x-test-user': String(as), 'x-test-permissions': permissions } : {},
    form,
    throwHttpErrors: false,
    retry: { limit: 0 },
  })
}

describe('GET /:id/staff-actions', () => {
  test('requires a session', async () => {
    expect((await request('GET', `${target.id}/staff-actions`, { as: null })).statusCode).toBe(401)
  })

  test.each(['manageGameReports', 'moderateChatChannels', 'editPermissions'])(
    'refuses staff with only %s',
    async permission => {
      const response = await request('GET', `${target.id}/staff-actions`, {
        permissions: permission,
      })
      expect(response.statusCode).toBe(403)
      expect(getStaffActionsForUser).not.toHaveBeenCalled()
    },
  )

  test('returns 404 for an unknown user', async () => {
    asMockedFunction(getStaffActionsForUser).mockResolvedValue({ actions: [], total: 0 })
    expect((await request('GET', '999/staff-actions')).statusCode).toBe(404)
  })

  test('returns the actions, their total, and every user they refer to', async () => {
    const response = await request('GET', `${target.id}/staff-actions`)

    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('private, no-store')
    const body = JSON.parse(response.body)
    expect(body.actions).toEqual(actions)
    expect(body.total).toBe(120)
    expect(body.users).toHaveLength(4)
    expect(body.users).toEqual(expect.arrayContaining(allUsers))
    expect(getStaffActionsForUser).toHaveBeenCalledWith(target.id, { limit: 100 })
    expect(findUsersById).toHaveBeenCalledOnce()
  })

  test('looks up no other users when there are no actions', async () => {
    asMockedFunction(getStaffActionsForUser).mockResolvedValue({ actions: [], total: 0 })

    const response = await request('GET', `${target.id}/staff-actions`)

    expect(JSON.parse(response.body)).toEqual({ actions: [], total: 0, users: [target] })
    expect(findUsersById).not.toHaveBeenCalled()
  })
})

describe('actions recorded with the acting user', () => {
  test('DELETE /:id/avatar removes the avatar as the session user', async () => {
    const response = await request('DELETE', `${target.id}/avatar`)

    expect(response.statusCode).toBe(200)
    expect(userService.removeUserAvatarAsStaff).toHaveBeenCalledWith(
      target.id,
      moderator.id,
      expect.anything(),
    )
  })

  test('POST /:id/staff-badge changes the badge as the session user', async () => {
    const response = await request('POST', `${target.id}/staff-badge`, {
      permissions: 'editPermissions',
      form: { staffBadge: 'true' },
    })

    expect(response.statusCode).toBe(200)
    expect(userService.updateUserStaffBadge).toHaveBeenCalledWith(
      target.id,
      true,
      moderator.id,
      expect.anything(),
    )
  })
})
