import { createPage, getBrowser, setup, url, waitForHydration } from '@nuxt/test-utils/e2e'
import { expect as playwrightExpect } from '@nuxt/test-utils/playwright'
import { describe, expect, it } from 'vitest'

const STATUS_AUTHENTICATED = 'authenticated'
const STATUS_UNAUTHENTICATED = 'unauthenticated'

type Page = Awaited<ReturnType<typeof createPage>>

/** Returns the access token cookie, or its chunks, sorted by name */
async function getTokenCookies(page: Page) {
  const cookies = await page.context().cookies()
  return cookies
    .filter(cookie => cookie.name === 'auth.token' || cookie.name.startsWith('auth.token.'))
    .toSorted((a, b) => a.name.localeCompare(b.name))
}

const IS_REFRESH_ENABLED = process.env.NUXT_AUTH_REFRESH_ENABLED !== 'false'

const AUTH_MIDDLEWARE_MODULE_RE = /\/runtime\/middleware\/sidebase-auth\.\w+$/

/** Tabs share the cookies, but each tab has its own state */
async function createTabOpener() {
  // `createPage` opens an isolated context per page, tabs need to share the cookies
  const context = await (await getBrowser()).newContext()
  return async () => {
    const tab = await context.newPage()
    await tab.goto(url('/'))
    await waitForHydration(tab, url('/'), 'hydration')
    return tab
  }
}

async function signIn(tab: Page, username: string) {
  await tab.getByTestId('username').fill(username)
  await tab.getByTestId('password').fill('hunter2')
  const loginResponse = tab.waitForResponse(/\/api\/auth\/login/)
  await tab.getByTestId('submit').click()
  await loginResponse
  await playwrightExpect(tab.getByTestId('status')).toHaveText(STATUS_AUTHENTICATED)
}

describe('local Provider', async () => {
  // Modules that statically import the auth middleware.
  // Key is vite build artifact, value is Module importers
  const staticImporters: Record<string, readonly string[]> = {}

  await setup({
    runner: 'vitest',
    browser: true,
    nuxtConfig: {
      auth: {
        // Avoid automatic refresh impacting the test
        sessionRefresh: {
          enableOnWindowFocus: false,
          enablePeriodically: false
        }
      },
      vite: {
        plugins: [{
          name: 'test:auth-middleware-importers',
          buildEnd() {
            for (const id of this.getModuleIds()) {
              const info = AUTH_MIDDLEWARE_MODULE_RE.test(id) ? this.getModuleInfo(id) : null
              if (info) {
                staticImporters[this.environment.name] = info.importers
              }
            }
          }
        }]
      }
    }
  })

  // Middleware is imported only once
  // https://github.com/sidebase/nuxt-auth/issues/669
  it('imports the auth middleware only dynamically', () => {
    // This check covers the three possible cases:
    // 1. Static import gets registered - the list won't be empty
    // 2. Module missing from a build - the field on the object will be missing
    // 3. Plugin never runs - the object itself will be empty
    expect(staticImporters).toEqual({ client: [], ssr: [] })
  })

  it('load, sign in, reload, refresh, sign out', async () => {
    const page = await createPage('/')
    const [
      usernameInput,
      passwordInput,
      submitButton,
      status,
      signoutButton,
      refreshRequiredFalseButton,
      refreshRequiredTrueButton
    ] = await Promise.all([
      page.getByTestId('username'),
      page.getByTestId('password'),
      page.getByTestId('submit'),
      page.getByTestId('status'),
      page.getByTestId('signout'),
      page.getByTestId('refresh-required-false'),
      page.getByTestId('refresh-required-true')
    ])

    await playwrightExpect(status).toHaveText(STATUS_UNAUTHENTICATED)

    await usernameInput.fill('hunter')
    await passwordInput.fill('hunter2')

    // Click button and wait for API to finish
    const responsePromise = page.waitForResponse(/\/api\/auth\/login/)
    await submitButton.click()
    await responsePromise

    await playwrightExpect(status).toHaveText(STATUS_AUTHENTICATED)

    // Ensure that we are still authenticated after page refresh
    await page.reload()
    await playwrightExpect(status).toHaveText(STATUS_AUTHENTICATED)

    // Refresh (required: false), status should not change
    await refreshRequiredFalseButton.click()
    await playwrightExpect(status).toHaveText(STATUS_AUTHENTICATED)

    // Refresh (required: true), status should not change
    await refreshRequiredTrueButton.click()
    await playwrightExpect(status).toHaveText(STATUS_AUTHENTICATED)

    // Sign out, status should change
    await signoutButton.click()
    await playwrightExpect(status).toHaveText(STATUS_UNAUTHENTICATED)
  })

  it('stores long tokens across chunked cookies', async () => {
    const page = await createPage('/')
    const [
      usernameInput,
      passwordInput,
      submitButton,
      status,
      signoutButton,
      refreshRequiredTrueButton
    ] = await Promise.all([
      page.getByTestId('username'),
      page.getByTestId('password'),
      page.getByTestId('submit'),
      page.getByTestId('status'),
      page.getByTestId('signout'),
      page.getByTestId('refresh-required-true')
    ])

    await playwrightExpect(status).toHaveText(STATUS_UNAUTHENTICATED)

    // This user receives a token which does not fit into a single cookie
    await usernameInput.fill('long-token-user')
    await passwordInput.fill('hunter2')

    const responsePromise = page.waitForResponse(/\/api\/auth\/login/)
    await submitButton.click()
    const response = await responsePromise
    const { token: { accessToken } } = await response.json()
    expect(accessToken.length).toBeGreaterThan(4096)

    await playwrightExpect(status).toHaveText(STATUS_AUTHENTICATED)

    // The token is split across chunk cookies instead of being silently dropped
    const tokenCookies = await getTokenCookies(page)
    expect(tokenCookies.map(cookie => cookie.name)).toEqual(['auth.token.0', 'auth.token.1'])
    expect(tokenCookies.every(cookie => cookie.value.length < 4096)).toBe(true)
    expect(decodeURIComponent(tokenCookies.map(cookie => cookie.value).join(''))).toBe(accessToken)

    // Ensure that the token is restored from the chunks after page refresh
    await page.reload()
    await playwrightExpect(status).toHaveText(STATUS_AUTHENTICATED)

    await refreshRequiredTrueButton.click()
    await playwrightExpect(status).toHaveText(STATUS_AUTHENTICATED)

    // Sign out, all token cookies should be removed
    await signoutButton.click()
    await playwrightExpect(status).toHaveText(STATUS_UNAUTHENTICATED)
    await playwrightExpect.poll(() => getTokenCookies(page)).toEqual([])
  })

  it('should sign up and return signup data when preventLoginFlow: true', async () => {
    const page = await createPage('/register') // Navigate to signup page

    const [
      usernameInput,
      passwordInput,
      submitButton,
      status
    ] = await Promise.all([
      page.getByTestId('register-username'),
      page.getByTestId('register-password'),
      page.getByTestId('register-submit'),
      page.getByTestId('status')
    ])

    await usernameInput.fill('newuser')
    await passwordInput.fill('hunter2')

    // Click button and wait for API to finish
    const responsePromise = page.waitForResponse(/\/api\/auth\/signup/)
    await submitButton.click()
    const response = await responsePromise

    // Expect the response to return signup data
    const responseBody = await response.json() // Parse response
    playwrightExpect(responseBody).toBeDefined() // Ensure data is returned

    // Since we use `preventLoginFlow`, status should be unauthenticated
    await playwrightExpect(status).toHaveText(STATUS_UNAUTHENTICATED)
  })

  // https://github.com/sidebase/nuxt-auth/issues/1102
  it.skipIf(!IS_REFRESH_ENABLED).each([
    'multitab',
    'long-token-multitab',
    'growing-token-multitab'
  ])('refreshes with the tokens another tab has rotated (%s)', async (username) => {
    const openTab = await createTabOpener()

    const tabA = await openTab()
    await signIn(tabA, username)

    const tabB = await openTab()
    await playwrightExpect(tabB.getByTestId('status')).toHaveText(STATUS_AUTHENTICATED)

    const refreshResponseB = tabB.waitForResponse(/\/api\/auth\/refresh/)
    await tabB.getByTestId('refresh').click()
    expect((await refreshResponseB).status()).toBe(200)

    const refreshResponseA = tabA.waitForResponse(/\/api\/auth\/refresh/)
    await tabA.getByTestId('refresh').click()
    expect((await refreshResponseA).status()).toBe(200)
    await playwrightExpect(tabA.getByTestId('status')).toHaveText(STATUS_AUTHENTICATED)
  })

  it.skipIf(!IS_REFRESH_ENABLED)('removes token chunks stored by another tab on sign out', async () => {
    const openTab = await createTabOpener()

    // This tab only knows about the single cookie
    const tabA = await openTab()
    await signIn(tabA, 'growing-token-signout')
    expect((await getTokenCookies(tabA)).map(cookie => cookie.name)).toEqual(['auth.token'])

    // Opening another tab refreshes the token on the server, it does not fit into a single cookie anymore
    const tabB = await openTab()
    await playwrightExpect(tabB.getByTestId('status')).toHaveText(STATUS_AUTHENTICATED)
    expect((await getTokenCookies(tabB)).map(cookie => cookie.name)).toEqual(['auth.token.0', 'auth.token.1'])

    await tabA.getByTestId('signout').click()
    await playwrightExpect(tabA.getByTestId('status')).toHaveText(STATUS_UNAUTHENTICATED)
    await playwrightExpect.poll(() => getTokenCookies(tabA)).toEqual([])
  })

  it.each(['idle-tab', 'long-token-idle-tab'])('picks up a sign in from another tab (%s)', async (username) => {
    const openTab = await createTabOpener()
    const tabA = await openTab()
    const tabB = await openTab()

    await signIn(tabB, username)

    await playwrightExpect(tabA.getByTestId('status')).toHaveText(STATUS_UNAUTHENTICATED)
    await tabA.getByTestId('refresh-required-true').click()
    await playwrightExpect(tabA.getByTestId('status')).toHaveText(STATUS_AUTHENTICATED)
  })
})
