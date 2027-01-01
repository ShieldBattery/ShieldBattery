import path from 'node:path'
import { Worker } from 'node:worker_threads'
import createDeferred, { Deferred } from '../../../common/async/deferred'
import { ResultReader } from '../result-scheduler'
import { ResultRequest, ResultResponse } from './messages'

/**
 * How long one replay may take before it's given up on. A game of half an hour plays in a few
 * seconds, so this only ends ones that are stuck, even on a slow computer.
 */
const RESULT_TIMEOUT_MS = 3 * 60 * 1000

/**
 * A `ResultReader` backed by a `result-worker`, which starts on first use. Takes one request at a
 * time.
 */
export class WorkerResultReader implements ResultReader {
  private worker: Worker | undefined
  private nextId = 0
  private pending: { id: number; deferred: Deferred<ResultResponse> } | undefined

  async read(replayPath: string, play: boolean): Promise<ResultResponse> {
    const worker = this.ensureWorker()
    const id = this.nextId++
    const deferred = createDeferred<ResultResponse>()
    this.pending = { id, deferred }
    worker.postMessage({ id, path: replayPath, play } satisfies ResultRequest)

    const timer = setTimeout(() => {
      deferred.resolve({
        id,
        type: 'failed',
        error: `no result within ${RESULT_TIMEOUT_MS}ms`,
        fatal: true,
      })
    }, RESULT_TIMEOUT_MS)
    try {
      const response = await deferred
      if (response.type === 'failed' && response.fatal) {
        this.close()
      }
      return response
    } finally {
      clearTimeout(timer)
    }
  }

  close(): void {
    const worker = this.worker
    this.worker = undefined
    this.pending?.deferred.reject(new Error('replay result worker was closed'))
    this.pending = undefined
    worker?.terminate().catch(() => {})
  }

  private ensureWorker(): Worker {
    if (this.worker) {
      return this.worker
    }
    // Its own entry in the same build output as the index worker that loads this module.
    const worker = new Worker(path.join(__dirname, 'result-worker.js'), {
      name: 'replay-result-worker',
    })
    let error = new Error('replay result worker exited before responding')
    worker
      .on('message', (response: ResultResponse) => {
        if (this.pending?.id === response.id) {
          this.pending.deferred.resolve(response)
        }
      })
      .on('error', err => {
        // `exit` fires after this. Without a listener the error would be thrown in this thread and
        // take the index worker down too.
        error = err instanceof Error ? err : new Error(String(err))
      })
      .on('exit', () => {
        // `close` has already dealt with the request of a worker it ended
        if (this.worker === worker) {
          this.worker = undefined
          this.pending?.deferred.reject(error)
          this.pending = undefined
        }
      })
    this.worker = worker
    return worker
  }
}
