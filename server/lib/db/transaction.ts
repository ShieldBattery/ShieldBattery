import db, { DbClient, DbDone } from './index'

/**
 * Runs `next` within a transaction, committing it if `next` resolves and rolling it back if it
 * rejects. The transaction runs on `withClient` if one is given (which must not already be in a
 * transaction), so a series of transactions can share one connection. Otherwise it runs on a client
 * taken from the pool for its duration.
 */
export default async function transact<T>(
  next: (client: DbClient) => Promise<T>,
  withClient?: DbClient,
): Promise<T> {
  const { client, done } = await db(withClient)
  try {
    await client.query('BEGIN')
  } catch (err) {
    // This will re-throw err
    await rollbackFor(err, client, done)
  }

  try {
    const result = await next(client)
    await client.query('COMMIT')
    done()
    return result
  } catch (err) {
    await rollbackFor(err, client, done)
  }
  // NOTE(tec27): This return is never actually hit, but makes the linter happy
  return undefined as any as T
}

async function rollbackFor(err: unknown, client: DbClient, done: DbDone) {
  try {
    await client.query('ROLLBACK')
  } catch (rollbackErr) {
    if (rollbackErr instanceof Error) {
      done(rollbackErr)
    } else {
      done(true)
    }
    throw rollbackErr
  }

  done()
  throw err
}
