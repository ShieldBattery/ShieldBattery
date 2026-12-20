import { TypedIpcRenderer } from '../../common/ipc'
import { ScenarioCacheResult } from '../../common/sandbox/local-scenarios'
import { SandboxScenario } from '../../common/sandbox/scenario'
import {
  GetScenarioContentResponse,
  GetScenarioResponse,
  SbScenarioId,
} from '../../common/sandbox/scenario-api'
import { apiUrl } from '../../common/urls'
import { fetchJson } from '../network/fetch'

const ipcRenderer = new TypedIpcRenderer()

/** A scenario from the server, written to this computer and read back to launch a game from. */
export interface CachedServerScenario {
  /** The scenario as the file on this computer has it, which is what a game is launched from. */
  scenario: SandboxScenario
  /** The server's view of the scenario, with its map. */
  meta: GetScenarioResponse
  /** The server's version of the content fetched. */
  version: number
  /**
   * `keptLocal` where the file on this computer holds its author's changes that the server doesn't
   * have yet: `scenario` is that file, and its changes are uploaded by the sync.
   */
  cached: ScenarioCacheResult
}

/**
 * Fetches the scenario `id` from the server (the version the logged in account plays), writes it to
 * the app's scenarios folder as a cache, and reads it back from there: launch a game from the
 * result's `scenario`, on the result's `meta.map`, so attempts at it are kept and sent and the
 * game's saves follow the scenario's ownership. Only in the app.
 */
export async function cacheServerScenario(
  id: SbScenarioId,
  signal?: AbortSignal,
): Promise<CachedServerScenario> {
  const [meta, content] = await Promise.all([
    fetchJson<GetScenarioResponse>(apiUrl`scenarios/${id}`, { signal }),
    fetchJson<GetScenarioContentResponse>(apiUrl`scenarios/${id}/content`, { signal }),
  ])
  const cached = await ipcRenderer.invoke(
    'sandboxScenarioCache',
    content.scenario,
    {
      authorId: meta.scenario.authorId,
      version: content.version,
      challengeHash: content.challengeHash,
      ...(meta.scenario.fromGameId ? { fromGameId: meta.scenario.fromGameId } : {}),
    },
    {},
  )
  if (!cached) {
    throw new Error('Scenarios can only be opened in the app')
  }
  const read = await ipcRenderer.invoke('sandboxScenarioRead', content.scenario.id)
  if (!read?.ok) {
    throw new Error(`The scenario couldn't be read back: ${read?.reason ?? 'not in the app'}`)
  }
  return { scenario: read.scenario, meta, version: content.version, cached }
}
