import { APIResponse, expect, test } from '@playwright/test'
import {
  GetChannelInfoResponse,
  GetChannelMembershipResponse,
  GetChannelUsersResponse,
  JoinChannelResponse,
} from '../../../common/chat'
import { AdminGetAccountDeletionResponse } from '../../../common/users/account-deletion'
import { GetRelationshipsResponse } from '../../../common/users/relationships'
import { SbUserId } from '../../../common/users/sb-user-id'
import { GetBatchUserInfoResponse, SearchUsersResponse } from '../../../common/users/user-network'
import {
  GetWhisperConversationsResponse,
  GetWhisperSessionsResponse,
} from '../../../common/whispers'
import { adminRequestContext } from '../../admin-utils'
import { ApiUser, disposeApiUsers, signupApiUser } from '../../api-users'
import { EmailVerificationDialogPage } from '../../pages/email-verification-dialog-page'
import { LoginPage } from '../../pages/login-page'

const ERROR_INCORRECT_CREDENTIALS = 'Incorrect username or password'

async function expectOk<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), `${response.url()} answered ${response.status()}`).toBe(true)
  return (await response.json()) as T
}

async function expectNoContent(response: APIResponse): Promise<void> {
  expect(response.status(), `${response.url()} answered ${await response.text()}`).toBe(204)
}

async function searchUsers(user: ApiUser, query: string): Promise<SearchUsersResponse['users']> {
  const result = await expectOk<SearchUsersResponse>(
    await user.api.get('/api/1/users/search', { params: { q: query } }),
  )
  return result.users
}

async function getRelationships(user: ApiUser): Promise<GetRelationshipsResponse> {
  return await expectOk<GetRelationshipsResponse>(
    await user.api.get(`/api/1/users/${user.id}/relationships`),
  )
}

async function createChannel(user: ApiUser, name: string): Promise<JoinChannelResponse> {
  return await expectOk<JoinChannelResponse>(
    await user.api.post('/api/1/chat', {
      multipart: { channelSettings: JSON.stringify({ name }) },
    }),
  )
}

async function befriend(requester: ApiUser, accepter: ApiUser): Promise<void> {
  await expectOk(
    await requester.api.post(`/api/1/users/${accepter.id}/relationships/friend-requests`),
  )
  await expectOk(
    await accepter.api.post(`/api/1/users/${accepter.id}/relationships/friends/${requester.id}`),
  )
}

async function whisper(from: ApiUser, to: ApiUser, message: string): Promise<void> {
  await expectNoContent(await from.api.post(`/api/1/whispers/${to.id}`))
  await expectNoContent(
    await from.api.post(`/api/1/whispers/${to.id}/messages`, { data: { message } }),
  )
}

async function getDisplayName(viewer: ApiUser, userId: SbUserId): Promise<string> {
  const { userInfos } = await expectOk<GetBatchUserInfoResponse>(
    await viewer.api.get('/api/1/users/batch-info', { params: { u: userId } }),
  )
  expect(userInfos).toHaveLength(1)
  return userInfos[0].name
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('finalizing a deletion removes the account from channels, friends, whispers and search', async ({
  page,
  browser,
  baseURL,
}) => {
  const leaver = await signupApiUser(baseURL!)
  const stayer = await signupApiUser(baseURL!)
  const requester = await signupApiUser(baseURL!)
  const admin = await adminRequestContext()

  try {
    const channelName = `leaving-${Date.now()}`
    const {
      channelInfo: { id: channelId },
    } = await createChannel(leaver, channelName)
    await expectOk<JoinChannelResponse>(await stayer.api.post(`/api/1/chat/join/${channelName}`))
    const channelUrl = `/chat/${channelId}/${channelName}`

    await befriend(leaver, stayer)
    // A request that is still waiting for the leaver to answer it
    await expectOk(
      await requester.api.post(`/api/1/users/${leaver.id}/relationships/friend-requests`),
    )
    await whisper(leaver, stayer, 'hello from the leaver')
    await whisper(stayer, leaver, 'hello from the stayer')

    // Sanity checks that the setup produced everything the assertions below take away
    expect((await getRelationships(stayer)).summary.friends.map(f => f.toId)).toContain(leaver.id)
    expect((await getRelationships(requester)).summary.outgoingRequests.map(r => r.toId)).toContain(
      leaver.id,
    )
    expect(
      (await expectOk<GetWhisperSessionsResponse>(await stayer.api.get('/api/1/whispers/sessions')))
        .sessions,
    ).toContain(leaver.id)
    expect(
      (
        await expectOk<GetWhisperConversationsResponse>(
          await stayer.api.get('/api/1/whispers/conversations', { params: { limit: 50 } }),
        )
      ).conversations.map(c => c.target),
    ).toContain(leaver.id)
    expect((await searchUsers(stayer, leaver.name)).map(u => u.id)).toContain(leaver.id)
    // The search matches the start of a name without regard to case
    const partialName = leaver.name.slice(0, -1)
    expect((await searchUsers(stayer, partialName.toUpperCase())).map(u => u.id)).toContain(
      leaver.id,
    )
    expect((await searchUsers(stayer, partialName.toLowerCase())).map(u => u.id)).toContain(
      leaver.id,
    )

    // The stayer watches the channel in the app while the deletion happens
    const loginPage = new LoginPage(page)
    await loginPage.navigateTo()
    await new EmailVerificationDialogPage(page).suppressEmailVerificationDialog()
    await loginPage.loginWith(stayer.name, stayer.password)
    await expect(page.locator('[data-testid=app-bar-user-button]')).toBeVisible()
    await page.goto(channelUrl)

    // Rows of the channel's member list
    const members = page.locator('[role=button][aria-haspopup=dialog]')
    const ownerBadge = (name: string) =>
      members.filter({ hasText: name }).getByRole('img', { name: 'Channel owner' })
    await expect(members.filter({ hasText: leaver.name })).toHaveCount(1)
    await expect(ownerBadge(leaver.name)).toBeVisible()
    await expect(ownerBadge(stayer.name)).toHaveCount(0)

    // The leaver asks for their account to be deleted, and staff skip the grace period
    await expectOk(
      await leaver.api.post('/api/1/account-deletion', { data: { password: leaver.password } }),
    )
    await expectNoContent(
      await admin.post(`/api/1/admin/account-deletions/${leaver.id}/finalize-now`, {
        headers: { Origin: baseURL! },
      }),
    )

    // The channel updates live: the leaver's row goes away and ownership passes to the stayer
    await expect(members.filter({ hasText: leaver.name })).toHaveCount(0)
    await expect(ownerBadge(stayer.name)).toBeVisible()

    const channelInfo = await expectOk<GetChannelInfoResponse>(
      await stayer.api.get(`/api/1/chat/${channelId}`),
    )
    expect(channelInfo.joinedChannelInfo?.ownerId).toBe(stayer.id)
    const membership = await expectOk<GetChannelMembershipResponse>(
      await stayer.api.get(`/api/1/chat/${channelId}/membership?u=${leaver.id}&u=${stayer.id}`),
    )
    expect(membership.memberIds).toEqual([stayer.id])
    const channelUsers = await expectOk<GetChannelUsersResponse>(
      await stayer.api.get(`/api/1/chat/${channelId}/users3`),
    )
    expect(channelUsers.users.map(u => u.id)).toEqual([stayer.id])

    // Friends and friend requests
    expect((await getRelationships(stayer)).summary.friends.map(f => f.toId)).not.toContain(
      leaver.id,
    )
    expect(
      (await getRelationships(requester)).summary.outgoingRequests.map(r => r.toId),
    ).not.toContain(leaver.id)

    // Whispers
    const sessions = await expectOk<GetWhisperSessionsResponse>(
      await stayer.api.get('/api/1/whispers/sessions'),
    )
    expect(sessions.sessions).not.toContain(leaver.id)
    const conversations = await expectOk<GetWhisperConversationsResponse>(
      await stayer.api.get('/api/1/whispers/conversations', { params: { limit: 50 } }),
    )
    expect(conversations.conversations.map(c => c.target)).not.toContain(leaver.id)
    expect((await stayer.api.post(`/api/1/whispers/${leaver.id}`)).status()).toBe(404)
    expect(
      (await stayer.api.post(`/api/1/users/${leaver.id}/relationships/friend-requests`)).status(),
    ).toBe(404)

    // The account still exists, under a name that isn't the one it had, and can't be found by
    // either name
    const newName = await getDisplayName(stayer, leaver.id)
    expect(newName).not.toBe(leaver.name)
    expect(await searchUsers(stayer, leaver.name)).toEqual([])
    expect(await searchUsers(stayer, newName)).toEqual([])

    const deletion = await expectOk<AdminGetAccountDeletionResponse>(
      await admin.get(`/api/1/admin/account-deletions/${leaver.id}`),
    )
    expect(deletion.deletion?.finalizedAt).toBeDefined()

    // The old credentials no longer work, as a login that fails like any other wrong password
    // (in a browser of its own, since the stayer is still logged in on this page)
    const leaverContext = await browser.newContext({ baseURL })
    try {
      const leaverPage = await leaverContext.newPage()
      const leaverLoginPage = new LoginPage(leaverPage)
      await leaverLoginPage.navigateTo()
      await leaverLoginPage.loginWith(leaver.name, leaver.password)
      expect(await leaverLoginPage.getErrorMessage()).toBe(ERROR_INCORRECT_CREDENTIALS)
      await expect(leaverPage.locator('[data-testid=app-bar-user-button]')).toHaveCount(0)
    } finally {
      await leaverContext.close()
    }
  } finally {
    await disposeApiUsers(leaver, stayer, requester)
    await admin.dispose()
  }
})

test('finalizing the deletion of an account that is not scheduled for deletion is not found', async ({
  baseURL,
}) => {
  const user = await signupApiUser(baseURL!)
  const admin = await adminRequestContext()

  try {
    const response = await admin.post(`/api/1/admin/account-deletions/${user.id}/finalize-now`, {
      headers: { Origin: baseURL! },
    })
    expect(response.status()).toBe(404)

    // The account is untouched
    expect(await getDisplayName(user, user.id)).toBe(user.name)
    const deletion = await expectOk<AdminGetAccountDeletionResponse>(
      await admin.get(`/api/1/admin/account-deletions/${user.id}`),
    )
    expect(deletion.deletion).toBeUndefined()
  } finally {
    await disposeApiUsers(user)
    await admin.dispose()
  }
})
