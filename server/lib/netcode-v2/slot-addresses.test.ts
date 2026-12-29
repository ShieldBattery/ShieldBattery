import { expect, test, vi } from 'vitest'
import { makeSbUserId } from '../../../common/users/sb-user-id'
import { UserIpTracker } from '../users/user-ip-tracker'
import { SlotAddresses } from './slot-addresses'

test("records a game connection's address as one the player was seen at", () => {
  const record = vi.fn()
  const addresses = new SlotAddresses({ record } as unknown as UserIpTracker)

  addresses.record('11111111-2222-4333-8444-555555555555', makeSbUserId(42), '192.0.2.7')

  expect(record).toHaveBeenCalledExactlyOnceWith(makeSbUserId(42), '192.0.2.7')
})
