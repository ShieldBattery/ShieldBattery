import { IncomingMessage, ServerResponse } from 'http'
import koaPino from 'koa-pino-logger'
import { LevelWithSilent } from 'pino'
import { BASE_API_PATH } from '../http/http-api'
import { isApprovedCorsPreflight } from '../security/cors'
import { getLoggerOptions, getLoggerTransports } from './logger'

/**
 * Prefixes of requests that carry client code and assets rather than anything the server does.
 *
 * The client is served as hundreds of small modules, so a line each buries everything worth
 * reading, and a browser's network panel shows them better than a log ever will. Only development
 * and test environments see these requests at all: a deployment serves its public assets from a
 * CDN, and reaches the server only for the shell and the API.
 */
const CLIENT_ASSET_PREFIXES = [
  // `server/public`, which is served from the root when the file store is the local filesystem.
  '/fonts/',
  '/images/',
  '/locales/',
  '/scripts/',
  '/videos/',
  // Source served as modules by the dev server, plus the endpoints it answers itself
  // (`/@vite/client`, `/@react-refresh`, `/@fs/`, `/@id/`).
  '/@',
  '/client/',
  '/common/',
  '/node_modules/',
]

function isClientAssetRequest(req: IncomingMessage): boolean {
  const url = req.url ?? ''
  return CLIENT_ASSET_PREFIXES.some(prefix => url.startsWith(prefix))
}

/**
 * Returns whether a request is left out of the log. Besides client assets, that covers the CORS
 * preflights we approve: the app sends one ahead of most API requests, each is immediately followed
 * by the request it asked about, and metrics still count them by method. Preflights from origins
 * we don't allow are rare and worth seeing, so those are still logged.
 */
function isUnloggedRequest(req: IncomingMessage): boolean {
  return isClientAssetRequest(req) || isApprovedCorsPreflight(req)
}

/** Builds a matcher for a whole API path, given as a regex source relative to the API root. */
function apiPath(pattern: string): RegExp {
  return new RegExp(`^${BASE_API_PATH}${pattern}$`)
}

/**
 * The requests that arrive constantly and look the same every time, so that a line for each one
 * that succeeds says nothing. Paths are matched whole, without the query string.
 */
const ROUTINE_REQUESTS: ReadonlyArray<readonly [method: string, path: RegExp]> = [
  // What every client loads as it starts up or reconnects.
  ['GET', /^\/config$/],
  ['GET', apiPath('/chat/joined-channels')],
  ['GET', apiPath('/matchmaking/seasons')],
  ['GET', apiPath('/whispers/sessions')],
  // Loading a matchmaking type's current map pool, which every client does for every type each
  // time it opens the Play screen.
  ['GET', apiPath('/matchmaking-map-pools/[^/]+/current')],
  // Lookups of the maps and users that whatever is on screen refers to.
  ['GET', apiPath('/maps/batch-info')],
  ['GET', apiPath('/users/batch-info')],
  // A client reporting that its user went idle or came back, or has seen a conversation.
  ['PUT', apiPath('/availability/client-idle')],
  ['POST', apiPath('/(chat|whispers)/[^/]+/mark-read')],
  // The relay coordinator's game event deliveries, which arrive many times per game. Results and
  // departures are stored with the game, and the handlers log what goes wrong (rejected results,
  // desyncs) themselves.
  ['POST', /^\/webhooks\/netcode-v2\/game-events$/],
]

function isRoutineRequest(req: IncomingMessage): boolean {
  const path = (req.url ?? '').split('?', 1)[0]
  return ROUTINE_REQUESTS.some(([method, pattern]) => req.method === method && pattern.test(path))
}

/**
 * Returns the level a completed request is logged at. Routine requests are logged only when they
 * fail, since that is the only time one of them differs from the rest. Metrics still count every
 * request.
 */
export function getRequestLogLevel(
  req: IncomingMessage,
  res: ServerResponse,
  err?: Error,
): LevelWithSilent {
  return !err && res.statusCode < 400 && isRoutineRequest(req) ? 'silent' : 'info'
}

export default function logMiddleware() {
  return koaPino(
    {
      ...getLoggerOptions(),
      autoLogging: { ignore: isUnloggedRequest },
      customLogLevel: getRequestLogLevel,
    },
    getLoggerTransports(),
  )
}
