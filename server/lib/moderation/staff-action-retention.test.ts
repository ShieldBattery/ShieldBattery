import { afterEach, expect, test, vi } from 'vitest'
import { JobScheduler } from '../jobs/job-scheduler'
import logger from '../logging/logger'
import { clearExpiredDeletedMessageCopies } from './staff-action-models'
import { StaffActionRetentionJob } from './staff-action-retention'

vi.mock('./staff-action-models', () => ({
  clearExpiredDeletedMessageCopies: vi.fn(),
}))

vi.mock('../logging/logger', () => ({
  default: { info: vi.fn() },
}))

afterEach(() => vi.resetAllMocks())

function setup() {
  const scheduleImmediateJob = vi.fn()
  const job = new StaffActionRetentionJob({ scheduleImmediateJob } as unknown as JobScheduler)
  const run = () => (scheduleImmediateJob.mock.calls[0][2] as () => Promise<void>)()
  return { job, scheduleImmediateJob, run }
}

test('schedules an hourly job', () => {
  const { scheduleImmediateJob } = setup()
  expect(scheduleImmediateJob).toHaveBeenCalledExactlyOnceWith(
    'lib/moderation#clearExpiredDeletedMessageCopies',
    60 * 60 * 1000,
    expect.any(Function),
  )
})

test('clears expired copies and logs how many when any were cleared', async () => {
  vi.mocked(clearExpiredDeletedMessageCopies).mockResolvedValue(3)
  const { run } = setup()

  await run()

  expect(clearExpiredDeletedMessageCopies).toHaveBeenCalledOnce()
  expect(logger.info).toHaveBeenCalledOnce()
})

test('does not log when nothing was cleared', async () => {
  vi.mocked(clearExpiredDeletedMessageCopies).mockResolvedValue(0)
  const { run } = setup()

  await run()

  expect(logger.info).not.toHaveBeenCalled()
})

test('passes failures to the scheduler so its normal job error reporting applies', async () => {
  const error = new Error('database unavailable')
  vi.mocked(clearExpiredDeletedMessageCopies).mockRejectedValueOnce(error)
  const { run } = setup()

  await expect(run()).rejects.toBe(error)
})
