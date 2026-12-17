import { ONE_TIME_SUPPORTER_DAYS, SupportPaymentStatus } from '../../../common/support/support'
import { SbUserId } from '../../../common/users/sb-user-id'
import { DbClient } from '../db'
import log from '../logging/logger'
import { isAccountDeleted } from '../users/account-deletion-models'
import { lockUserSupporterUntil, setUserSupporterUntil } from '../users/user-model'
import { CacheBehavior, UserService } from '../users/user-service'
import { findSupporterInputs, SupporterInputs, SupporterSubscriptionInput } from './support-models'

const ONE_TIME_SUPPORTER_MS = ONE_TIME_SUPPORTER_DAYS * 24 * 60 * 60 * 1000

/** Payment statuses that still count as support. A fully refunded or disputed payment doesn't. */
const COUNTED_PAYMENT_STATUSES: ReadonlySet<SupportPaymentStatus> = new Set<SupportPaymentStatus>([
  'paid',
  'partiallyRefunded',
])

/** Whether a payment with `status` still counts as support: it wasn't fully refunded or disputed. */
export function paymentCountsAsSupport(status: SupportPaymentStatus): boolean {
  return COUNTED_PAYMENT_STATUSES.has(status)
}

/**
 * Whether a subscription currently counts as paid monthly support: Stripe has it as `active` and
 * its most recent payment still counts. A subscription set to cancel at its period end stays
 * `active` until then. One with a failed payment (`past_due`) or that has ended doesn't count.
 */
export function subscriptionCountsAsSupport(subscription: SupporterSubscriptionInput): boolean {
  return (
    subscription.stripeStatus === 'active' &&
    subscription.currentPeriodEnd !== undefined &&
    subscription.latestPaymentStatus !== undefined &&
    paymentCountsAsSupport(subscription.latestPaymentStatus)
  )
}

/**
 * Returns when a user's Supporter badge runs out, given all their subscriptions and one-time
 * payments, or `undefined` if nothing they paid gives them one. The result may be in the past.
 *
 * It's the later of:
 * - the end of the current period of each subscription that counts as paid monthly support (see
 *   `subscriptionCountsAsSupport`).
 * - `ONE_TIME_SUPPORTER_DAYS` after the user's latest one-time payment that still counts. Earlier
 *   one-time payments don't add to it.
 */
export function computeSupporterUntil({
  subscriptions,
  oneTimePayments,
}: SupporterInputs): Date | undefined {
  let untilMs: number | undefined

  for (const subscription of subscriptions) {
    if (subscriptionCountsAsSupport(subscription)) {
      untilMs = Math.max(untilMs ?? -Infinity, Number(subscription.currentPeriodEnd))
    }
  }

  let latestOneTimeMs: number | undefined
  for (const payment of oneTimePayments) {
    if (paymentCountsAsSupport(payment.status)) {
      latestOneTimeMs = Math.max(latestOneTimeMs ?? -Infinity, Number(payment.paidAt))
    }
  }
  if (latestOneTimeMs !== undefined) {
    untilMs = Math.max(untilMs ?? -Infinity, latestOneTimeMs + ONE_TIME_SUPPORTER_MS)
  }

  return untilMs !== undefined ? new Date(untilMs) : undefined
}

/**
 * Works out when the user's Supporter badge runs out from what's stored in the support tables, and
 * stores it on the user. Must run in the transaction that changed those tables for the user, after
 * the change. Returns whether the stored value changed, in which case the user's cached info should
 * be refreshed (with `refreshCachedSupporter`) once the transaction commits.
 *
 * This locks the user's row until the transaction ends, so nothing slow (such as a call to Stripe)
 * may happen after it in the same transaction.
 */
export async function updateSupporterUntil(userId: SbUserId, client: DbClient): Promise<boolean> {
  // Two transactions that change the same user's payments at once (e.g. Stripe delivering a refund
  // and a renewal together) would otherwise each read the support tables without the other's
  // uncommitted change, and whichever stored its result last would drop the other's change. Taking
  // the user's row lock first makes the second one wait for the first to commit, and since
  // transactions run READ COMMITTED, the reads below then see what the first one committed.
  //
  // Each transaction already holds a FOR KEY SHARE lock on this row from inserting a payment or
  // subscription that references the user. The lock taken here doesn't conflict with that one,
  // whereas FOR UPDATE would, and two such transactions would deadlock waiting on each other.
  const locked = await lockUserSupporterUntil(userId, client)
  if (!locked) {
    return false
  }

  // An account deleted for good never shows the badge, whatever it paid: its row stays for the
  // games and messages that reference it, but nobody uses it anymore. Stripe events can still arrive
  // for it afterwards (e.g. its subscription being canceled as part of cleaning it up, or a refund),
  // and those must not put a date back.
  const supporterUntil = (await isAccountDeleted(userId, client))
    ? undefined
    : computeSupporterUntil(await findSupporterInputs(userId, client))
  if (supporterUntil?.getTime() === locked.supporterUntil?.getTime()) {
    return false
  }

  await setUserSupporterUntil(userId, supporterUntil, client)
  return true
}

/**
 * Reloads the user's cached info so it reflects their new supporter status. The status is already
 * stored, and the cached info expires on its own before long, so a failure is only logged.
 */
export async function refreshCachedSupporter(
  userService: UserService,
  userId: SbUserId,
): Promise<void> {
  try {
    await userService.getSelfUserInfo(userId, CacheBehavior.ForceRefresh)
  } catch (err) {
    log.error({ err, userId }, "failed to refresh a user's cached info after their support changed")
  }
}
