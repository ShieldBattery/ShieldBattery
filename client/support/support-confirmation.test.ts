import { describe, expect, test } from 'vitest'
import { GetSupportStatusResponse, SupportPaymentJson } from '../../common/support/support'
import { estimateNextMonthlyPayment, findConfirmedSupport } from './support-confirmation'

function payment(id: string, overrides: Partial<SupportPaymentJson> = {}): SupportPaymentJson {
  return {
    id,
    kind: 'oneTime',
    amountCents: 1000,
    currency: 'usd',
    status: 'paid',
    refundedCents: 0,
    paidAt: 1000,
    ...overrides,
  }
}

function status(overrides: Partial<GetSupportStatusResponse> = {}): GetSupportStatusResponse {
  return { enabled: true, publishableKey: 'pk_test', payments: [], ...overrides }
}

describe('findConfirmedSupport', () => {
  test('finds a new one-time payment', () => {
    const pending = {
      expected: { kind: 'oneTime' as const, amountCents: 2500, knownPaymentIds: ['a'] },
      sinceMs: 5000,
    }
    expect(findConfirmedSupport(status({ payments: [payment('a')] }), pending)).toBeUndefined()
    expect(
      findConfirmedSupport(
        status({ payments: [payment('b', { amountCents: 2500 }), payment('a')] }),
        pending,
      ),
    ).toEqual({ kind: 'oneTime', amountCents: 2500 })
  })

  test('carries the funding goal the server recorded a one-time payment toward', () => {
    const pending = {
      expected: { kind: 'oneTime' as const, amountCents: 2500, knownPaymentIds: [] },
      sinceMs: 5000,
    }
    expect(
      findConfirmedSupport(
        status({ payments: [payment('b', { amountCents: 2500, fundingGoalId: 'goal-1' })] }),
        pending,
      ),
    ).toEqual({ kind: 'oneTime', amountCents: 2500, fundingGoalId: 'goal-1' })
    // Recorded without the goal its checkout was made toward
    expect(
      findConfirmedSupport(status({ payments: [payment('b', { amountCents: 2500 })] }), pending)
        ?.fundingGoalId,
    ).toBeUndefined()
  })

  test('ignores new payments of the other kind', () => {
    const pending = {
      expected: { kind: 'oneTime' as const, amountCents: 2500, knownPaymentIds: [] },
      sinceMs: 5000,
    }
    expect(
      findConfirmedSupport(status({ payments: [payment('b', { kind: 'monthly' })] }), pending),
    ).toBeUndefined()
  })

  test('finds a new subscription before its first payment is recorded', () => {
    const pending = {
      expected: { kind: 'monthly' as const, amountCents: 1500, knownPaymentIds: [] },
      sinceMs: 5000,
    }
    expect(findConfirmedSupport(status(), pending)).toBeUndefined()
    expect(
      findConfirmedSupport(
        status({
          subscription: {
            amountCents: 1500,
            currency: 'usd',
            status: 'active',
            currentPeriodEnd: 99_000,
            cancelAtPeriodEnd: false,
            startedAt: 5000,
            paidMonths: 1,
          },
        }),
        pending,
      ),
    ).toEqual({ kind: 'monthly', amountCents: 1500, nextPaymentAt: 99_000 })
  })

  test('without an expectation, finds a payment made since the given time', () => {
    const pending = { sinceMs: 5000 }
    expect(
      findConfirmedSupport(status({ payments: [payment('a', { paidAt: 4000 })] }), pending),
    ).toBeUndefined()
    expect(
      findConfirmedSupport(
        status({
          payments: [payment('b', { kind: 'monthly', amountCents: 700, paidAt: 6000 })],
          subscription: {
            amountCents: 700,
            currency: 'usd',
            status: 'active',
            currentPeriodEnd: 77_000,
            cancelAtPeriodEnd: false,
            startedAt: 6000,
            paidMonths: 1,
          },
        }),
        pending,
      ),
    ).toEqual({ kind: 'monthly', amountCents: 700, nextPaymentAt: 77_000 })
  })
})

describe('estimateNextMonthlyPayment', () => {
  test('renews on the same day next month', () => {
    const next = new Date(estimateNextMonthlyPayment(new Date(2026, 11, 16, 15, 30).getTime()))
    expect([next.getFullYear(), next.getMonth(), next.getDate()]).toEqual([2027, 0, 16])
  })

  test('renews on the last day of a shorter month', () => {
    const next = new Date(estimateNextMonthlyPayment(new Date(2027, 0, 31).getTime()))
    expect([next.getFullYear(), next.getMonth(), next.getDate()]).toEqual([2027, 1, 28])
  })
})
