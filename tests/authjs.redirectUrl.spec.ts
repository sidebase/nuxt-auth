import { describe, expect, it } from 'vitest'
import { extractRedirectUrl, unwrapRedirectUrl } from '../src/runtime/composables/authjs/utils/redirectUrl'
import { NuxtAuthFetchConfigurationError, NuxtAuthUnexpectedResponseError } from '../src/runtime/utils/error'

/*
 * Covers https://github.com/sidebase/nuxt-auth/issues/823:
 * `signIn`/`signOut` must not crash with a `TypeError` when the authjs handler response carries no `url`.
 */

describe('extractRedirectUrl', () => {
  it('returns the url from a json response', () => {
    expect(extractRedirectUrl({ url: 'http://localhost:3000/' })).toBe('http://localhost:3000/')
  })

  it('returns the url of a failed sign-in response', () => {
    const url = 'http://localhost:3000/api/auth/error?error=CredentialsSignin'
    expect(extractRedirectUrl({ url })).toBe(url)
  })

  it('returns undefined for missing data (e.g. network error)', () => {
    expect(extractRedirectUrl(undefined)).toBeUndefined()
    expect(extractRedirectUrl(null)).toBeUndefined()
  })

  it('returns undefined for non-object data (e.g. an HTML error page)', () => {
    expect(extractRedirectUrl('<html>Internal Server Error</html>')).toBeUndefined()
    expect(extractRedirectUrl(500)).toBeUndefined()
  })

  it('returns undefined when `url` is missing or not a non-empty string', () => {
    expect(extractRedirectUrl({})).toBeUndefined()
    expect(extractRedirectUrl({ url: '' })).toBeUndefined()
    expect(extractRedirectUrl({ url: 42 })).toBeUndefined()
    expect(extractRedirectUrl({ url: null })).toBeUndefined()
  })
})

describe('unwrapRedirectUrl', () => {
  it('returns the url of a successful response', () => {
    expect(unwrapRedirectUrl({ url: 'http://localhost:3000/' })).toBe('http://localhost:3000/')
  })

  it('returns the url of a failed request when authjs provided one', () => {
    const url = 'http://localhost:3000/api/auth/error?error=CredentialsSignin'
    const fetchError = createFetchError(401, { url })
    expect(unwrapRedirectUrl(fetchError.data, fetchError)).toBe(url)
  })

  it('rethrows the original error when the request failed without data (e.g. network error)', () => {
    const fetchError = createFetchError()
    expect(() => unwrapRedirectUrl(fetchError.data, fetchError)).toThrow(fetchError)
  })

  it('rethrows the original error when the failed request carries no url', () => {
    const htmlError = createFetchError(502, '<html>Bad Gateway</html>')
    expect(() => unwrapRedirectUrl(htmlError.data, htmlError)).toThrow(htmlError)

    const jsonError = createFetchError(500, { statusCode: 500, message: 'Server Error' })
    expect(() => unwrapRedirectUrl(jsonError.data, jsonError)).toThrow(jsonError)
  })

  it('rethrows the configuration error', () => {
    const configurationError = new NuxtAuthFetchConfigurationError('Server configuration error')
    expect(() => unwrapRedirectUrl(undefined, configurationError)).toThrow(configurationError)
    expect(configurationError.name).toBe('NuxtAuthFetchConfigurationError')
  })

  it('throws `NuxtAuthUnexpectedResponseError` when a successful response carries no url', () => {
    for (const data of [undefined, '', '<html></html>', {}, { url: '' }]) {
      expect(() => unwrapRedirectUrl(data)).toThrow(NuxtAuthUnexpectedResponseError)
      expect(() => unwrapRedirectUrl(data)).toThrow(expect.objectContaining({ name: 'NuxtAuthUnexpectedResponseError' }))
    }
  })
})

/** Mimics the `FetchError` thrown by `ofetch` */
function createFetchError(statusCode?: number, data?: unknown) {
  return Object.assign(new Error('fetch failed'), { statusCode, data })
}
