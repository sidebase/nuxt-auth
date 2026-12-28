import { createPage, getBrowser, setup, url, waitForHydration } from '@nuxt/test-utils/e2e'
import { expect as playwrightExpect } from '@nuxt/test-utils/playwright'
import { describe, expect, it } from 'vitest'

const STATUS_AUTHENTICATED = 'authenticated'
const STATUS_UNAUTHENTICATED = 'unauthenticated'

type Page = Awaited<ReturnType<typeof createPage>>

/** Returns the access token cookie, or its chunks, sorted by name */
async function getTokenCookies(page: Page, cookieName = 'auth.token') {
  const cookies = await page.context().cookies()
  return cookies
    .filter(cookie => cookie.name === cookieName || cookie.name.startsWith(`${cookieName}.`))
    .toSorted((a, b) => a.name.localeCompare(b.name))
}

const IS_REFRESH_ENABLED = process.env.NUXT_AUTH_REFRESH_ENABLED !== 'false'

const AUTH_MIDDLEWARE_MODULE_RE = /\/runtime\/middleware\/sidebase-auth\.\w+$/

async function getTokenCookieNames(page: Page, cookieName?: string) {
  return (await getTokenCookies(page, cookieName)).map(cookie => cookie.name)
}

/**
 * Tabs share the cookies, but each tab has its own state
 * @param initScript Runs in each tab before the scripts of the page
 */
async function createTabOpener(initScript?: () => void) {
  // `createPage` opens an isolated context per page, tabs need to share the cookies
  const context = await (await getBrowser()).newContext()
  if (initScript) {
    await context.addInitScript(initScript)
  }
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
    expect(await getTokenCookieNames(tabA)).toEqual(['auth.token'])

    // Opening another tab refreshes the token on the server, it does not fit into a single cookie anymore
    const tabB = await openTab()
    await playwrightExpect(tabB.getByTestId('status')).toHaveText(STATUS_AUTHENTICATED)
    expect(await getTokenCookieNames(tabB)).toEqual(['auth.token.0', 'auth.token.1'])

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

  it.skipIf(!IS_REFRESH_ENABLED)('removes token chunks when the browser does not notify about cookie changes', async () => {
    // `useCookie` falls back to `BroadcastChannel`, which does not report cookies set by the server
    const openTab = await createTabOpener(() => {
      Object.defineProperty(window, 'cookieStore', { value: undefined })
    })

    // This tab has stored chunks before, but does not have any at the moment
    const tabA = await openTab()
    await signIn(tabA, 'long-token-no-cookie-store')
    await playwrightExpect.poll(() => getTokenCookieNames(tabA)).toEqual(['auth.token.0', 'auth.token.1'])
    await signIn(tabA, 'growing-token-no-cookie-store')
    await playwrightExpect.poll(() => getTokenCookieNames(tabA)).toEqual(['auth.token'])

    const tabB = await openTab()
    expect(await getTokenCookieNames(tabB)).toEqual(['auth.token.0', 'auth.token.1'])

    await tabA.getByTestId('signout').click()
    await playwrightExpect.poll(() => getTokenCookieNames(tabA)).toEqual([])
  })

  it.skipIf(!IS_REFRESH_ENABLED)('renews all chunks when a token is refreshed', async () => {
    const page = await (await createTabOpener())()
    await signIn(page, 'long-token-renew')

    async function refresh() {
      const [, lastChunk] = await getTokenCookies(page)
      await page.getByTestId('refresh').click()
      await playwrightExpect.poll(async () => (await getTokenCookies(page))[1]?.value).not.toBe(lastChunk?.value)
    }

    await refresh()
    const before = await getTokenCookies(page)
    await refresh()
    const after = await getTokenCookies(page)
    // The beginning of the token stays the same, it still needs to be written again to not expire earlier
    expect(after[0]?.value).toBe(before[0]?.value)
    expect(after.map((cookie, index) => cookie.expires > before[index]!.expires)).toEqual([true, true])

    // Same when the token is refreshed on the server
    const response = await page.reload()
    const setCookies = (await response!.headersArray()).filter(header => header.name.toLowerCase() === 'set-cookie')
    expect(setCookies.map(header => header.value.split('=')[0])).toEqual(['auth.token.0', 'auth.token.1'])
  })

  it.skipIf(!IS_REFRESH_ENABLED)('stores long refresh tokens across chunked cookies', async () => {
    const page = await (await createTabOpener())()
    await signIn(page, 'long-refresh-token')
    expect(await getTokenCookieNames(page, 'auth.refresh-token')).toEqual(['auth.refresh-token.0', 'auth.refresh-token.1'])

    // Refreshes on the server
    await page.reload()
    await playwrightExpect(page.getByTestId('status')).toHaveText(STATUS_AUTHENTICATED)
    await waitForHydration(page, url('/'), 'hydration')

    const refreshResponse = page.waitForResponse(/\/api\/auth\/refresh/)
    await page.getByTestId('refresh').click()
    expect((await refreshResponse).status()).toBe(200)

    await page.getByTestId('signout').click()
    await playwrightExpect.poll(() => getTokenCookieNames(page, 'auth.refresh-token')).toEqual([])
  })

  it.each([
    ['server-sign-in', ['auth.token']],
    ['long-token-server-sign-in', ['auth.token.0', 'auth.token.1']]
  ])('stores the token when signing in on the server (%s)', async (username, expectedCookies) => {
    const response = await fetch(url(`/server-sign-in?username=${username}`))
    expect(response.status).toBe(200)

    const cookies = response.headers.getSetCookie()
      .map(cookie => cookie.split(';')[0]!.split('='))
      .filter(([name]) => name!.startsWith('auth.token'))
      .toSorted(([a], [b]) => a!.localeCompare(b!))
    expect(cookies.map(([name]) => name)).toEqual(expectedCookies)

    const token = decodeURIComponent(cookies.map(cookie => cookie[1]).join(''))
    const session = await fetch(url('/api/auth/user'), { headers: { Authorization: `Bearer ${token}` } })
    expect(session.status).toBe(200)
  })

  it('keeps a token that was replaced and restored on the server', async () => {
    const loginResponse = await fetch(url('/api/auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'server-token-restore', password: 'hunter2' })
    })
    const { token: { accessToken } } = await loginResponse.json()

    const response = await fetch(url('/server-token-restore'), { headers: { cookie: `auth.token=${accessToken}` } })
    expect(response.status).toBe(200)

    const setCookies = response.headers.getSetCookie()
    expect(setCookies.filter(cookie => cookie.startsWith('auth.token='))).toEqual([])
    // The replacement was stored in chunks, these should be removed again
    expect(setCookies.map(cookie => cookie.split(';').slice(0, 2).join(';'))).toEqual([
      'auth.token.0=; Max-Age=0',
      'auth.token.1=; Max-Age=0'
    ])
  })

  it('does not remove incomplete token chunks on the server', async () => {
    // Another tab may sign in before the response arrives, its chunks would get removed
    const response = await fetch(url('/'), { headers: { cookie: 'auth.token.1=a' } })
    expect(response.status).toBe(200)
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('removes incomplete token chunks', async () => {
    const page = await (await createTabOpener())()
    await page.context().addCookies(['auth.token.0', 'auth.token.2'].map(name => ({ name, value: 'a', url: url('/') })))

    await page.reload()
    await playwrightExpect(page.getByTestId('status')).toHaveText(STATUS_UNAUTHENTICATED)
    await playwrightExpect.poll(() => getTokenCookieNames(page)).toEqual([])
  })

  it.each(['token-navigation', 'long-token-navigation'])('does not accumulate cookie listeners and writes when navigating (%s)', async (username) => {
    const openTab = await createTabOpener(() => {
      const usage = { listeners: 0, reads: 0, writes: 0 }
      ;(window as any).cookieUsage = usage

      const { cookieStore } = window as any
      const { addEventListener, removeEventListener } = cookieStore
      cookieStore.addEventListener = (...args: unknown[]) => {
        usage.listeners++
        addEventListener.apply(cookieStore, args)
      }
      cookieStore.removeEventListener = (...args: unknown[]) => {
        usage.listeners--
        removeEventListener.apply(cookieStore, args)
      }

      const { get, set } = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')!
      Object.defineProperty(document, 'cookie', {
        get() {
          usage.reads++
          return get!.call(document)
        },
        set(value) {
          usage.writes++
          set!.call(document, value)
        }
      })
    })
    const page = await openTab()

    async function navigate(to: string) {
      await page.evaluate(path => (window as any).useNuxtApp().$router.push(path), to)
      await page.waitForURL(url(to))
    }
    async function visitProtectedPage() {
      await navigate('/protected/locally')
      await navigate('/')
    }
    /** Changes the token by signing in again and returns how cookies were used for that */
    async function measureSignIn() {
      await page.evaluate(() => Object.assign((window as any).cookieUsage, { reads: 0, writes: 0 }))
      const previousCookie = (await getTokenCookies(page)).at(-1)
      await signIn(page, username)
      await playwrightExpect.poll(async () => (await getTokenCookies(page)).at(-1)?.value).not.toBe(previousCookie?.value)
      return page.evaluate(() => ({ ...(window as any).cookieUsage }))
    }

    await signIn(page, username)
    await visitProtectedPage()
    const before = await measureSignIn()
    expect(before.listeners).toBeGreaterThan(0)
    expect(before.writes).toBeGreaterThan(0)

    await visitProtectedPage()
    await visitProtectedPage()
    await visitProtectedPage()
    expect(await measureSignIn()).toEqual(before)
  })
})
