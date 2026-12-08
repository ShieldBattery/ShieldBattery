import Router from '@koa/router'
import got, { Method } from 'got'
import Koa from 'koa'
import koaBody from 'koa-body'
import { Server } from 'node:http'
import { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId, SbUserId } from '../../../common/users/sb-user-id'
import { StaffNote } from '../../../common/users/user-staff-notes'
import { applyApiRoutes } from '../http/http-api'
import { AdminUserApi } from './user-api'
import { findUserById, findUsersById } from './user-model'
import {
  addStaffNote,
  deleteStaffNote,
  findStaffNote,
  retrieveStaffNotes,
  updateStaffNote,
} from './user-staff-note-models'

vi.mock('../mail/mailer', () => ({ sendMailTemplate: vi.fn() }))
vi.mock('./user-model', () => ({ findUserById: vi.fn(), findUsersById: vi.fn() }))
vi.mock('./user-staff-note-models', () => ({
  addStaffNote: vi.fn(),
  deleteStaffNote: vi.fn(),
  findStaffNote: vi.fn(),
  retrieveStaffNotes: vi.fn(),
  updateStaffNote: vi.fn(),
}))

const moderator = { id: makeSbUserId(1), name: 'moderator', created: 0 }
const otherModerator = { id: makeSbUserId(2), name: 'other-moderator', created: 0 }
const target = { id: makeSbUserId(7), name: 'target', created: 0 }
const otherTarget = { id: makeSbUserId(8), name: 'other-target', created: 0 }
const allUsers = [moderator, otherModerator, target, otherTarget]

const NOTE_ID = '0b7e8a3c-4a3e-4f43-9f43-5d9a4b0b2f10'
const UNKNOWN_NOTE_ID = '5c1f6a52-2b0e-4d0e-8d7c-0c4b3c1d2e3f'
const note: StaffNote = {
  id: NOTE_ID,
  userId: target.id,
  authorId: moderator.id,
  text: 'Warned twice in chat',
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
}

let server: Server
let baseUrl: string

beforeAll(async () => {
  const app = new Koa()
  const router = new Router()
  applyApiRoutes(router, new AdminUserApi({} as any, {} as any, {} as any, {} as any))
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
  asMockedFunction(retrieveStaffNotes).mockResolvedValue([note])
  asMockedFunction(findStaffNote).mockImplementation(async id =>
    id === NOTE_ID ? note : undefined,
  )
  asMockedFunction(addStaffNote).mockImplementation(async ({ userId, authorId, text }) => ({
    ...note,
    userId,
    authorId,
    text,
  }))
  asMockedFunction(updateStaffNote).mockImplementation(async ({ text }) => ({
    ...note,
    text,
    editedAt: new Date('2026-12-02T10:00:00.000Z'),
  }))
  asMockedFunction(deleteStaffNote).mockResolvedValue(true)
})

function request(
  method: Method,
  path: string,
  {
    as = moderator.id,
    permissions = 'banUsers',
    text,
  }: { as?: SbUserId | null; permissions?: string; text?: string } = {},
) {
  return got(`${baseUrl}/${path}`, {
    method,
    headers: as !== null ? { 'x-test-user': String(as), 'x-test-permissions': permissions } : {},
    form: text !== undefined ? { text } : undefined,
    throwHttpErrors: false,
    retry: { limit: 0 },
  })
}

const ENDPOINTS: Array<[Method, string, string | undefined]> = [
  ['GET', `${target.id}/notes`, undefined],
  ['POST', `${target.id}/notes`, 'A note'],
  ['PATCH', `${target.id}/notes/${NOTE_ID}`, 'A note'],
  ['DELETE', `${target.id}/notes/${NOTE_ID}`, undefined],
]

describe('permissions', () => {
  test.each(ENDPOINTS)('%s %s requires a session', async (method, path, text) => {
    expect((await request(method, path, { as: null, text })).statusCode).toBe(401)
  })

  test.each(ENDPOINTS)(
    '%s %s refuses staff without banUsers or manageGameReports',
    async (method, path, text) => {
      const response = await request(method, path, { permissions: 'editPermissions', text })
      expect(response.statusCode).toBe(403)
      expect(findUserById).not.toHaveBeenCalled()
      expect(retrieveStaffNotes).not.toHaveBeenCalled()
      expect(addStaffNote).not.toHaveBeenCalled()
      expect(updateStaffNote).not.toHaveBeenCalled()
      expect(deleteStaffNote).not.toHaveBeenCalled()
    },
  )

  test.each(
    ENDPOINTS.flatMap(([method, path, text]) =>
      ['banUsers', 'manageGameReports'].map(
        permission => [method, path, permission, text] as const,
      ),
    ),
  )('%s %s allows %s', async (method, path, permission, text) => {
    const response = await request(method, path, { permissions: permission, text })
    expect(response.statusCode).toBeLessThan(300)
  })
})

describe('GET /:id/notes', () => {
  test('returns the notes as stored with their authors', async () => {
    const deletedAuthorNote = { ...note, id: 'older', authorId: undefined }
    asMockedFunction(retrieveStaffNotes).mockResolvedValue([note, deletedAuthorNote])

    const response = await request('GET', `${target.id}/notes`)

    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('private, no-store')
    expect(JSON.parse(response.body)).toEqual({
      notes: [
        {
          id: NOTE_ID,
          userId: target.id,
          authorId: moderator.id,
          text: note.text,
          createdAt: Number(note.createdAt),
        },
        { id: 'older', userId: target.id, text: note.text, createdAt: Number(note.createdAt) },
      ],
      users: [moderator],
    })
    expect(retrieveStaffNotes).toHaveBeenCalledWith(target.id)
    expect(findUsersById).toHaveBeenCalledWith([moderator.id])
  })

  test('returns no notes without looking up authors', async () => {
    asMockedFunction(retrieveStaffNotes).mockResolvedValue([])

    const response = await request('GET', `${target.id}/notes`)

    expect(JSON.parse(response.body)).toEqual({ notes: [], users: [] })
    expect(findUsersById).not.toHaveBeenCalled()
  })
})

describe('POST /:id/notes', () => {
  test('adds a note written by the session user, trimmed', async () => {
    const response = await request('POST', `${target.id}/notes`, {
      text: '  Said they would stop.\nWatch for repeats.  \n',
    })

    expect(response.statusCode).toBe(200)
    expect(addStaffNote).toHaveBeenCalledExactlyOnceWith({
      userId: target.id,
      authorId: moderator.id,
      text: 'Said they would stop.\nWatch for repeats.',
    })
    expect(JSON.parse(response.body)).toMatchObject({
      note: { authorId: moderator.id, text: 'Said they would stop.\nWatch for repeats.' },
      users: [moderator],
    })
  })

  test.each([
    ['2000 characters', 'a'.repeat(2000)],
    ['2000 characters once trimmed', `  ${'a'.repeat(2000)}  `],
  ])('accepts %s', async (_, text) => {
    expect((await request('POST', `${target.id}/notes`, { text })).statusCode).toBe(200)
    expect(addStaffNote).toHaveBeenCalledWith(expect.objectContaining({ text: 'a'.repeat(2000) }))
  })

  test.each([
    ['no text', undefined],
    ['empty text', ''],
    ['whitespace-only text', ' \n\t '],
    ['2001 characters', 'a'.repeat(2001)],
  ])('rejects %s', async (_, text) => {
    expect((await request('POST', `${target.id}/notes`, { text })).statusCode).toBe(400)
    expect(addStaffNote).not.toHaveBeenCalled()
  })
})

describe('PATCH /:id/notes/:noteId', () => {
  test("changes the author's note, trimmed", async () => {
    const response = await request('PATCH', `${target.id}/notes/${NOTE_ID}`, {
      text: '  Suspected alt  ',
    })

    expect(response.statusCode).toBe(200)
    expect(updateStaffNote).toHaveBeenCalledExactlyOnceWith({
      noteId: NOTE_ID,
      userId: target.id,
      authorId: moderator.id,
      text: 'Suspected alt',
    })
    expect(JSON.parse(response.body).note).toMatchObject({
      text: 'Suspected alt',
      editedAt: Date.parse('2026-12-02T10:00:00.000Z'),
    })
  })

  test.each([
    ['empty text', ''],
    ['whitespace-only text', '   '],
    ['2001 characters', 'a'.repeat(2001)],
  ])('rejects %s', async (_, text) => {
    expect((await request('PATCH', `${target.id}/notes/${NOTE_ID}`, { text })).statusCode).toBe(400)
    expect(updateStaffNote).not.toHaveBeenCalled()
  })

  test('accepts 2000 characters', async () => {
    const text = 'a'.repeat(2000)
    expect((await request('PATCH', `${target.id}/notes/${NOTE_ID}`, { text })).statusCode).toBe(200)
  })

  test('reports a note deleted while it was being changed as not found', async () => {
    asMockedFunction(updateStaffNote).mockResolvedValue(undefined)
    const response = await request('PATCH', `${target.id}/notes/${NOTE_ID}`, { text: 'Edit' })
    expect(response.statusCode).toBe(404)
  })
})

describe('DELETE /:id/notes/:noteId', () => {
  test("deletes the author's note", async () => {
    const response = await request('DELETE', `${target.id}/notes/${NOTE_ID}`)

    expect(response.statusCode).toBe(204)
    expect(deleteStaffNote).toHaveBeenCalledExactlyOnceWith({
      noteId: NOTE_ID,
      userId: target.id,
      authorId: moderator.id,
    })
  })

  test('reports a note deleted in the meantime as not found', async () => {
    asMockedFunction(deleteStaffNote).mockResolvedValue(false)
    expect((await request('DELETE', `${target.id}/notes/${NOTE_ID}`)).statusCode).toBe(404)
  })
})

describe('only the author may change or delete a note', () => {
  test.each([
    ['PATCH', 'banUsers'],
    ['PATCH', 'banUsers,manageGameReports,editPermissions'],
    ['DELETE', 'banUsers'],
    ['DELETE', 'banUsers,manageGameReports,editPermissions'],
  ] as const)('%s by another staff member with %s', async (method, permissions) => {
    const response = await request(method, `${target.id}/notes/${NOTE_ID}`, {
      as: otherModerator.id,
      permissions,
      text: method === 'PATCH' ? 'Hijacked' : undefined,
    })

    expect(response.statusCode).toBe(403)
    // Not the permission check's refusal: the author check's
    expect(response.body).toBe('only the author of a note can change it')
    expect(updateStaffNote).not.toHaveBeenCalled()
    expect(deleteStaffNote).not.toHaveBeenCalled()
  })

  test.each(['PATCH', 'DELETE'] as const)('%s of a note whose author was deleted', async method => {
    asMockedFunction(findStaffNote).mockResolvedValue({ ...note, authorId: undefined })
    const response = await request(method, `${target.id}/notes/${NOTE_ID}`, {
      text: method === 'PATCH' ? 'Edit' : undefined,
    })
    expect(response.statusCode).toBe(403)
  })
})

describe('not found', () => {
  test.each(ENDPOINTS.map(([method, , text]) => [method, text] as const))(
    '%s for an unknown user',
    async (method, text) => {
      const path = method === 'GET' || method === 'POST' ? '999/notes' : `999/notes/${NOTE_ID}`
      expect((await request(method, path, { text })).statusCode).toBe(404)
      expect(addStaffNote).not.toHaveBeenCalled()
      expect(updateStaffNote).not.toHaveBeenCalled()
      expect(deleteStaffNote).not.toHaveBeenCalled()
    },
  )

  test.each([
    ['PATCH', 'an unknown note', `${target.id}/notes/${UNKNOWN_NOTE_ID}`],
    ['DELETE', 'an unknown note', `${target.id}/notes/${UNKNOWN_NOTE_ID}`],
    ['PATCH', "another user's note", `${otherTarget.id}/notes/${NOTE_ID}`],
    ['DELETE', "another user's note", `${otherTarget.id}/notes/${NOTE_ID}`],
  ] as const)('%s of %s', async (method, _, path) => {
    const response = await request(method, path, {
      text: method === 'PATCH' ? 'Edit' : undefined,
    })
    expect(response.statusCode).toBe(404)
    expect(updateStaffNote).not.toHaveBeenCalled()
    expect(deleteStaffNote).not.toHaveBeenCalled()
  })
})
