import { singleton } from 'tsyringe'
import { SbUserId } from '../../../common/users/sb-user-id'
import { Redis } from '../redis/redis'
import { UserSocketsManager } from '../websockets/socket-groups'
import { DeletedSessionRegistry } from './deleted-sessions'
import { sessionKey, userSessionsKey } from './jwt-session-middleware'

/** Ends every session a user has, forcing them to log in again. */
@singleton()
export class SessionTerminator {
  constructor(
    private redis: Redis,
    private userSocketsManager: UserSocketsManager,
    private deletedSessions: DeletedSessionRegistry,
  ) {}

  /**
   * Deletes all of the active sessions of `users` and closes any sockets they have open. Every
   * deleted session is registered with the `DeletedSessionRegistry`, so requests already in flight
   * for one don't refresh it.
   *
   * With a `signal`, the Redis deletion is a single cancelable command, and sockets are only closed
   * if the signal hasn't been aborted by the time it completes.
   */
  async terminateAllSessions(
    users: ReadonlyArray<SbUserId>,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<void> {
    // Commands issued in the same tick are written to Redis as a single pipeline
    const client = signal
      ? this.redis.client.withCommandOptions({ abortSignal: signal })
      : this.redis.client
    const sessionIdLists = await Promise.all(
      users.map(userId => client.sMembers(userSessionsKey(userId))),
    )
    signal?.throwIfAborted()

    const keys: string[] = []
    users.forEach((userId, i) => {
      for (const sessionId of sessionIdLists[i]) {
        const key = sessionKey(userId, sessionId)
        this.deletedSessions.register(key)
        keys.push(key)
      }
      keys.push(userSessionsKey(userId))
    })
    if (signal) {
      // A single command preserves cancellation; Redis pipeline commands don't inherit its signal.
      await client.del(keys)
      signal.throwIfAborted()
    } else {
      const cleanupPipeline = client.multi()
      for (const key of keys) cleanupPipeline.del(key)
      await cleanupPipeline.execAsPipeline()
    }

    for (const userId of users) {
      this.userSocketsManager.getById(userId)?.closeAll()
    }
  }
}
