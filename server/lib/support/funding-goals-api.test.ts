import Router from '@koa/router'
import got, { Method } from 'got'
import Koa from 'koa'
import koaBody from 'koa-body'
import { Server } from 'node:http'
import { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  AdminFundingGoalJson,
  FUNDING_GOALS_PATH,
  FundingGoalErrorCode,
} from '../../../common/support/funding-goals'
import { asMockedFunction } from '../../../common/testing/mocks'
import { DEFAULT_PERMISSIONS } from '../../../common/users/permissions'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import transact from '../db/transaction'
import { errorPayloadMiddleware } from '../errors/error-payload-middleware'
import { applyApiRoutes } from '../http/http-api'
import log from '../logging/logger'
import { FakeClock } from '../time/testing/fake-clock'
import { UserSocketsManager } from '../websockets/socket-groups'
import { TypedPublisher } from '../websockets/typed-publisher'
import {
  deleteFundingGoal,
  findAllFundingGoals,
  findFundingGoal,
  findFundingGoalsEndingAfter,
  FundingGoal,
  insertFundingGoal,
  updateFundingGoal,
} from './funding-goal-models'
import { FundingGoalService } from './funding-goal-service'
import {
  AdminFundingGoalsApi,
  createFundingGoalSchema,
  FundingGoalsApi,
  updateFundingGoalSchema,
} from './funding-goals-api'
import { SupportApi } from './support-api'
import {
  findActiveMonthlyGoalSubscriptions,
  findFundingGoalPaymentGroups,
  hasFundingGoalPayments,
} from './support-models'
import { SupportService } from './support-service'

vi.mock('../throttle/create-throttle', () => ({
  default: () => ({ rateLimitWithWait: async () => ({ limited: false, waitMs: 0 }) }),
}))
vi.mock('../logging/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../db/transaction', () => ({ default: vi.fn() }))
vi.mock('./funding-goal-models', async importOriginal => ({
  isFundingGoalOverlapError: (await importOriginal<typeof import('./funding-goal-models')>())
    .isFundingGoalOverlapError,
  deleteFundingGoal: vi.fn(),
  findAllFundingGoals: vi.fn(),
  findFundingGoal: vi.fn(),
  findFundingGoalsEndingAfter: vi.fn(),
  insertFundingGoal: vi.fn(),
  updateFundingGoal: vi.fn(),
}))
vi.mock('./support-models', () => ({
  findActiveMonthlyGoalSubscriptions: vi.fn(),
  findFundingGoalPaymentGroups: vi.fn(),
  hasFundingGoalPayments: vi.fn(),
}))
vi.mock('./support-service', () => ({
  SupportService: class {},
  SupportServiceError: class extends Error {},
}))

const USER_ID = makeSbUserId(42)
const DB_CLIENT = { fake: 'client' }
const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 16, 12)
const GOAL_ID = '11111111-2222-4333-8444-555555555555'

const fakePublisher = { publish: vi.fn() }
const fakeUserSocketsManager = { on: vi.fn() }
const clock = new FakeClock()

let service: FundingGoalService
/** Routes to the current test's service, so each test starts with an empty cache of the goals. */
let router: Router
let server: Server
let baseUrl: string

beforeAll(async () => {
  const app = new Koa()
  app.use(errorPayloadMiddleware())
  app.use(koaBody())
  app.use(async (ctx, next) => {
    const login = ctx.get('x-test-login')
    if (login) {
      ctx.session = {
        user: { id: USER_ID },
        permissions: { ...DEFAULT_PERMISSIONS, manageSupport: login === 'admin' },
      } as any
    }
    await next()
  })
  app.use((ctx, next) => router.routes()(ctx as any, next))
  app.use((ctx, next) => router.allowedMethods()(ctx as any, next))
  server = app.listen(0, '127.0.0.1')
  await new Promise<void>(resolve => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/1`
})

afterAll(
  () => new Promise<void>((resolve, reject) => server.close(e => (e ? reject(e) : resolve()))),
)

beforeEach(() => {
  vi.resetAllMocks()
  clock.setCurrentTime(NOW)
  asMockedFunction(transact).mockImplementation(async fn => await fn(DB_CLIENT as any))
  asMockedFunction(findFundingGoalsEndingAfter).mockResolvedValue([])
  asMockedFunction(findAllFundingGoals).mockResolvedValue([])
  asMockedFunction(findFundingGoalPaymentGroups).mockResolvedValue([])
  asMockedFunction(findActiveMonthlyGoalSubscriptions).mockResolvedValue([])
  asMockedFunction(hasFundingGoalPayments).mockResolvedValue(false)
  service = new FundingGoalService(
    fakePublisher as unknown as TypedPublisher<any>,
    fakeUserSocketsManager as unknown as UserSocketsManager,
    clock,
  )
  router = new Router()
  // The logged-in-only Support API shares the `/support` mount, and its class-wide login check
  // must not apply to the public goals
  applyApiRoutes(router, new SupportApi({} as SupportService))
  applyApiRoutes(router, new FundingGoalsApi(service))
  applyApiRoutes(router, new AdminFundingGoalsApi(service))
})

function goal(overrides: Partial<FundingGoal> = {}): FundingGoal {
  return {
    id: GOAL_ID,
    kind: 'dated',
    title: 'New servers',
    description: 'Two more regions',
    targetCents: 100_000,
    startsAt: new Date(NOW - DAY_MS),
    endsAt: new Date(NOW + 10 * DAY_MS),
    createdAt: new Date(NOW - 2 * DAY_MS),
    updatedAt: new Date(NOW - 2 * DAY_MS),
    ...overrides,
  }
}

function request(
  method: Method,
  path: string,
  { form, login }: { form?: Record<string, string | number>; login?: 'user' | 'admin' } = {},
) {
  return got(`${baseUrl}${path}`, {
    method,
    form,
    headers: login ? { 'x-test-login': login } : {},
    throwHttpErrors: false,
    retry: { limit: 0 },
  })
}

const VALID_CREATE = {
  kind: 'dated',
  title: 'New servers',
  description: 'Two more regions',
  targetCents: 100_000,
  startsAt: NOW,
  endsAt: NOW + 10 * DAY_MS,
}

const VALID_UPDATE = {
  title: 'New servers',
  description: 'Two more regions',
  targetCents: 100_000,
  startsAt: NOW - DAY_MS,
  endsAt: NOW + 10 * DAY_MS,
}

describe('createFundingGoalSchema', () => {
  test.each<Record<string, unknown>>([
    VALID_CREATE,
    { ...VALID_CREATE, targetCents: undefined },
    { ...VALID_CREATE, endsAt: undefined },
    { ...VALID_CREATE, description: '' },
    { ...VALID_CREATE, description: undefined },
    { ...VALID_CREATE, kind: 'monthly', endsAt: undefined },
  ])('accepts %o', value => {
    expect(createFundingGoalSchema.validate(value).error).toBeUndefined()
  })

  test.each<Record<string, unknown>>([
    { ...VALID_CREATE, kind: 'yearly' },
    { ...VALID_CREATE, title: '' },
    { ...VALID_CREATE, title: '   ' },
    { ...VALID_CREATE, title: 'x'.repeat(81) },
    { ...VALID_CREATE, description: 'x'.repeat(1001) },
    { ...VALID_CREATE, targetCents: 0 },
    { ...VALID_CREATE, targetCents: 10.5 },
    { ...VALID_CREATE, targetCents: 100_000_001 },
    { ...VALID_CREATE, kind: 'monthly', targetCents: undefined },
    { ...VALID_CREATE, startsAt: undefined },
    { ...VALID_CREATE, endsAt: NOW },
  ])('rejects %o', value => {
    expect(createFundingGoalSchema.validate(value).error).toBeDefined()
  })
})

describe('updateFundingGoalSchema', () => {
  test('accepts a full goal', () => {
    expect(updateFundingGoalSchema.validate(VALID_UPDATE).error).toBeUndefined()
  })

  test.each<Record<string, unknown>>([
    { ...VALID_UPDATE, title: undefined },
    { ...VALID_UPDATE, startsAt: undefined },
    { ...VALID_UPDATE, endsAt: VALID_UPDATE.startsAt - 1 },
  ])('rejects %o', value => {
    expect(updateFundingGoalSchema.validate(value).error).toBeDefined()
  })
})

describe('GET /support/funding-goals', () => {
  test('works without logging in, with totals and no contributors', async () => {
    const dated = goal()
    const monthly = goal({
      id: '22222222-2222-4333-8444-555555555555',
      kind: 'monthly',
      title: 'Monthly costs',
      targetCents: 5000,
      endsAt: undefined,
    })
    asMockedFunction(findFundingGoalsEndingAfter).mockResolvedValue([dated, monthly])
    asMockedFunction(findFundingGoalPaymentGroups).mockResolvedValue([
      { fundingGoalId: GOAL_ID, status: 'paid', payments: 3, netCents: 6000 },
      { fundingGoalId: GOAL_ID, status: 'partiallyRefunded', payments: 1, netCents: 400 },
      { fundingGoalId: GOAL_ID, status: 'refunded', payments: 1, netCents: 0 },
    ])
    asMockedFunction(findActiveMonthlyGoalSubscriptions).mockResolvedValue([
      {
        amountCents: 1500,
        stripeStatus: 'active',
        currentPeriodEnd: new Date(NOW + DAY_MS),
        latestPaymentStatus: 'paid',
      },
      {
        amountCents: 2000,
        stripeStatus: 'active',
        currentPeriodEnd: new Date(NOW + DAY_MS),
        latestPaymentStatus: 'paid',
      },
    ])

    const response = await request('GET', '/support/funding-goals')

    expect(response.statusCode).toBe(200)
    expect(findFundingGoalsEndingAfter).toHaveBeenCalledWith(new Date(NOW - 7 * DAY_MS))
    expect(findFundingGoalPaymentGroups).toHaveBeenCalledWith([GOAL_ID], undefined)
    expect(JSON.parse(response.body)).toEqual({
      dated: {
        id: GOAL_ID,
        kind: 'dated',
        title: 'New servers',
        description: 'Two more regions',
        targetCents: 100_000,
        startsAt: NOW - DAY_MS,
        endsAt: NOW + 10 * DAY_MS,
        raisedCents: 6400,
        contributions: 4,
        ended: false,
      },
      monthly: {
        id: '22222222-2222-4333-8444-555555555555',
        kind: 'monthly',
        title: 'Monthly costs',
        description: 'Two more regions',
        targetCents: 5000,
        startsAt: NOW - DAY_MS,
        raisedCents: 3500,
        contributions: 2,
        ended: false,
      },
    })
  })

  test('shows a dated goal that ended recently as ended', async () => {
    asMockedFunction(findFundingGoalsEndingAfter).mockResolvedValue([
      goal({ startsAt: new Date(NOW - 10 * DAY_MS), endsAt: new Date(NOW - DAY_MS) }),
    ])

    const response = await request('GET', '/support/funding-goals')

    expect(JSON.parse(response.body).dated).toMatchObject({ id: GOAL_ID, ended: true })
  })

  test('reads no totals when no goal is shown', async () => {
    const response = await request('GET', '/support/funding-goals')

    expect(JSON.parse(response.body)).toEqual({})
    expect(findActiveMonthlyGoalSubscriptions).not.toHaveBeenCalled()
  })
})

describe('subscribing to updates', () => {
  function connectUser() {
    expect(fakeUserSocketsManager.on).toHaveBeenCalledWith('newUser', expect.any(Function))
    const onNewUser = fakeUserSocketsManager.on.mock.calls[0][1]
    const userSockets = { subscribe: vi.fn() }
    onNewUser(userSockets)
    expect(userSockets.subscribe).toHaveBeenCalledWith(FUNDING_GOALS_PATH, expect.any(Function))
    return userSockets.subscribe.mock.calls[0][1] as () => Promise<unknown>
  }

  test('subscribes every user that connects, sending them the current goals', async () => {
    asMockedFunction(findFundingGoalsEndingAfter).mockResolvedValue([goal()])

    const getInitialData = connectUser()

    expect(await getInitialData()).toMatchObject({ type: 'update', dated: { id: GOAL_ID } })
  })

  test('sends nothing to a connecting user when the goals fail to load', async () => {
    asMockedFunction(findFundingGoalsEndingAfter).mockRejectedValue(new Error('db down'))

    const getInitialData = connectUser()

    expect(await getInitialData()).toBeUndefined()
    expect(log.error).toHaveBeenCalledOnce()
  })
})

describe('caching the visible goals', () => {
  const SECOND_MS = 1000

  test('serves repeated loads from one computation', async () => {
    asMockedFunction(findFundingGoalsEndingAfter).mockResolvedValue([goal()])

    const first = await request('GET', '/support/funding-goals')
    const second = await request('GET', '/support/funding-goals')

    expect(JSON.parse(second.body)).toEqual(JSON.parse(first.body))
    expect(findFundingGoalsEndingAfter).toHaveBeenCalledOnce()
    expect(findFundingGoalPaymentGroups).toHaveBeenCalledOnce()
  })

  test('shares a computation that is still running', async () => {
    const results = await Promise.all([service.getVisibleGoals(), service.getVisibleGoals()])

    expect(results[0]).toBe(results[1])
    expect(findFundingGoalsEndingAfter).toHaveBeenCalledOnce()
  })

  test('replaces the goals when they are published', async () => {
    await request('GET', '/support/funding-goals')
    asMockedFunction(findFundingGoalsEndingAfter).mockResolvedValue([goal()])

    await service.publishVisibleGoals()
    const response = await request('GET', '/support/funding-goals')

    expect(fakePublisher.publish).toHaveBeenCalledWith(
      FUNDING_GOALS_PATH,
      expect.objectContaining({ type: 'update', dated: expect.objectContaining({ id: GOAL_ID }) }),
    )
    expect(JSON.parse(response.body).dated).toMatchObject({ id: GOAL_ID })
    expect(findFundingGoalsEndingAfter).toHaveBeenCalledTimes(2)
  })

  test('keeps the computation that started last', async () => {
    let resolveSlow!: (goals: FundingGoal[]) => void
    asMockedFunction(findFundingGoalsEndingAfter)
      .mockReturnValueOnce(new Promise(resolve => (resolveSlow = resolve)))
      .mockResolvedValueOnce([goal()])

    const slow = service.getVisibleGoals()
    await service.publishVisibleGoals()
    resolveSlow([])
    await slow

    expect((await service.getVisibleGoals()).dated).toMatchObject({ id: GOAL_ID })
    expect(findFundingGoalsEndingAfter).toHaveBeenCalledTimes(2)
  })

  test('never publishes an older computation after a newer one', async () => {
    let resolveFirst!: (goals: FundingGoal[]) => void
    asMockedFunction(findFundingGoalsEndingAfter)
      .mockReturnValueOnce(new Promise(resolve => (resolveFirst = resolve)))
      .mockResolvedValueOnce([goal()])

    const first = service.publishVisibleGoals()
    await service.publishVisibleGoals()
    resolveFirst([])
    await first

    expect(fakePublisher.publish).toHaveBeenCalledOnce()
    expect(fakePublisher.publish).toHaveBeenLastCalledWith(
      FUNDING_GOALS_PATH,
      expect.objectContaining({ type: 'update', dated: expect.objectContaining({ id: GOAL_ID }) }),
    )
  })

  test('publishes an older computation when the newer one fails', async () => {
    let resolveFirst!: (goals: FundingGoal[]) => void
    let rejectSecond!: (err: Error) => void
    asMockedFunction(findFundingGoalsEndingAfter)
      .mockReturnValueOnce(new Promise(resolve => (resolveFirst = resolve)))
      .mockReturnValueOnce(new Promise((_, reject) => (rejectSecond = reject)))

    const first = service.publishVisibleGoals()
    const second = service.publishVisibleGoals()
    rejectSecond(new Error('db down'))
    await second
    resolveFirst([goal()])
    await first

    expect(fakePublisher.publish).toHaveBeenCalledOnce()
    expect(fakePublisher.publish).toHaveBeenCalledWith(
      FUNDING_GOALS_PATH,
      expect.objectContaining({ type: 'update', dated: expect.objectContaining({ id: GOAL_ID }) }),
    )
    expect(log.error).toHaveBeenCalledOnce()
  })

  test('publishes a newer computation that finishes after an older one', async () => {
    let resolveSecond!: (goals: FundingGoal[]) => void
    asMockedFunction(findFundingGoalsEndingAfter)
      .mockResolvedValueOnce([])
      .mockReturnValueOnce(new Promise(resolve => (resolveSecond = resolve)))

    const first = service.publishVisibleGoals()
    const second = service.publishVisibleGoals()
    await first
    resolveSecond([goal()])
    await second

    expect(fakePublisher.publish).toHaveBeenCalledTimes(2)
    expect(fakePublisher.publish).toHaveBeenLastCalledWith(
      FUNDING_GOALS_PATH,
      expect.objectContaining({ type: 'update', dated: expect.objectContaining({ id: GOAL_ID }) }),
    )
  })

  test('does not keep a computation that failed', async () => {
    asMockedFunction(findFundingGoalsEndingAfter).mockRejectedValueOnce(new Error('db down'))

    await expect(service.getVisibleGoals()).rejects.toThrow('db down')
    expect(await service.getVisibleGoals()).toEqual({})
    expect(findFundingGoalsEndingAfter).toHaveBeenCalledTimes(2)
  })

  test('computes again once a goal ends by the clock', async () => {
    asMockedFunction(findFundingGoalsEndingAfter).mockResolvedValue([
      goal({ endsAt: new Date(NOW + 10 * SECOND_MS) }),
    ])

    expect((await service.getVisibleGoals()).dated).toMatchObject({ ended: false })
    clock.setCurrentTime(NOW + 10 * SECOND_MS - 1)
    expect((await service.getVisibleGoals()).dated).toMatchObject({ ended: false })
    expect(findFundingGoalsEndingAfter).toHaveBeenCalledOnce()

    clock.setCurrentTime(NOW + 10 * SECOND_MS)
    expect((await service.getVisibleGoals()).dated).toMatchObject({ ended: true })
    expect(findFundingGoalsEndingAfter).toHaveBeenCalledTimes(2)
  })

  test('computes again once the next goal starts', async () => {
    const scheduled = goal({ startsAt: new Date(NOW + 5 * SECOND_MS) })
    asMockedFunction(findFundingGoalsEndingAfter).mockResolvedValue([scheduled])

    expect(await service.getVisibleGoals()).toMatchObject({
      dated: undefined,
      nextStartAt: NOW + 5 * SECOND_MS,
    })

    clock.setCurrentTime(NOW + 5 * SECOND_MS)
    expect((await service.getVisibleGoals()).dated).toMatchObject({ id: GOAL_ID })
    expect(findFundingGoalsEndingAfter).toHaveBeenCalledTimes(2)
  })

  test('computes again after at most a minute', async () => {
    asMockedFunction(findFundingGoalsEndingAfter).mockResolvedValue([goal()])

    await service.getVisibleGoals()
    clock.setCurrentTime(NOW + 60 * SECOND_MS - 1)
    await service.getVisibleGoals()
    expect(findFundingGoalsEndingAfter).toHaveBeenCalledOnce()

    clock.setCurrentTime(NOW + 60 * SECOND_MS)
    await service.getVisibleGoals()
    expect(findFundingGoalsEndingAfter).toHaveBeenCalledTimes(2)
  })
})

describe('admin permissions', () => {
  test.each<[method: Method, path: string]>([
    ['GET', '/admin/funding-goals'],
    ['POST', '/admin/funding-goals'],
    ['PUT', `/admin/funding-goals/${GOAL_ID}`],
    ['POST', `/admin/funding-goals/${GOAL_ID}/end`],
    ['DELETE', `/admin/funding-goals/${GOAL_ID}`],
  ])('%s %s requires logging in and manageSupport', async (method, path) => {
    expect((await request(method, path)).statusCode).toBe(401)
    expect((await request(method, path, { login: 'user' })).statusCode).toBe(403)
    expect(findAllFundingGoals).not.toHaveBeenCalled()
    expect(findFundingGoal).not.toHaveBeenCalled()
    expect(insertFundingGoal).not.toHaveBeenCalled()
  })
})

describe('GET /admin/funding-goals', () => {
  test('lists every goal with its totals', async () => {
    const ended = goal({
      id: '33333333-2222-4333-8444-555555555555',
      startsAt: new Date(NOW - 30 * DAY_MS),
      endsAt: new Date(NOW - 20 * DAY_MS),
    })
    asMockedFunction(findAllFundingGoals).mockResolvedValue([goal(), ended])
    asMockedFunction(findFundingGoalPaymentGroups).mockResolvedValue([
      { fundingGoalId: ended.id, status: 'paid', payments: 2, netCents: 8800 },
    ])

    const response = await request('GET', '/admin/funding-goals', { login: 'admin' })

    expect(response.statusCode).toBe(200)
    const { goals } = JSON.parse(response.body) as { goals: AdminFundingGoalJson[] }
    expect(goals.map(g => [g.id, g.raisedCents, g.contributions, g.ended])).toEqual([
      [GOAL_ID, 0, 0, false],
      [ended.id, 8800, 2, true],
    ])
    expect(findFundingGoalPaymentGroups).toHaveBeenCalledOnce()
  })

  test('reports which goals can be deleted from the payments it already loaded', async () => {
    const withPayments = goal({ id: '22222222-2222-4333-8444-555555555555' })
    const onlyRefunded = goal({
      id: '33333333-2222-4333-8444-555555555555',
      startsAt: new Date(NOW - 30 * DAY_MS),
      endsAt: new Date(NOW - 20 * DAY_MS),
    })
    const endedWithout = goal({
      id: '44444444-2222-4333-8444-555555555555',
      startsAt: new Date(NOW - 50 * DAY_MS),
      endsAt: new Date(NOW - 40 * DAY_MS),
    })
    const monthly = goal({
      id: '55555555-2222-4333-8444-555555555555',
      kind: 'monthly',
      endsAt: undefined,
    })
    asMockedFunction(findAllFundingGoals).mockResolvedValue([
      goal(),
      withPayments,
      onlyRefunded,
      endedWithout,
      monthly,
    ])
    asMockedFunction(findFundingGoalPaymentGroups).mockResolvedValue([
      { fundingGoalId: withPayments.id, status: 'paid', payments: 1, netCents: 500 },
      { fundingGoalId: onlyRefunded.id, status: 'refunded', payments: 2, netCents: 0 },
    ])

    const response = await request('GET', '/admin/funding-goals', { login: 'admin' })

    expect(response.statusCode).toBe(200)
    const { goals } = JSON.parse(response.body) as { goals: AdminFundingGoalJson[] }
    expect(goals.map(g => [g.id, g.canDelete])).toEqual([
      [GOAL_ID, true],
      [withPayments.id, false],
      [onlyRefunded.id, false],
      [endedWithout.id, true],
      [monthly.id, true],
    ])
    expect(findFundingGoalPaymentGroups).toHaveBeenCalledOnce()
    expect(hasFundingGoalPayments).not.toHaveBeenCalled()
  })
})

describe('POST /admin/funding-goals', () => {
  test('starts a goal and publishes the goals afterwards', async () => {
    asMockedFunction(insertFundingGoal).mockResolvedValue(goal({ startsAt: new Date(NOW) }))

    const response = await request('POST', '/admin/funding-goals', {
      form: VALID_CREATE,
      login: 'admin',
    })

    expect(response.statusCode).toBe(200)
    expect(insertFundingGoal).toHaveBeenCalledWith({
      kind: 'dated',
      title: 'New servers',
      description: 'Two more regions',
      targetCents: 100_000,
      startsAt: new Date(NOW),
      endsAt: new Date(NOW + 10 * DAY_MS),
      createdBy: USER_ID,
    })
    expect(fakePublisher.publish).toHaveBeenCalledWith(
      FUNDING_GOALS_PATH,
      expect.objectContaining({ type: 'update' }),
    )
    expect(JSON.parse(response.body).goal).toMatchObject({ id: GOAL_ID, raisedCents: 0 })
  })

  test('starts a goal with a start in the past now', async () => {
    asMockedFunction(insertFundingGoal).mockResolvedValue(goal())

    await request('POST', '/admin/funding-goals', {
      form: { ...VALID_CREATE, startsAt: NOW - 5000 },
      login: 'admin',
    })

    expect(insertFundingGoal).toHaveBeenCalledWith(
      expect.objectContaining({ startsAt: new Date(NOW) }),
    )
  })

  test('refuses a goal that overlaps another of its kind', async () => {
    asMockedFunction(insertFundingGoal).mockRejectedValue(
      Object.assign(new Error('conflicting key value violates exclusion constraint'), {
        code: '23P01',
        constraint: 'funding_goals_dated_no_overlap',
      }),
    )

    const response = await request('POST', '/admin/funding-goals', {
      form: VALID_CREATE,
      login: 'admin',
    })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({ code: FundingGoalErrorCode.Overlap })
    expect(fakePublisher.publish).not.toHaveBeenCalled()
  })

  test('passes on other database errors', async () => {
    asMockedFunction(insertFundingGoal).mockRejectedValue(
      Object.assign(new Error('violates check constraint'), { code: '23514' }),
    )

    const response = await request('POST', '/admin/funding-goals', {
      form: VALID_CREATE,
      login: 'admin',
    })

    expect(response.statusCode).toBe(500)
  })

  test('refuses an end time that has already passed', async () => {
    const response = await request('POST', '/admin/funding-goals', {
      form: { ...VALID_CREATE, startsAt: NOW - 10 * DAY_MS, endsAt: NOW - DAY_MS },
      login: 'admin',
    })

    expect(response.statusCode).toBe(400)
    expect(JSON.parse(response.body)).toMatchObject({ code: FundingGoalErrorCode.InvalidEndTime })
    expect(insertFundingGoal).not.toHaveBeenCalled()
  })

  test('rejects an invalid goal', async () => {
    const response = await request('POST', '/admin/funding-goals', {
      form: { ...VALID_CREATE, title: '' },
      login: 'admin',
    })

    expect(response.statusCode).toBe(400)
    expect(insertFundingGoal).not.toHaveBeenCalled()
  })

  test('still succeeds when publishing fails', async () => {
    asMockedFunction(insertFundingGoal).mockResolvedValue(goal())
    fakePublisher.publish.mockImplementation(() => {
      throw new Error('socket error')
    })

    const response = await request('POST', '/admin/funding-goals', {
      form: VALID_CREATE,
      login: 'admin',
    })

    expect(response.statusCode).toBe(200)
    expect(log.error).toHaveBeenCalledOnce()
  })
})

describe('PUT /admin/funding-goals/:goalId', () => {
  test('edits a running goal, keeping its start, and publishes after commit', async () => {
    const running = goal()
    asMockedFunction(findFundingGoal).mockResolvedValue(running)
    asMockedFunction(updateFundingGoal).mockResolvedValue(goal({ title: 'Faster servers' }))
    let committed = false
    asMockedFunction(transact).mockImplementation(async fn => {
      const result = await fn(DB_CLIENT as any)
      expect(fakePublisher.publish).not.toHaveBeenCalled()
      committed = true
      return result
    })
    fakePublisher.publish.mockImplementation(() => {
      expect(committed).toBe(true)
    })

    const response = await request('PUT', `/admin/funding-goals/${GOAL_ID}`, {
      form: { ...VALID_UPDATE, title: 'Faster servers', targetCents: 200_000 },
      login: 'admin',
    })

    expect(response.statusCode).toBe(200)
    expect(findFundingGoal).toHaveBeenCalledWith(GOAL_ID, DB_CLIENT, { forUpdate: true })
    expect(updateFundingGoal).toHaveBeenCalledWith(
      GOAL_ID,
      {
        title: 'Faster servers',
        description: 'Two more regions',
        targetCents: 200_000,
        startsAt: running.startsAt,
        endsAt: new Date(NOW + 10 * DAY_MS),
      },
      DB_CLIENT,
    )
    expect(fakePublisher.publish).toHaveBeenCalledOnce()
  })

  test('removes the target and end when they are left out', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(goal())
    asMockedFunction(updateFundingGoal).mockResolvedValue(goal())

    await request('PUT', `/admin/funding-goals/${GOAL_ID}`, {
      form: { title: 'New servers', description: '', startsAt: NOW - DAY_MS },
      login: 'admin',
    })

    expect(updateFundingGoal).toHaveBeenCalledWith(
      GOAL_ID,
      expect.objectContaining({ targetCents: undefined, endsAt: undefined }),
      DB_CLIENT,
    )
  })

  test("refuses to change a running goal's start", async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(goal())

    const response = await request('PUT', `/admin/funding-goals/${GOAL_ID}`, {
      form: { ...VALID_UPDATE, startsAt: NOW - 2 * DAY_MS },
      login: 'admin',
    })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({ code: FundingGoalErrorCode.AlreadyStarted })
    expect(updateFundingGoal).not.toHaveBeenCalled()
  })

  test('refuses to move the end of a running goal into the past', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(goal())

    const response = await request('PUT', `/admin/funding-goals/${GOAL_ID}`, {
      form: { ...VALID_UPDATE, endsAt: NOW - 1000 },
      login: 'admin',
    })

    expect(response.statusCode).toBe(400)
    expect(JSON.parse(response.body)).toMatchObject({ code: FundingGoalErrorCode.InvalidEndTime })
    expect(updateFundingGoal).not.toHaveBeenCalled()
  })

  test('refuses to edit an ended goal', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(
      goal({ startsAt: new Date(NOW - 10 * DAY_MS), endsAt: new Date(NOW - DAY_MS) }),
    )

    const response = await request('PUT', `/admin/funding-goals/${GOAL_ID}`, {
      form: { ...VALID_UPDATE, startsAt: NOW - 10 * DAY_MS },
      login: 'admin',
    })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({ code: FundingGoalErrorCode.Ended })
    expect(updateFundingGoal).not.toHaveBeenCalled()
    expect(fakePublisher.publish).not.toHaveBeenCalled()
  })

  test("changes a scheduled goal's start", async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(
      goal({ startsAt: new Date(NOW + DAY_MS), endsAt: undefined }),
    )
    asMockedFunction(updateFundingGoal).mockResolvedValue(goal())

    const response = await request('PUT', `/admin/funding-goals/${GOAL_ID}`, {
      form: { ...VALID_UPDATE, startsAt: NOW + 2 * DAY_MS },
      login: 'admin',
    })

    expect(response.statusCode).toBe(200)
    expect(updateFundingGoal).toHaveBeenCalledWith(
      GOAL_ID,
      expect.objectContaining({ startsAt: new Date(NOW + 2 * DAY_MS) }),
      DB_CLIENT,
    )
  })

  test('refuses an edit that overlaps another goal of its kind', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(
      goal({ startsAt: new Date(NOW + DAY_MS), endsAt: undefined }),
    )
    asMockedFunction(updateFundingGoal).mockRejectedValue(
      Object.assign(new Error('conflicting key value violates exclusion constraint'), {
        code: '23P01',
        constraint: 'funding_goals_monthly_no_overlap',
      }),
    )

    const response = await request('PUT', `/admin/funding-goals/${GOAL_ID}`, {
      form: { ...VALID_UPDATE, startsAt: NOW + 2 * DAY_MS },
      login: 'admin',
    })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({ code: FundingGoalErrorCode.Overlap })
  })

  test('requires a target for a monthly goal', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(
      goal({ kind: 'monthly', targetCents: 5000, endsAt: undefined }),
    )

    const response = await request('PUT', `/admin/funding-goals/${GOAL_ID}`, {
      form: { title: 'Monthly costs', description: '', startsAt: NOW - DAY_MS },
      login: 'admin',
    })

    expect(response.statusCode).toBe(400)
    expect(JSON.parse(response.body)).toMatchObject({ code: FundingGoalErrorCode.TargetRequired })
  })

  test('answers 404 for a goal that does not exist', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(undefined)

    const response = await request('PUT', `/admin/funding-goals/${GOAL_ID}`, {
      form: VALID_UPDATE,
      login: 'admin',
    })

    expect(response.statusCode).toBe(404)
  })

  test('rejects a goal id that is not a UUID', async () => {
    const response = await request('PUT', '/admin/funding-goals/abc', {
      form: VALID_UPDATE,
      login: 'admin',
    })

    expect(response.statusCode).toBe(400)
    expect(findFundingGoal).not.toHaveBeenCalled()
  })
})

describe('POST /admin/funding-goals/:goalId/end', () => {
  test('ends a running goal now', async () => {
    const running = goal()
    asMockedFunction(findFundingGoal).mockResolvedValue(running)
    asMockedFunction(updateFundingGoal).mockResolvedValue(goal({ endsAt: new Date(NOW) }))

    const response = await request('POST', `/admin/funding-goals/${GOAL_ID}/end`, {
      login: 'admin',
    })

    expect(response.statusCode).toBe(200)
    expect(updateFundingGoal).toHaveBeenCalledWith(
      GOAL_ID,
      {
        title: running.title,
        description: running.description,
        targetCents: running.targetCents,
        startsAt: running.startsAt,
        endsAt: new Date(NOW),
      },
      DB_CLIENT,
    )
    expect(JSON.parse(response.body).goal).toMatchObject({
      ended: true,
      endsAt: NOW,
      canDelete: true,
    })
    expect(fakePublisher.publish).toHaveBeenCalledOnce()
  })

  test('refuses to end a goal that has not started', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(
      goal({ startsAt: new Date(NOW + DAY_MS), endsAt: undefined }),
    )

    const response = await request('POST', `/admin/funding-goals/${GOAL_ID}/end`, {
      login: 'admin',
    })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({ code: FundingGoalErrorCode.NotStarted })
  })

  test('refuses to end a goal again', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(
      goal({ startsAt: new Date(NOW - 10 * DAY_MS), endsAt: new Date(NOW - DAY_MS) }),
    )

    const response = await request('POST', `/admin/funding-goals/${GOAL_ID}/end`, {
      login: 'admin',
    })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({ code: FundingGoalErrorCode.Ended })
    expect(updateFundingGoal).not.toHaveBeenCalled()
  })
})

describe('DELETE /admin/funding-goals/:goalId', () => {
  test.each<[name: string, found: FundingGoal]>([
    ['that has not started', goal({ startsAt: new Date(NOW + DAY_MS), endsAt: undefined })],
    ['that is running', goal()],
    [
      'that has ended',
      goal({ startsAt: new Date(NOW - 10 * DAY_MS), endsAt: new Date(NOW - DAY_MS) }),
    ],
  ])('deletes a goal %s without payments and publishes', async (_, found) => {
    asMockedFunction(findFundingGoal).mockResolvedValue(found)
    asMockedFunction(deleteFundingGoal).mockResolvedValue(true)

    const response = await request('DELETE', `/admin/funding-goals/${GOAL_ID}`, { login: 'admin' })

    expect(response.statusCode).toBe(204)
    expect(findFundingGoal).toHaveBeenCalledWith(GOAL_ID, DB_CLIENT, { forUpdate: true })
    expect(hasFundingGoalPayments).toHaveBeenCalledWith(GOAL_ID, DB_CLIENT)
    expect(deleteFundingGoal).toHaveBeenCalledWith(GOAL_ID, DB_CLIENT)
    expect(fakePublisher.publish).toHaveBeenCalledOnce()
  })

  test('refuses to delete a goal that payments were made toward', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(goal())
    asMockedFunction(hasFundingGoalPayments).mockResolvedValue(true)

    const response = await request('DELETE', `/admin/funding-goals/${GOAL_ID}`, { login: 'admin' })

    expect(response.statusCode).toBe(409)
    expect(JSON.parse(response.body)).toMatchObject({ code: FundingGoalErrorCode.HasPayments })
    expect(deleteFundingGoal).not.toHaveBeenCalled()
    expect(fakePublisher.publish).not.toHaveBeenCalled()
  })

  test('answers 404 for a goal that does not exist', async () => {
    asMockedFunction(findFundingGoal).mockResolvedValue(undefined)

    const response = await request('DELETE', `/admin/funding-goals/${GOAL_ID}`, { login: 'admin' })

    expect(response.statusCode).toBe(404)
    expect(deleteFundingGoal).not.toHaveBeenCalled()
  })
})
