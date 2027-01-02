import got, { Response } from 'got'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import { Worker } from 'node:worker_threads'
import { MiningMeasurer } from '../app/mining-rates/mining-measurer'
import { MiningRatesServer, SharedMiningRates } from '../app/mining-rates/shared-mining-rates'
import { GetBatchMapInfoResponse, MapExtension, SbMapId } from '../common/maps'
import { LookUpMiningRatesResponse, SendMiningRatesResponse } from '../common/mining-rates'
import { ServerConfig } from '../common/server-config'
import { urlPath } from '../common/urls'
import { ClientSessionInfo } from '../common/users/session'

/**
 * Measures how the bases of many maps mine and sends that to the server, so that demos of them show
 * it from the start: the maps of the current ladder map pools first, then the listed melee maps with
 * the most games in the last 90 days.
 *
 * Usage:
 *   pnpm run measure-mining <number of maps> [--server <origin>]
 *
 * <number of maps>  How many maps to go through at most, the ladder maps included.
 * --server          Origin of the web server. Defaults to http://localhost:5555.
 *
 * It asks for the username and password to log in with, or takes them from SB_USERNAME and
 * SB_PASSWORD. Any account works: the server checks the rates like those of any player.
 *
 * Bases the server has the rates of are skipped, so this can be stopped at any time and started
 * again, and carries on where it was. It takes up to half of the PC's threads.
 */

/** How many maps are asked for at a time. */
const PAGE_SIZE = 100

const LADDER_MAPS_QUERY = `
  query MeasureMiningLadderMaps {
    mapCollections(section: LADDER) {
      nodes { maps(first: ${PAGE_SIZE}) { nodes { id name kind } } }
    }
  }
`
const POPULAR_MAPS_QUERY = `
  query MeasureMiningPopularMaps($after: String) {
    maps(filter: { lens: MELEE }, sort: POPULAR_90D, first: ${PAGE_SIZE}, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { id name kind }
    }
  }
`

export interface ListedMap {
  id: SbMapId
  name: string
  kind: 'MELEE' | 'UMS'
}

interface LadderMapsData {
  mapCollections: { nodes: Array<{ maps: { nodes: ListedMap[] } }> }
}

interface PopularMapsData {
  maps: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: ListedMap[] }
}

export type QueryGraphql = (query: string, variables: Record<string, unknown>) => Promise<unknown>

/** Lists the melee maps to measure, at most `count`, in the order to measure them in. */
export async function listMaps(query: QueryGraphql, count: number): Promise<ListedMap[]> {
  const found = new Map<SbMapId, ListedMap>()
  const add = (maps: ReadonlyArray<ListedMap>) => {
    for (const map of maps) {
      if (map.kind === 'MELEE' && found.size < count && !found.has(map.id)) {
        found.set(map.id, map)
      }
    }
  }

  const ladder = (await query(LADDER_MAPS_QUERY, {})) as LadderMapsData
  add(ladder.mapCollections.nodes.flatMap(({ maps }) => maps.nodes))
  for (let after: string | null = null, hasMore = true; hasMore && found.size < count;) {
    const { maps } = (await query(POPULAR_MAPS_QUERY, { after })) as PopularMapsData
    add(maps.nodes)
    after = maps.pageInfo.endCursor
    hasMore = maps.pageInfo.hasNextPage
  }
  return Array.from(found.values())
}

/** Thrown when going on with other maps would fail the same way. */
class CannotGoOnError extends Error {}

/** The server, as a logged in user. */
class Server implements MiningRatesServer {
  private rustOrigin: string | undefined
  private jwt: string | undefined
  /** The places of the town halls the server refused rates of, since this was last cleared. */
  readonly refused: string[] = []
  /** Called when the server doesn't take what this version of the engine measures. */
  onNotTaking: () => void = () => {}

  constructor(private readonly nodeOrigin: string) {}

  async logIn(username: string, password: string): Promise<void> {
    const config = await this.fetchJson<ServerConfig>(this.nodeOrigin, '/config')
    this.rustOrigin = config.graphqlOrigin
    const session = await this.fetchJson<ClientSessionInfo>(this.nodeOrigin, '/api/1/sessions', {
      username,
      password,
      clientIds: [],
    })
    this.jwt = session.jwt
  }

  query: QueryGraphql = async (query, variables) => {
    const { data, errors } = await this.fetchJson<{ data?: unknown; errors?: unknown }>(
      this.rustOrigin!,
      '/gql',
      { query, variables },
    )
    if (!data || errors) {
      throw new Error(`the server couldn't list maps: ${JSON.stringify(errors)}`)
    }
    return data
  }

  /** Downloads a map's file into `dir`. */
  async download(
    mapId: SbMapId,
    dir: string,
  ): Promise<{ path: string; hash: string; format: MapExtension }> {
    const { maps } = await this.fetchJson<GetBatchMapInfoResponse>(
      this.nodeOrigin,
      urlPath`/api/1/maps/batch-info?m=${mapId}`,
    )
    const map = maps.find(m => m.id === mapId)
    if (!map?.mapUrl) {
      throw new Error('the server has no file of it')
    }
    const { format } = map.mapData
    const filePath = path.join(dir, `${map.hash}.${format}`)
    await fs.writeFile(filePath, await got(new URL(map.mapUrl, this.nodeOrigin)).buffer())
    return { path: filePath, hash: map.hash, format }
  }

  lookUp: MiningRatesServer['lookUp'] = async request => {
    const response = await this.fetchJson<LookUpMiningRatesResponse>(
      this.rustOrigin!,
      '/maps/mining-rates/lookup',
      request,
    )
    if (!response.takesRates) {
      this.onNotTaking()
    }
    return response
  }

  send: MiningRatesServer['send'] = async request => {
    const response = await this.fetchRaw(this.rustOrigin!, '/maps/mining-rates', request)
    if (response.statusCode === 429) {
      const { retryAfterMs } = JSON.parse(response.body) as { retryAfterMs: number }
      return { retryAfterMs }
    }
    const { outcomes } = readJson<SendMiningRatesResponse>(response)
    for (const [race, outcome] of Object.entries(outcomes)) {
      if (outcome === 'refused') {
        this.refused.push(`'${race}' at ${request.townHall.join(', ')}`)
      }
    }
    return { outcomes }
  }

  private async fetchRaw(
    origin: string,
    pathAndQuery: string,
    body?: unknown,
  ): Promise<Response<string>> {
    return got(new URL(pathAndQuery, origin), {
      method: body ? 'POST' : 'GET',
      headers: {
        // The server only takes requests that change something from its own pages
        Origin: this.nodeOrigin,
        ...(this.jwt ? { Authorization: `Bearer ${this.jwt}` } : {}),
      },
      json: body,
      throwHttpErrors: false,
    })
  }

  private async fetchJson<T>(origin: string, pathAndQuery: string, body?: unknown): Promise<T> {
    return readJson(await this.fetchRaw(origin, pathAndQuery, body))
  }
}

function readJson<T>({ url, statusCode, body }: Response<string>): T {
  if (statusCode < 200 || statusCode >= 300) {
    throw new Error(`${url} answered with ${statusCode}: ${body}`)
  }
  return JSON.parse(body) as T
}

async function askCredentials(): Promise<{ username: string; password: string }> {
  const { SB_USERNAME, SB_PASSWORD } = process.env
  if (SB_USERNAME && SB_PASSWORD) {
    return { username: SB_USERNAME, password: SB_PASSWORD }
  }
  let isMuted = false
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (!isMuted) {
        process.stdout.write(chunk, encoding as BufferEncoding)
      }
      callback()
    },
  })
  const prompt = createInterface({ input: process.stdin, output, terminal: true })
  try {
    const username = SB_USERNAME ?? (await prompt.question('Username: '))
    const answer = prompt.question('Password: ')
    isMuted = true
    return { username, password: await answer }
  } finally {
    prompt.close()
    process.stdout.write('\n')
  }
}

function rejectOnAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true })
  })
}

/** What every map is measured with. */
interface Measuring {
  server: Server
  shared: SharedMiningRates
  measurer: MiningMeasurer
}

/** Measures what is missing of a map, and returns what to say about that. */
async function measureMap(
  { id, name }: ListedMap,
  dir: string,
  stopped: AbortSignal,
  { server, shared, measurer }: Measuring,
): Promise<string> {
  const startTime = Date.now()
  const file = await server.download(id, dir)
  try {
    server.refused.length = 0
    const abort = new AbortController()
    server.onNotTaking = () =>
      abort.abort(
        new CannotGoOnError("the server doesn't take what this version of the engine measures"),
      )
    const measured = new Set<string>()
    const bases = await measurer.measure(file, {
      signal: AbortSignal.any([abort.signal, stopped]),
      onProgress: progress => {
        for (const { key } of progress.measured) {
          measured.add(key)
        }
      },
    })
    // The server takes a while to check what it's sent
    const isAllTaken = await Promise.race([shared.isAllTaken(file.hash), rejectOnAbort(stopped)])
    const result = [
      `${name}: measured ${measured.size} of ${bases.length} bases`,
      `${Math.round((Date.now() - startTime) / 1000)} s`,
    ]
    if (server.refused.length) {
      result.push(`refused ${server.refused.join('; ')}`)
    } else if (!isAllTaken) {
      result.push("couldn't send all of it")
    }
    return result.join(', ')
  } finally {
    await fs.rm(file.path, { force: true })
  }
}

const USAGE = 'usage: measure-mining <number of maps> [--server <origin>]'

function readArgs(): { count: number; origin: string } {
  const { values, positionals } = parseArgs({
    options: { server: { type: 'string', default: 'http://localhost:5555' } },
    allowPositionals: true,
  })
  const count = Number(positionals[0])
  if (positionals.length !== 1 || !Number.isInteger(count) || count < 1) {
    throw new Error(USAGE)
  }
  return { count, origin: values.server }
}

async function main(): Promise<void> {
  const { count, origin } = readArgs()
  const server = new Server(new URL(origin).origin)
  const { username, password } = await askCredentials()
  await server.logIn(username, password)
  const maps = await listMaps(server.query, count)
  console.log(`Going through ${maps.length} maps`)

  const logger = { verbose: () => {}, warning: console.warn, error: () => {} }
  const shared = new SharedMiningRates({ server, logger })
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sb-measure-mining-'))
  const measurer = new MiningMeasurer({
    dbPath: path.join(dir, 'mining-rates.sqlite'),
    cpuThreads: os.availableParallelism(),
    isGameRunning: () => false,
    shared,
    logger,
    createWorker: workerData =>
      new Worker(path.join(__dirname, '../app/mining-rates/worker/mining-worker.ts'), {
        workerData,
        execArgv: ['-r', '@swc-node/register'],
      }),
  })

  const measuring = { server, shared, measurer }
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort(new CannotGoOnError('stopped')))
  let failed = 0
  try {
    for (const [i, map] of maps.entries()) {
      const prefix = `[${i + 1}/${maps.length}]`
      try {
        console.log(`${prefix} ${await measureMap(map, dir, stop.signal, measuring)}`)
      } catch (err) {
        if (err instanceof CannotGoOnError) {
          throw err
        }
        failed += 1
        console.error(`${prefix} ${map.name}: failed, ${(err as Error)?.message ?? err}`)
      }
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
  if (failed) {
    console.error(`${failed} maps failed`)
    process.exitCode = 1
  }
}

// Only run when invoked directly, not when imported by tests
if (typeof require !== 'undefined' && require.main === module) {
  main().catch((err: unknown) => {
    console.error((err as Error)?.message ?? err)
    process.exit(1)
  })
}
