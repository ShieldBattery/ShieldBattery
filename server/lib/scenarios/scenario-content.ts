import { createHash } from 'crypto'
import { promisify } from 'util'
import { gunzip, gzip } from 'zlib'
import { SandboxScenario } from '../../../common/sandbox/scenario'
import { deleteFile, readFile, writeFile } from '../files'
import logger from '../logging/logger'
import { isScenarioContentReferenced } from './scenario-models'

const gzipAsync = promisify(gzip)
const gunzipAsync = promisify(gunzip)

/** A scenario's content as it is stored: its JSON, and the sha256 of that, which names its file. */
export interface ScenarioContent {
  json: string
  /** The sha256 of `json`, in hex. */
  hash: string
  /** The size of `json` in bytes. */
  size: number
}

/** The file store path of the content whose hash is `hash`. */
export function scenarioContentPath(hash: string): string {
  return `scenarios/${hash}.json.gz`
}

export function toScenarioContent(scenario: SandboxScenario): ScenarioContent {
  const json = JSON.stringify(scenario)
  const bytes = Buffer.from(json, 'utf8')
  return { json, hash: createHash('sha256').update(bytes).digest('hex'), size: bytes.length }
}

/** Writes `content` to the file store, gzipped. Writing the same content again changes nothing. */
export async function storeScenarioContent(content: ScenarioContent): Promise<void> {
  const compressed = await gzipAsync(Buffer.from(content.json, 'utf8'))
  await writeFile(scenarioContentPath(content.hash), compressed, {
    acl: 'private',
    type: 'application/gzip',
  })
}

/** Reads the JSON of the content whose hash is `hash` from the file store. */
export async function readScenarioContent(hash: string): Promise<string> {
  const compressed = await readFile(scenarioContentPath(hash))
  return (await gunzipAsync(compressed)).toString('utf8')
}

/**
 * Deletes the stored content whose hash is `hash` if no version of any scenario has it any more.
 * Failures are logged rather than thrown, since the content left behind does no harm.
 */
export async function deleteScenarioContentIfUnused(hash: string): Promise<void> {
  try {
    if (!(await isScenarioContentReferenced(hash))) {
      await deleteFile(scenarioContentPath(hash))
    }
  } catch (err) {
    logger.error({ err, hash }, 'failed to delete unused scenario content')
  }
}
