import { singleton } from 'tsyringe'
import {
  AdminCreateFundingGoalRequest,
  AdminFundingGoalJson,
  AdminUpdateFundingGoalRequest,
  FUNDING_GOALS_PATH,
  FundingGoalErrorCode,
  FundingGoalJson,
  FundingGoalsEvent,
  GetFundingGoalsResponse,
} from '../../../common/support/funding-goals'
import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import transact from '../db/transaction'
import { CodedError } from '../errors/coded-error'
import log from '../logging/logger'
import { Clock } from '../time/clock'
import { UserSocketsManager } from '../websockets/socket-groups'
import { TypedPublisher } from '../websockets/typed-publisher'
import {
  deleteFundingGoal,
  findAllFundingGoals,
  findFundingGoal,
  findFundingGoalsEndingAfter,
  FundingGoal,
  insertFundingGoal,
  isFundingGoalOverlapError,
  updateFundingGoal,
} from './funding-goal-models'
import {
  canDeleteFundingGoal,
  computeDatedGoalTotals,
  computeMonthlyGoalTotals,
  ENDED_FUNDING_GOAL_SHOWN_MS,
  FundingGoalTotals,
  isRunningAt,
  selectVisibleFundingGoals,
  visibleFundingGoalsValidUntil,
} from './funding-goal-rules'
import {
  findActiveMonthlyGoalSubscriptions,
  findFundingGoalPaymentGroups,
  hasFundingGoalPayments,
} from './support-models'

export class FundingGoalServiceError extends CodedError<FundingGoalErrorCode> {}

function notFoundError() {
  return new FundingGoalServiceError(FundingGoalErrorCode.NotFound, 'Funding goal not found')
}

function overlapError() {
  return new FundingGoalServiceError(
    FundingGoalErrorCode.Overlap,
    'Another goal of this kind runs during that time',
  )
}

function toFundingGoalJson(
  goal: FundingGoal,
  totals: FundingGoalTotals,
  now: Date,
): FundingGoalJson {
  return {
    id: goal.id,
    kind: goal.kind,
    title: goal.title,
    description: goal.description,
    targetCents: goal.targetCents,
    startsAt: Number(goal.startsAt),
    endsAt: goal.endsAt ? Number(goal.endsAt) : undefined,
    raisedCents: totals.raisedCents,
    contributions: totals.contributions,
    ended: goal.endsAt !== undefined && Number(goal.endsAt) <= Number(now),
  }
}

/** How much a goal has raised, and whether it can be deleted. */
interface FundingGoalSummary {
  totals: FundingGoalTotals
  canDelete: boolean
}

function toAdminFundingGoalJson(
  goal: FundingGoal,
  summary: FundingGoalSummary,
  now: Date,
): AdminFundingGoalJson {
  return { ...toFundingGoalJson(goal, summary.totals, now), canDelete: summary.canDelete }
}

/**
 * Works out how much each of `goals` has raised and whether it can be deleted. Dated goals are
 * added up together in one query, and the monthly total (the same for every monthly goal) is only
 * read if a monthly goal is given.
 */
async function computeSummaries(
  goals: ReadonlyArray<FundingGoal>,
  client?: DbClient,
): Promise<Map<string, FundingGoalSummary>> {
  const datedIds = goals.filter(g => g.kind === 'dated').map(g => g.id)
  const hasMonthly = goals.some(g => g.kind === 'monthly')

  const [paymentGroups, monthlySubscriptions] = await Promise.all([
    findFundingGoalPaymentGroups(datedIds, client),
    hasMonthly ? findActiveMonthlyGoalSubscriptions(client) : Promise.resolve([]),
  ])
  const monthlyTotals = computeMonthlyGoalTotals(monthlySubscriptions)

  const summaries = new Map<string, FundingGoalSummary>()
  for (const goal of goals) {
    const goalGroups = paymentGroups.filter(group => group.fundingGoalId === goal.id)
    summaries.set(goal.id, {
      totals: goal.kind === 'monthly' ? monthlyTotals : computeDatedGoalTotals(goalGroups),
      canDelete: canDeleteFundingGoal(goal, goalGroups),
    })
  }
  return summaries
}

async function toAdminJsonWithSummary(goal: FundingGoal, now: Date): Promise<AdminFundingGoalJson> {
  const summaries = await computeSummaries([goal])
  return toAdminFundingGoalJson(goal, summaries.get(goal.id)!, now)
}

/** Turns the 'now or earlier' a start time means for a goal that hasn't started into now. */
function startTimeFrom(startsAt: number, now: Date): Date {
  return new Date(Math.max(startsAt, Number(now)))
}

function validateEndTime(startsAt: Date, endsAt: Date | undefined, now: Date) {
  if (
    endsAt !== undefined &&
    (Number(endsAt) <= Number(startsAt) || Number(endsAt) <= Number(now))
  ) {
    throw new FundingGoalServiceError(
      FundingGoalErrorCode.InvalidEndTime,
      'The end time must be in the future and after the start time',
    )
  }
}

/** Works out the goals a visitor to the Support page sees at `now`, with how much each has raised. */
async function computeVisibleGoals(now: Date): Promise<GetFundingGoalsResponse> {
  const candidates = await findFundingGoalsEndingAfter(
    new Date(Number(now) - ENDED_FUNDING_GOAL_SHOWN_MS),
  )
  const { dated, monthly, nextStartAt } = selectVisibleFundingGoals(candidates, now)
  const shown = [dated, monthly].filter(g => g !== undefined)
  const summaries = await computeSummaries(shown)

  return {
    dated: dated ? toFundingGoalJson(dated, summaries.get(dated.id)!.totals, now) : undefined,
    monthly: monthly
      ? toFundingGoalJson(monthly, summaries.get(monthly.id)!.totals, now)
      : undefined,
    nextStartAt: nextStartAt ? Number(nextStartAt) : undefined,
  }
}

interface VisibleGoalsSnapshot {
  goals: Promise<GetFundingGoalsResponse>
  /**
   * Until when the goals can be reused, in epoch milliseconds (see
   * `visibleFundingGoalsValidUntil`). Unset while they're still being computed.
   */
  validUntil?: number
}

/**
 * Runs funding goals: staff create and change them, and everyone can see the ones that are running
 * and follow how much they've raised.
 *
 * Every user is subscribed to the visible goals when they connect, and gets them again whenever
 * they change.
 */
@singleton()
export class FundingGoalService {
  /**
   * The visible goals from the most recently started computation. Every connecting user and every
   * visitor to the Support page reads them, so they're shared until they may have changed.
   */
  private visibleGoals: VisibleGoalsSnapshot | undefined
  /** How many calls to `publishVisibleGoals` have started. Numbers each call in start order. */
  private publishesStarted = 0
  /** The number of the call whose goals were published last, or 0 if none has published. */
  private lastPublished = 0

  constructor(
    private publisher: TypedPublisher<FundingGoalsEvent>,
    userSocketsManager: UserSocketsManager,
    private clock: Clock,
  ) {
    userSocketsManager.on('newUser', userSockets => {
      userSockets.subscribe<FundingGoalsEvent>(FUNDING_GOALS_PATH, async () => {
        try {
          return { type: 'update', ...(await this.getVisibleGoals()) }
        } catch (err) {
          log.error({ err }, 'failed to load funding goals for a connecting user')
          // Sending nothing leaves the client to load the goals itself when it shows them
          return undefined
        }
      })
    })
  }

  /**
   * Returns the goals a visitor to the Support page sees, with how much each has raised. These may
   * be shared with other callers, and reflect every change that was published.
   */
  getVisibleGoals(): Promise<GetFundingGoalsResponse> {
    const snapshot = this.visibleGoals
    if (snapshot && (snapshot.validUntil === undefined || this.clock.now() < snapshot.validUntil)) {
      return snapshot.goals
    }
    return this.refreshVisibleGoals()
  }

  /**
   * Sends the goals visitors see to every connected user. Call this after a change to goals or to
   * what they've raised has committed. A failure is only logged: the change itself already
   * happened, and clients see it the next time they load the goals.
   *
   * Overlapping calls compute the goals concurrently and can finish in any order, so the goals a
   * call computed are only sent if no call that started after it has sent its own. What clients
   * are left with is always from the latest-started call whose computation succeeded, so it
   * includes everything committed before that call started.
   */
  async publishVisibleGoals(): Promise<void> {
    const callNumber = ++this.publishesStarted
    try {
      const goals = await this.refreshVisibleGoals()
      if (callNumber < this.lastPublished) {
        return
      }
      this.lastPublished = callNumber
      this.publisher.publish(FUNDING_GOALS_PATH, { type: 'update', ...goals })
    } catch (err) {
      log.error({ err }, 'failed to publish funding goals')
    }
  }

  /**
   * Computes the visible goals and makes them the ones `getVisibleGoals` returns, even before they
   * finish. A computation that fails isn't kept.
   */
  private refreshVisibleGoals(): Promise<GetFundingGoalsResponse> {
    const now = this.clock.now()
    const snapshot: VisibleGoalsSnapshot = { goals: computeVisibleGoals(new Date(now)) }
    this.visibleGoals = snapshot
    snapshot.goals.then(
      goals => {
        snapshot.validUntil = visibleFundingGoalsValidUntil(goals, now)
      },
      () => {
        if (this.visibleGoals === snapshot) {
          this.visibleGoals = undefined
        }
      },
    )
    return snapshot.goals
  }

  /**
   * Returns every goal, newest start first, with how much each has raised and whether it can be
   * deleted.
   */
  async getAllGoals(): Promise<AdminFundingGoalJson[]> {
    const now = new Date(this.clock.now())
    const goals = await findAllFundingGoals()
    const summaries = await computeSummaries(goals)
    return goals.map(goal => toAdminFundingGoalJson(goal, summaries.get(goal.id)!, now))
  }

  /** Starts a goal, or schedules it when `startsAt` is in the future. */
  async createGoal(
    createdBy: SbUserId,
    request: AdminCreateFundingGoalRequest,
  ): Promise<AdminFundingGoalJson> {
    const now = new Date(this.clock.now())
    const startsAt = startTimeFrom(request.startsAt, now)
    const endsAt = request.endsAt !== undefined ? new Date(request.endsAt) : undefined
    validateEndTime(startsAt, endsAt, now)

    let goal: FundingGoal
    try {
      goal = await insertFundingGoal({
        kind: request.kind,
        title: request.title,
        description: request.description,
        targetCents: request.targetCents,
        startsAt,
        endsAt,
        createdBy,
      })
    } catch (err) {
      throw isFundingGoalOverlapError(err) ? overlapError() : err
    }

    await this.publishVisibleGoals()
    return await toAdminJsonWithSummary(goal, now)
  }

  /**
   * Replaces a goal's details. An ended goal can't change, and a running goal keeps its start time.
   */
  async updateGoal(
    id: string,
    request: AdminUpdateFundingGoalRequest,
  ): Promise<AdminFundingGoalJson> {
    const now = new Date(this.clock.now())
    const updated = await this.changeGoal(id, async (goal, client) => {
      if (goal.endsAt !== undefined && Number(goal.endsAt) <= Number(now)) {
        throw new FundingGoalServiceError(FundingGoalErrorCode.Ended, 'The goal has ended')
      }

      let startsAt: Date
      if (Number(goal.startsAt) <= Number(now)) {
        if (request.startsAt !== Number(goal.startsAt)) {
          throw new FundingGoalServiceError(
            FundingGoalErrorCode.AlreadyStarted,
            "The goal has started, so its start time can't change",
          )
        }
        startsAt = goal.startsAt
      } else {
        startsAt = startTimeFrom(request.startsAt, now)
      }
      if (goal.kind === 'monthly' && request.targetCents === undefined) {
        throw new FundingGoalServiceError(
          FundingGoalErrorCode.TargetRequired,
          'A monthly goal needs a target',
        )
      }
      const endsAt = request.endsAt !== undefined ? new Date(request.endsAt) : undefined
      validateEndTime(startsAt, endsAt, now)

      return await updateFundingGoal(
        id,
        {
          title: request.title,
          description: request.description,
          targetCents: request.targetCents,
          startsAt,
          endsAt,
        },
        client,
      )
    })

    await this.publishVisibleGoals()
    return await toAdminJsonWithSummary(updated, now)
  }

  /** Ends a running goal now. Nothing is refunded; a dated goal shows its final total for a while. */
  async endGoal(id: string): Promise<AdminFundingGoalJson> {
    const now = new Date(this.clock.now())
    const updated = await this.changeGoal(id, async (goal, client) => {
      if (Number(goal.startsAt) > Number(now)) {
        throw new FundingGoalServiceError(
          FundingGoalErrorCode.NotStarted,
          "The goal hasn't started, delete it instead",
        )
      }
      if (!isRunningAt(goal, now)) {
        throw new FundingGoalServiceError(FundingGoalErrorCode.Ended, 'The goal has ended')
      }

      return await updateFundingGoal(
        id,
        {
          title: goal.title,
          description: goal.description,
          targetCents: goal.targetCents,
          startsAt: goal.startsAt,
          endsAt: now,
        },
        client,
      )
    })

    await this.publishVisibleGoals()
    return await toAdminJsonWithSummary(updated, now)
  }

  /**
   * Deletes a goal that no payment references, whatever state it's in. A running or recently ended
   * goal disappears from the Support page right away.
   */
  async deleteGoal(id: string): Promise<void> {
    await transact(async client => {
      // The row lock makes a concurrent insert of a payment referencing the goal wait (its foreign
      // key check needs a key-share lock on the row), so the check and the delete can't interleave
      // with one. That insert then fails on the foreign key and the webhook's transaction rolls
      // back; Stripe's redelivery records the payment as ordinary support, since the goal is gone.
      const goal = await findFundingGoal(id, client, { forUpdate: true })
      if (!goal) {
        throw notFoundError()
      }
      if (await hasFundingGoalPayments(id, client)) {
        throw new FundingGoalServiceError(
          FundingGoalErrorCode.HasPayments,
          "Payments were made toward the goal, so it can't be deleted",
        )
      }
      await deleteFundingGoal(id, client)
    })

    await this.publishVisibleGoals()
  }

  /**
   * Locks a goal and runs `change` on it in a transaction, so checks of the goal's state and the
   * write that depends on them can't interleave with another change to it.
   */
  private async changeGoal(
    id: string,
    change: (goal: FundingGoal, client: DbClient) => Promise<FundingGoal | undefined>,
  ): Promise<FundingGoal> {
    try {
      return await transact(async client => {
        const goal = await findFundingGoal(id, client, { forUpdate: true })
        if (!goal) {
          throw notFoundError()
        }
        const updated = await change(goal, client)
        if (!updated) {
          throw notFoundError()
        }
        return updated
      })
    } catch (err) {
      throw isFundingGoalOverlapError(err) ? overlapError() : err
    }
  }
}
