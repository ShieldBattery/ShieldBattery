import Router from '@koa/router'
import got from 'got'
import Koa from 'koa'
import { koaBody } from 'koa-body'
import { Server } from 'node:http'
import { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { SbMapId } from '../../../common/maps'
import { MatchmakingType } from '../../../common/matchmaking'
import { MatchmakingMapPool } from '../../../common/matchmaking/matchmaking-map-pools'
import { asMockedFunction } from '../../../common/testing/mocks'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { applyApiRoutes } from '../http/http-api'
import { getMapInfos, resolveMapIdSets } from '../maps/map-models'
import { getCurrentMapPool } from './matchmaking-map-pools-models'
import { MatchmakingPreferencesApi } from './matchmaking-preferences-api'
import { upsertMatchmakingPreferences } from './matchmaking-preferences-model'
import MatchmakingPreferencesService from './matchmaking-preferences-service'

vi.mock('../maps/map-models', () => ({ getMapInfos: vi.fn(), resolveMapIdSets: vi.fn() }))
vi.mock('../session/ensure-logged-in', () => ({
  default: (_ctx: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('./matchmaking-map-pools-models', () => ({
  getCurrentMapPool: vi.fn(),
  getCurrentMapPools: vi.fn(),
}))
vi.mock('./matchmaking-preferences-model', () => ({
  getAllMatchmakingPreferences: vi.fn(),
  setSelectedMatchmakingTypes: vi.fn(),
  upsertManyMatchmakingPreferences: vi.fn(),
  upsertMatchmakingPreferences: vi.fn(),
}))

const userId = makeSbUserId(1)
const MAP_A = 'map-a' as SbMapId
const MAP_B = 'map-b' as SbMapId
const OLD_MAP = 'old-map' as SbMapId

let server: Server
let baseUrl: string

beforeAll(async () => {
  const app = new Koa()
  const router = new Router()
  const service = new MatchmakingPreferencesService({ on: vi.fn() } as any)
  applyApiRoutes(router, new MatchmakingPreferencesApi(service))
  app.use(koaBody())
  app.use(async (ctx, next) => {
    ctx.session = { user: { id: userId }, permissions: {} } as any
    await next()
  })
  app.use(router.routes()).use(router.allowedMethods())
  server = app.listen(0, '127.0.0.1')
  await new Promise<void>(resolve => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/1/matchmaking-preferences`
})

afterAll(
  () => new Promise<void>((resolve, reject) => server.close(e => (e ? reject(e) : resolve()))),
)

beforeEach(() => {
  vi.resetAllMocks()
  asMockedFunction(getMapInfos).mockResolvedValue([])
  asMockedFunction(resolveMapIdSets).mockImplementation(async lists => lists.map(l => [...l]))
  asMockedFunction(getCurrentMapPool).mockImplementation(
    async matchmakingType =>
      ({ id: 7, matchmakingType, maps: [MAP_A, MAP_B], maxVetoCount: 1 }) as MatchmakingMapPool,
  )
  asMockedFunction(upsertMatchmakingPreferences).mockImplementation(async (prefs, defaults) => ({
    preferences: { ...defaults, ...prefs } as any,
    selected: false,
  }))
})

async function save(matchmakingType: MatchmakingType, prefs: Record<string, unknown>) {
  const res = await got.post(`${baseUrl}/${matchmakingType}`, {
    json: { userId, matchmakingType, ...prefs },
    throwHttpErrors: false,
    retry: { limit: 0 },
  })
  return res.statusCode
}

describe('matchmaking/matchmaking-preferences-api', () => {
  test('a save without map selections leaves the stored map pool alone', async () => {
    expect(await save(MatchmakingType.Match2v2, { race: 'p' })).toBe(200)

    const [saved] = asMockedFunction(upsertMatchmakingPreferences).mock.calls[0]
    expect(saved.race).toBe('p')
    expect(saved.mapPoolId).toBeUndefined()
    expect(saved.mapSelections).toBeUndefined()
  })

  test('a save with map selections is made against the current map pool', async () => {
    const status = await save(MatchmakingType.Match2v2, {
      race: 'p',
      mapSelections: [MAP_A, OLD_MAP],
    })
    expect(status).toBe(200)

    const [saved] = asMockedFunction(upsertMatchmakingPreferences).mock.calls[0]
    expect(saved.mapPoolId).toBe(7)
    expect(saved.mapSelections).toEqual([MAP_A])
  })

  test('a first save of only a race in a pick mode defaults to every map', async () => {
    expect(await save(MatchmakingType.Match1v1Fastest, { race: 'z' })).toBe(200)

    const [, defaults] = asMockedFunction(upsertMatchmakingPreferences).mock.calls[0]
    expect(defaults.mapPoolId).toBe(7)
    expect(defaults.mapSelections).toEqual([MAP_A, MAP_B])
  })

  test('random cannot be combined with an alternate race', async () => {
    const status = await save(MatchmakingType.Match1v1, {
      race: 'r',
      data: { useAlternateRace: true, alternateRace: 'p' },
    })
    expect(status).toBe(400)
    expect(upsertMatchmakingPreferences).not.toHaveBeenCalled()
  })
})
