import got from 'got'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
// Load the same env the servers use, so SB_CANONICAL_HOST resolves identically.
import '../server/env'

/**
 * Uploads the sample scenarios committed in `common/sandbox/` to the local development server as
 * official scenarios of `claude-admin`, so the Scenarios tab has something in it.
 *
 * Usage:
 *   pnpm run seed-dev-scenarios
 *
 * Requirements:
 *   - The dev accounts seeded (`pnpm run seed-dev`)
 *   - The Node web server running
 *   - The samples' maps uploaded to the server (a sample whose map isn't there is skipped)
 *
 * Each sample is uploaded under an id derived from its own, not its own: the app saves the samples
 * under their own ids when they're opened, and a scenario belongs to whoever uploads it first, so
 * seeding under the samples' ids would keep everyone else from saving them. Running it again
 * uploads any change to a sample as a new version and changes nothing else.
 */

const BASE_URL = (process.env.SB_CANONICAL_HOST ?? 'http://localhost:5555').replace(/\/$/, '')
const SAMPLES_DIR = path.join(__dirname, '..', 'common', 'sandbox')
const ADMIN = 'claude-admin'
/** The password `pnpm run seed-dev` gives every dev account. */
const SEED_PASSWORD = 'shieldbattery'

/**
 * Seeded ids are name-based UUIDs (version 5) of the sample's own id in this namespace, so they stay
 * the same from run to run.
 */
const SEED_NAMESPACE = '0d5c8e4a-31b7-4f2e-9a61-7c3e5b2d9f84'

function uuidV5(name: string, namespace: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex')
  const hash = createHash('sha1').update(ns).update(name, 'utf8').digest()
  const bytes = hash.subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-')
}

async function request(
  jwt: string | undefined,
  method: string,
  urlPath: string,
  payload: { json?: unknown; form?: Record<string, string>; body?: FormData } = {},
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = { Origin: BASE_URL, Accept: 'application/json' }
  if (jwt) {
    headers.Authorization = `Bearer ${jwt}`
  }
  const res = await got(`${BASE_URL}/api/1${urlPath}`, {
    method: method as 'GET' | 'POST' | 'PUT',
    headers,
    ...payload,
    throwHttpErrors: false,
  })
  let data: any
  try {
    data = res.body ? JSON.parse(res.body) : undefined
  } catch {
    data = res.body
  }
  return { status: res.statusCode, data }
}

async function login(username: string): Promise<string> {
  const { status, data } = await request(undefined, 'POST', '/sessions', {
    json: { username, password: SEED_PASSWORD, remember: true, clientIds: [] },
  })
  if (status !== 200 || !data?.jwt) {
    throw new Error(`Couldn't log in as ${username} (${status}). Run \`pnpm run seed-dev\` first.`)
  }
  return data.jwt
}

async function main(): Promise<void> {
  const jwt = await login(ADMIN)
  const samples = readdirSync(SAMPLES_DIR)
    .filter(f => /^scenario-.*sample\.json$/.test(f))
    .sort()

  const seeded = new Set<string>()
  for (const file of samples) {
    const text = readFileSync(path.join(SAMPLES_DIR, file), 'utf8')
    const sample = JSON.parse(text)
    const id = uuidV5(String(sample.id), SEED_NAMESPACE)
    if (seeded.has(id)) {
      // Another sample (an older format of the same scenario) already seeded this one.
      console.log(`- ${file}: skipped, same scenario as one seeded above`)
      continue
    }

    const form = new FormData()
    form.append(
      'scenario',
      new Blob([JSON.stringify({ ...sample, id })], { type: 'application/json' }),
      `${id}.json`,
    )
    const upload = await request(jwt, 'PUT', `/scenarios/${id}`, { body: form })
    if (upload.status === 403 && upload.data?.code === 'notAuthor') {
      console.log(`- ${file}: skipped, ${id} belongs to another account`)
      continue
    } else if (upload.status === 400 && upload.data?.code === 'mapNotFound') {
      console.log(`- ${file}: skipped, its map (${sample.map?.name}) isn't on this server`)
      continue
    } else if (upload.status !== 200) {
      console.log(`- ${file}: upload failed (${upload.status}): ${JSON.stringify(upload.data)}`)
      continue
    }
    seeded.add(id)

    const official = await request(jwt, 'POST', `/scenarios/${id}/official`, {
      form: { official: 'true' },
    })
    if (official.status !== 200) {
      console.log(`- ${file}: uploaded, but not made official (${official.status})`)
      continue
    }
    const { scenario } = upload.data
    let change = 'same'
    if (upload.data.created) {
      change = 'new'
    } else if (upload.data.newVersion) {
      change = 'new version'
    }
    console.log(`✓ ${file}: “${scenario.name}” ${id} (${change}, official)`)
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
