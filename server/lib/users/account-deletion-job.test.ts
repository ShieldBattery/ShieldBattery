import { beforeEach, expect, test, vi } from 'vitest'
import { JobScheduler } from '../jobs/job-scheduler'
import logger from '../logging/logger'
import { AccountDeletionJob } from './account-deletion-job'
import { AccountDeletionService } from './account-deletion-service'
import { DeletedAccountCleanup } from './deleted-account-cleanup'

vi.mock('./account-deletion-service', () => ({ AccountDeletionService: class {} }))
vi.mock('./deleted-account-cleanup', () => ({ DeletedAccountCleanup: class {} }))
vi.mock('../logging/logger', () => ({ default: { info: vi.fn(), error: vi.fn() } }))

const NO_REMOVALS = {
  channelMemberships: 0,
  inviteLinks: 0,
  relationships: 0,
  friendRequestNotifications: 0,
  whisperSessions: 0,
  supportSubscriptions: 0,
  supporterBadges: 0,
  supportCustomerEmails: 0,
}

beforeEach(() => {
  vi.clearAllMocks()
})

/** Schedules the job with a sweep that returns `removed` and returns the function it runs. */
function scheduleJobWithSweep(removed: typeof NO_REMOVALS): () => Promise<void> {
  const scheduleImmediateJob = vi.fn()
  const job = new AccountDeletionJob(
    { scheduleImmediateJob } as unknown as JobScheduler,
    {
      finalizeDueDeletions: vi.fn(async () => 0),
      purgeDeletedAccountRecords: vi.fn(async () => 0),
      updateStateMetrics: vi.fn(async () => {}),
    } as unknown as AccountDeletionService,
    { sweep: vi.fn(async () => removed) } as unknown as DeletedAccountCleanup,
  )
  expect(job).toBeInstanceOf(AccountDeletionJob)
  return scheduleImmediateJob.mock.calls[0][2]
}

test('finalizes due deletions, sweeps deleted accounts, purges old records, then updates metrics, every hour', async () => {
  const order: string[] = []
  const service = {
    finalizeDueDeletions: vi.fn(async () => {
      order.push('finalize')
      return 1
    }),
    purgeDeletedAccountRecords: vi.fn(async () => {
      order.push('purge')
      return 0
    }),
    updateStateMetrics: vi.fn(async () => {
      order.push('metrics')
    }),
  }
  const cleanup = {
    sweep: vi.fn(async () => {
      order.push('sweep')
      return NO_REMOVALS
    }),
  }
  const scheduleImmediateJob = vi.fn()

  const job = new AccountDeletionJob(
    { scheduleImmediateJob } as unknown as JobScheduler,
    service as unknown as AccountDeletionService,
    cleanup as unknown as DeletedAccountCleanup,
  )
  expect(job).toBeInstanceOf(AccountDeletionJob)
  expect(scheduleImmediateJob).toHaveBeenCalledWith(
    expect.any(String),
    60 * 60 * 1000,
    expect.any(Function),
  )

  const run = scheduleImmediateJob.mock.calls[0][2] as () => Promise<void>
  await run()
  expect(order).toEqual(['finalize', 'sweep', 'purge', 'metrics'])
})

test('a failure updating metrics does not fail the job', async () => {
  const service = {
    finalizeDueDeletions: vi.fn(async () => 0),
    purgeDeletedAccountRecords: vi.fn(async () => 0),
    updateStateMetrics: vi.fn(async () => {
      throw new Error('Database is down')
    }),
  }
  const cleanup = {
    sweep: vi.fn(async () => NO_REMOVALS),
  }
  const scheduleImmediateJob = vi.fn()

  const job = new AccountDeletionJob(
    { scheduleImmediateJob } as unknown as JobScheduler,
    service as unknown as AccountDeletionService,
    cleanup as unknown as DeletedAccountCleanup,
  )
  expect(job).toBeInstanceOf(AccountDeletionJob)

  const run = scheduleImmediateJob.mock.calls[0][2] as () => Promise<void>
  await expect(run()).resolves.toBeUndefined()
  expect(service.updateStateMetrics).toHaveBeenCalled()
  expect(logger.error).toHaveBeenCalled()
})

test('logs the sweep result when only invite links were removed', async () => {
  const removed = { ...NO_REMOVALS, inviteLinks: 2 }
  await scheduleJobWithSweep(removed)()
  expect(logger.info).toHaveBeenCalledExactlyOnceWith(removed, expect.any(String))
})

test('does not log the sweep result when nothing was removed', async () => {
  await scheduleJobWithSweep(NO_REMOVALS)()
  expect(logger.info).not.toHaveBeenCalled()
})

test('runs every later step when finalizing or purging fails', async () => {
  const order: string[] = []
  const scheduleImmediateJob = vi.fn()
  const job = new AccountDeletionJob(
    { scheduleImmediateJob } as unknown as JobScheduler,
    {
      finalizeDueDeletions: vi.fn(async () => {
        order.push('finalize')
        throw new Error('finalize failed')
      }),
      purgeDeletedAccountRecords: vi.fn(async () => {
        order.push('purge')
        throw new Error('purge failed')
      }),
      updateStateMetrics: vi.fn(async () => {
        order.push('metrics')
      }),
    } as unknown as AccountDeletionService,
    {
      sweep: vi.fn(async () => {
        order.push('sweep')
        return NO_REMOVALS
      }),
    } as unknown as DeletedAccountCleanup,
  )
  expect(job).toBeInstanceOf(AccountDeletionJob)

  const run = scheduleImmediateJob.mock.calls[0][2] as () => Promise<void>
  await expect(run()).resolves.toBeUndefined()

  expect(order).toEqual(['finalize', 'sweep', 'purge', 'metrics'])
  expect(logger.error).toHaveBeenCalledTimes(2)
})
