import createDeferred, { Deferred } from '../../common/async/deferred'
import { TypedIpcMain, TypedIpcSender } from '../../common/ipc'
import {
  LookUpMiningRatesRequest,
  LookUpMiningRatesResponse,
  MiningRatesServerAnswer,
  MiningRatesServerRequest,
  SendMiningRatesRequest,
  SendMiningRatesResponse,
} from '../../common/mining-rates'
import { MiningRatesServer } from './shared-mining-rates'

/**
 * How long the page may take to answer: longer than any request, so that this only passes if the
 * page was reloaded or closed.
 */
const ANSWER_TIMEOUT_MS = 3 * 60 * 1000

/** Has the app's page ask the server, as that is where the user is logged in. */
export class PageMiningRatesServer implements MiningRatesServer {
  private lastId = 0
  private readonly unanswered = new Map<number, Deferred<MiningRatesServerAnswer>>()

  constructor(
    ipcMain: TypedIpcMain,
    private readonly getPage: () => TypedIpcSender,
  ) {
    ipcMain.on('miningRatesAnswer', (_event, id, answer) => {
      this.unanswered.get(id)?.resolve(answer)
    })
  }

  async lookUp(body: LookUpMiningRatesRequest): Promise<LookUpMiningRatesResponse> {
    const answer = await this.ask({ type: 'lookUp', body })
    if (answer.type === 'retry') {
      throw new Error('the server is busy')
    }
    return answer.body as LookUpMiningRatesResponse
  }

  async send(
    body: SendMiningRatesRequest,
  ): Promise<SendMiningRatesResponse | { retryAfterMs: number }> {
    const answer = await this.ask({ type: 'send', body })
    return answer.type === 'retry'
      ? { retryAfterMs: answer.afterMs }
      : (answer.body as SendMiningRatesResponse)
  }

  private async ask(
    request: MiningRatesServerRequest,
  ): Promise<Exclude<MiningRatesServerAnswer, { type: 'failed' }>> {
    this.lastId += 1
    const id = this.lastId
    const answered = createDeferred<MiningRatesServerAnswer>()
    this.unanswered.set(id, answered)
    const timer = setTimeout(
      () => answered.reject(new Error(`the page didn't answer within ${ANSWER_TIMEOUT_MS}ms`)),
      ANSWER_TIMEOUT_MS,
    )
    try {
      this.getPage().send('miningRatesRequest', id, request)
      const answer = await answered
      if (answer.type === 'failed') {
        throw new Error(answer.error)
      }
      return answer
    } finally {
      clearTimeout(timer)
      this.unanswered.delete(id)
    }
  }
}
