import { NuxtAuthUnexpectedResponseError } from '../../../utils/error'

/**
 * Safely extract the `url` returned by the authjs handler when `json: true` is requested.
 *
 * The response data may be missing, e.g. when the request failed due to a network error
 * and the swallowed fetch error carries no `data`, or when the handler responded with a non-JSON body.
 *
 * @see https://github.com/sidebase/nuxt-auth/issues/823
 */
export function extractRedirectUrl(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) {
    return undefined
  }

  const url = (data as { url?: unknown }).url
  return typeof url === 'string' && url.length > 0 ? url : undefined
}

/**
 * Returns the redirect `url` authjs answered with, or throws.
 *
 * 1. `url` present, at any HTTP status: return it. Authjs answers failed attempts
 *    with a non-2xx status and a `url` (e.g. `?error=CredentialsSignin`).
 * 2. No `url` and the request failed: rethrow the original error untouched.
 * 3. No `url` and the request succeeded: throw `NuxtAuthUnexpectedResponseError`.
 *
 * @param data Response data, or the `data` of the swallowed fetch error
 * @param fetchError The error the request failed with, if it failed
 * @see https://github.com/sidebase/nuxt-auth/issues/823
 */
export function unwrapRedirectUrl(data: unknown, fetchError?: unknown): string {
  const url = extractRedirectUrl(data)
  if (url) {
    return url
  }
  if (fetchError) {
    throw fetchError
  }
  throw new NuxtAuthUnexpectedResponseError('Auth endpoint response did not contain a redirect `url`')
}
