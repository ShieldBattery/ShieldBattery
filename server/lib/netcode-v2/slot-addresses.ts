import { singleton } from 'tsyringe'
import { SbUserId } from '../../../common/users/sb-user-id'
import { UserIpTracker } from '../users/user-ip-tracker'

/**
 * Keeps the addresses that players' game connections come from with the rest of the addresses those
 * players were seen at.
 */
@singleton()
export class SlotAddresses {
  constructor(private userIpTracker: UserIpTracker) {}

  record(_gameId: string, userId: SbUserId, address: string): void {
    this.userIpTracker.record(userId, address)
  }
}
