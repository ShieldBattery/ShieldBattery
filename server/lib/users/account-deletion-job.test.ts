import { expect, test, vi } from 'vitest'
import { JobScheduler } from '../jobs/job-scheduler'
import { AccountDeletionJob } from './account-deletion-job'
import { AccountDeletionService } from './account-deletion-service'

vi.mock('./account-deletion-service', () => ({ AccountDeletionService: class {} }))
vi.mock('../logging/logger', () => ({ default: { info: vi.fn() } }))

test('finalizes due deletions, then purges old records, every hour', async () => {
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
  }
  const scheduleImmediateJob = vi.fn()

  const job = new AccountDeletionJob(
    { scheduleImmediateJob } as unknown as JobScheduler,
    service as unknown as AccountDeletionService,
  )
  expect(job).toBeInstanceOf(AccountDeletionJob)
  expect(scheduleImmediateJob).toHaveBeenCalledWith(
    expect.any(String),
    60 * 60 * 1000,
    expect.any(Function),
  )

  const run = scheduleImmediateJob.mock.calls[0][2] as () => Promise<void>
  await run()
  expect(order).toEqual(['finalize', 'purge'])
})
