import { APIRequestContext, request } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { SbUserId } from '../common/users/sb-user-id'
import { ClientSessionInfo } from '../common/users/session'
import { generateUsername } from './username-generator'

/** An account created through the HTTP API, with a request context authenticated as that user. */
export interface ApiUser {
  id: SbUserId
  /** The user's login name, which is also their initial display name. */
  name: string
  password: string
  /** Sends requests as this user. Dispose of it with `disposeApiUsers` when done. */
  api: APIRequestContext
}

/**
 * Signs up a new account over HTTP, the way the app does (the server only allows signup from the
 * app), and returns it along with a request context that is logged in as it. Each call uses fresh
 * client identifiers, so any number of accounts can be created without tripping the limit on
 * accounts per machine.
 */
export async function signupApiUser(baseURL: string): Promise<ApiUser> {
  const name = generateUsername()
  const password = 'password123'

  const signupContext = await request.newContext({ baseURL })
  try {
    const identifier = randomBytes(32).toString('hex')
    const response = await signupContext.post('/api/1/users', {
      headers: { Origin: 'shieldbattery://app' },
      data: {
        username: name,
        email: `${name}@example.org`,
        password,
        clientIds: [
          [1, identifier],
          [2, identifier],
        ],
      },
    })
    if (response.status() !== 200) {
      throw new Error(`Signup failed: ${response.status()} ${await response.text()}`)
    }

    const { user, jwt } = (await response.json()) as ClientSessionInfo
    const api = await request.newContext({
      baseURL,
      extraHTTPHeaders: {
        Authorization: `Bearer ${jwt}`,
        // Mutating requests are only accepted from the site's own origin
        Origin: baseURL,
      },
    })
    return { id: user.id, name, password, api }
  } finally {
    await signupContext.dispose()
  }
}

export async function disposeApiUsers(...users: ApiUser[]): Promise<void> {
  await Promise.all(users.map(u => u.api.dispose()))
}
