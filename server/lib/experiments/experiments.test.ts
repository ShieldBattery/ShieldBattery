import { describe, expect, test, vi } from 'vitest'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import {
  Experiment,
  ExperimentService,
  getExperimentBucket,
  parseExperimentRollouts,
} from './experiments'

vi.mock('../logging/logger', () => ({ default: { warn: vi.fn() } }))

const IDS = Array.from({ length: 4000 }, (_, i) => makeSbUserId(i + 1))

async function countEnrolled(service: ExperimentService) {
  let count = 0
  for (const id of IDS) {
    if (await service.isEnrolled(Experiment.RankedEmailVerification, id)) count++
  }
  return count
}

describe('ExperimentService', () => {
  test('0% enrolls nobody', async () => {
    const service = new ExperimentService(new Map([[Experiment.RankedEmailVerification, 0]]))
    expect(await countEnrolled(service)).toBe(0)
  })

  test('unset experiments enroll nobody', async () => {
    expect(await countEnrolled(new ExperimentService(new Map()))).toBe(0)
  })

  test('100% enrolls everybody', async () => {
    const service = new ExperimentService(new Map([[Experiment.RankedEmailVerification, 100]]))
    expect(await countEnrolled(service)).toBe(IDS.length)
  })

  test('a mid percentage enrolls about that share, stably', async () => {
    const service = new ExperimentService(new Map([[Experiment.RankedEmailVerification, 25]]))
    const first = await countEnrolled(service)
    expect(first / IDS.length).toBeGreaterThan(0.22)
    expect(first / IDS.length).toBeLessThan(0.28)
    expect(await countEnrolled(service)).toBe(first)
  })
})

describe('getExperimentBucket', () => {
  test('is in [0, 100) and stable', () => {
    for (const id of IDS.slice(0, 200)) {
      const bucket = getExperimentBucket('a', id)
      expect(bucket).toBeGreaterThanOrEqual(0)
      expect(bucket).toBeLessThan(100)
      expect(getExperimentBucket('a', id)).toBe(bucket)
    }
  })

  test('buckets experiments independently', () => {
    const differing = IDS.filter(
      id => getExperimentBucket('a', id) !== getExperimentBucket('b', id),
    )
    expect(differing.length).toBeGreaterThan(IDS.length * 0.99)

    const bothInFirstHalf = IDS.filter(
      id => getExperimentBucket('a', id) < 50 && getExperimentBucket('b', id) < 50,
    )
    expect(bothInFirstHalf.length / IDS.length).toBeGreaterThan(0.22)
    expect(bothInFirstHalf.length / IDS.length).toBeLessThan(0.28)
  })
})

describe('parseExperimentRollouts', () => {
  test('parses valid entries and clamps', () => {
    expect(parseExperimentRollouts('rankedEmailVerification=5.5')).toEqual(
      new Map([[Experiment.RankedEmailVerification, 5.5]]),
    )
    expect(
      parseExperimentRollouts('rankedEmailVerification=250').get(
        Experiment.RankedEmailVerification,
      ),
    ).toBe(100)
    expect(
      parseExperimentRollouts('rankedEmailVerification=-3').get(Experiment.RankedEmailVerification),
    ).toBe(0)
  })

  test('ignores junk', () => {
    expect(parseExperimentRollouts(undefined).size).toBe(0)
    expect(parseExperimentRollouts('').size).toBe(0)
    expect(parseExperimentRollouts('nope=5,rankedEmailVerification=abc,,=,x').size).toBe(0)
    expect(parseExperimentRollouts('rankedEmailVerification=').size).toBe(0)
    expect(
      parseExperimentRollouts('nope=5, rankedEmailVerification=10').get(
        Experiment.RankedEmailVerification,
      ),
    ).toBe(10)
  })
})
