import { playReplay } from '@shieldbattery/broodling-replay'
import { readFile } from 'node:fs/promises'
import { isMainThread, parentPort } from 'node:worker_threads'
import { getErrorStack } from '../../../common/errors'
import { ReplayPlayerResult } from '../../../common/replays-library'
import { getResultFromLeaves, getResultFromOutcome, readReplayGame } from '../replay-result'
import { ResultRequest, ResultResponse } from './messages'

// Works out who won replays' games for the replay index worker. This has a worker of its own
// because playing a long game blocks its thread for seconds, and so that a game can be abandoned
// partway by ending the worker.

if (isMainThread) {
  throw new Error('result-worker should not be run in the main thread')
}

function getResult(data: Uint8Array, play: boolean): ReplayPlayerResult[] | undefined {
  const game = readReplayGame(data)
  return (
    getResultFromLeaves(game) ?? (play ? getResultFromOutcome(game, playReplay(data)) : undefined)
  )
}

async function handleRequest({ id, path, play }: ResultRequest): Promise<ResultResponse> {
  let data: Uint8Array
  try {
    data = await readFile(path)
  } catch (err) {
    return { id, type: 'unreadable', error: getErrorStack(err) ?? String(err) }
  }

  try {
    const playerResults = getResult(data, play)
    return playerResults ? { id, type: 'result', playerResults } : { id, type: 'needsPlaying' }
  } catch (err) {
    return {
      id,
      type: 'failed',
      error: getErrorStack(err) ?? String(err),
      // The replay parser is a WebAssembly module, whose memory may not be sound after it trapped
      fatal: err instanceof WebAssembly.RuntimeError,
    }
  }
}

parentPort!.on('message', (request: ResultRequest) => {
  handleRequest(request)
    .then(response => parentPort!.postMessage(response))
    .catch(err => {
      // Rethrown outside the promise, which ends the worker and so fails the request
      setImmediate(() => {
        throw err
      })
    })
})
