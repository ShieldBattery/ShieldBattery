import { expect, Page, test } from '@playwright/test'
import { clearLocalState } from '../../clear-local-state'
import { LoginPage } from '../../pages/login-page'
import { SentEmailChecker } from '../../sent-email-checker'
import { generateUsername } from '../../username-generator'
import { goToSignup, signupWith } from '../signup/utils'

const sentEmailChecker = new SentEmailChecker()
let loginPage: LoginPage

test.beforeEach(async ({ page }) => {
  loginPage = new LoginPage(page)
})

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

async function fillDeleteAccountDialog(
  page: Page,
  { displayName, password }: { displayName: string; password: string },
) {
  const dialog = page.locator('[data-testid=delete-account-dialog]')
  for (const name of [
    'understandsAccountLimit',
    'understandsPermanent',
    'understandsGamesRemain',
  ]) {
    await dialog.locator(`input[name="${name}"]`).check({ position: { x: 4, y: 4 } })
  }
  await dialog.locator('input[name="displayName"]').fill(displayName)
  await dialog.locator('input[name="currentPassword"]').fill(password)
}

test('delete account, then cancel the deletion by logging in', async ({ context, page }) => {
  await goToSignup(page)

  const username = generateUsername()
  const email = `${username}@example.org`
  const password = 'password123'

  await signupWith(page, { username, password, email })
  await page.waitForSelector('[data-testid=app-bar-user-button]')

  await page.click('[data-testid=settings-button]')
  await page.click('[data-testid=delete-account-button]')
  const dialog = page.locator('[data-testid=delete-account-dialog]')
  await expect(dialog).toBeVisible()

  // Nothing is confirmed yet, so the request must not be sent
  await page.click('[data-testid=confirm-delete-account-button]')
  await expect(dialog.locator('[data-testid=validation-error]').first()).toBeVisible()

  await fillDeleteAccountDialog(page, { displayName: username, password: 'wrong-password' })
  await page.click('[data-testid=confirm-delete-account-button]')
  await expect(
    dialog.locator('[data-testid=validation-error]', { hasText: /current password is incorrect/i }),
  ).toBeVisible()
  // A wrong password leaves the account alone and the user logged in
  await expect(page.locator('[data-testid=app-bar-user-button]')).toBeVisible()

  await dialog.locator('input[name="currentPassword"]').fill(password)
  await page.click('[data-testid=confirm-delete-account-button]')

  await expect(dialog).toHaveCount(0)
  await expect(page.locator('[data-testid=app-bar-user-button]')).toHaveCount(0)
  await expect(page.getByText('Account deletion scheduled')).toBeVisible()

  let emails = await sentEmailChecker.retrieveSentEmails(email)
  expect(emails.filter(e => e.template === 'account-deletion-scheduled')).toHaveLength(1)

  await clearLocalState({ context, page })
  await loginPage.navigateTo()
  await loginPage.loginWith(username, password)

  // Correct credentials alone must not log in to (or keep) an account scheduled for deletion
  await expect(page.locator('[data-testid=pending-deletion-notice]')).toBeVisible()
  await expect(page.locator('[data-testid=app-bar-user-button]')).toHaveCount(0)

  await page.click('[data-testid=pending-deletion-back-button]')
  await expect(page.locator('[data-testid=pending-deletion-notice]')).toHaveCount(0)

  await loginPage.clickLogInButton()
  await expect(page.locator('[data-testid=pending-deletion-notice]')).toBeVisible()
  await page.click('[data-testid=cancel-deletion-button]')
  await page.waitForSelector('[data-testid=app-bar-user-button]')

  emails = await sentEmailChecker.retrieveSentEmails(email)
  expect(emails.filter(e => e.template === 'account-deletion-canceled')).toHaveLength(1)

  // With the deletion canceled, logging in works normally again
  await clearLocalState({ context, page })
  await loginPage.navigateTo()
  await loginPage.loginWith(username, password)
  await page.waitForSelector('[data-testid=app-bar-user-button]')
  await expect(page.locator('[data-testid=pending-deletion-notice]')).toHaveCount(0)
})
