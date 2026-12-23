import { ReadonlyDeep } from 'type-fest'
import swallowNonBuiltins from '../../common/async/swallow-non-builtins'
import { getErrorStack } from '../../common/errors'
import { GetGameResponse } from '../../common/games/games'
import { SandboxPracticeRequest, TypedIpcRenderer } from '../../common/ipc'
import { MapInfoJson, SbMapId } from '../../common/maps'
import { SandboxScenario } from '../../common/sandbox/scenario'
import { apiUrl } from '../../common/urls'
import { dispatch } from '../dispatch-registry'
import { graphql } from '../gql'
import i18n from '../i18n/i18next'
import logger from '../logging/logger'
import { getMapInfo, uploadMapFile } from '../maps/action-creators'
import { UploadedMap } from '../maps/actions'
import { fetchJson } from '../network/fetch'
import { createGraphqlClient } from '../network/graphql-client'
import { getServerConfig } from '../server-config-storage'
import { externalShowSnackbar } from '../snackbars/snackbar-controller-registry'
import { startSandboxGame } from './action-creators'
import { practiceName, replayName } from './practice-name'

const ipcRenderer = new TypedIpcRenderer()

// Registered once for the life of the page rather than per mount: listeners cross the preload's
// context bridge as fresh proxies, so `removeListener` can never find one to remove. A hot reload
// runs this module again, so the listener it replaces goes by channel (nothing else listens on it);
// otherwise one request would launch a game per run, each quitting the one before.
import.meta.hot?.dispose(() => {
  ipcRenderer.removeAllListeners('activeGameSandboxPractice')
})
ipcRenderer.on('activeGameSandboxPractice', (_event, request) => {
  launchPractice(request).catch(swallowNonBuiltins)
})

/**
 * Launches the sandbox game a game asked to practice in: the scenario it took from the replay it
 * plays, on the map the replay's game was played on, or the scenario of the sandbox game it is with
 * its sides swapped. The game asking is told if the map can't be found; once the sandbox game is
 * launching, it replaces the game that asked.
 */
async function launchPractice(request: SandboxPracticeRequest) {
  let map: ReadonlyDeep<MapInfoJson> | undefined = request.map
  let replay = ''
  let creditGameId = request.creditGameId
  if (!map && request.replayPath) {
    try {
      const metadata = await ipcRenderer.invoke('replayParseMetadata', request.replayPath)
      const players = (metadata?.players ?? [])
        .filter(p => !p.isEmpty && !p.isObserver)
        .map(p => p.name)
      replay = replayName(request.replayPath, players)
      creditGameId = metadata?.shieldBatteryData?.gameId
      map = creditGameId ? await replayMap(creditGameId) : await localReplayMap(request.replayPath)
    } catch (err) {
      logger.error(`Couldn't find the map of ${request.replayPath}: ${getErrorStack(err)}`)
    }
  }
  if (!map) {
    await ipcRenderer.invoke('activeGameSandboxPracticeFailed', request.gameId, 'mapNotFound')
    return
  }

  const scenario = completeScenario(request, map, replay)
  if (request.replayPath) {
    // A launch replaces a replay by itself only where replays aren't kept alongside other games.
    await ipcRenderer.invoke('activeGameClearConfig', request.gameId)
  }
  dispatch(
    startSandboxGame(
      map,
      {
        rules: 'scenario',
        scenario,
        play: true,
        tryAtOnce: true,
        unsaved: true,
        creditGameId,
        cheats: [],
      },
      {
        onSuccess: () => {},
        onError: err => {
          logger.error(`Couldn't open the sandbox game to practice in: ${getErrorStack(err)}`)
          externalShowSnackbar(
            i18n.t('sandbox.practice.notOpened', "The practice game couldn't be opened."),
          )
        },
      },
    ),
  )
}

/** The map of the ShieldBattery game `gameId`, as the server has it. */
async function replayMap(
  gameId: string | undefined,
): Promise<ReadonlyDeep<MapInfoJson> | undefined> {
  if (!gameId) {
    return undefined
  }
  const response = await fetchJson<GetGameResponse>(apiUrl`games/${gameId}`)
  return response.map
}

const KnownMapQuery = graphql(/* GraphQL */ `
  query PracticeKnownMap($hashes: [String!]!) {
    mapsByHash(hashes: $hashes) {
      id
    }
  }
`)

/**
 * The map of a replay played elsewhere than on ShieldBattery, which names no game to find it from:
 * the map file in the user's map folders that the replay's map is (see `localMapsFindReplayMap`),
 * as the server has it, or uploaded to the user's maps where the server hasn't, as a map file
 * picked for a lobby is.
 */
async function localReplayMap(replayPath: string): Promise<ReadonlyDeep<MapInfoJson> | undefined> {
  const file = await ipcRenderer.invoke('localMapsFindReplayMap', replayPath)
  if (!file) {
    return undefined
  }
  const client = createGraphqlClient(getServerConfig(), undefined)
  const known = await client
    .query(KnownMapQuery, { hashes: [file.hash] }, { requestPolicy: 'network-only' })
    .toPromise()
  const knownId = known.data?.mapsByHash[0]?.id as SbMapId | undefined
  if (knownId) {
    await new Promise<void>((resolve, reject) =>
      dispatch(getMapInfo(knownId, { onSuccess: resolve, onError: reject })),
    )
    return new Promise(resolve =>
      dispatch((_, getState) => resolve(getState().maps.byId.get(knownId))),
    )
  }
  const bytes = await ipcRenderer.invoke('fsReadFile', file.path)
  if (!bytes) {
    return undefined
  }
  const fileName = file.path.split(/[\\/]/).pop() ?? 'map.scx'
  const uploaded = await new Promise<UploadedMap>((resolve, reject) =>
    dispatch(uploadMapFile(new File([bytes], fileName), { onSuccess: resolve, onError: reject })),
  )
  return uploaded.map
}

/**
 * The scenario of `request` with what the game that took it couldn't know filled in: an id and a
 * name for one taken from the replay called `replay`, its map's hash, and when it was made.
 */
function completeScenario(
  request: SandboxPracticeRequest,
  map: ReadonlyDeep<MapInfoJson>,
  replay: string,
): SandboxScenario {
  // Checked against the format as the game launches.
  const scenario = { ...(request.scenario as SandboxScenario) }
  const now = new Date().toISOString()
  scenario.id ||= crypto.randomUUID()
  scenario.createdAt ||= now
  scenario.updatedAt ||= now
  scenario.map = { ...scenario.map, hash: scenario.map?.hash || map.hash }
  if (!scenario.name) {
    scenario.name = practiceName(map.name, scenario.fromReplay?.frame ?? 0, replay)
  }
  return scenario
}
