import { parse, parseSetCookie, serialize } from 'cookie-es'
import { deleteCookie, getRequestHeader, getResponseHeader, setCookie, splitCookiesString } from 'h3'
import type { H3Event } from 'h3'
import type { CookieOptions as NuxtCookieOptions } from '#app'

export type CookieAttributes = Pick<NuxtCookieOptions, 'domain' | 'httpOnly' | 'maxAge' | 'path' | 'sameSite' | 'secure'>

/** Cookie values by name, exactly as they are stored (not decoded). Removed cookies are `undefined` */
export type RawCookies = Record<string, string | undefined>

/** Direct access to the stored cookies, values are read and written as-is */
export interface CookieJar {
  read: () => RawCookies
  /** Writes a cookie, `null` removes it */
  write: (name: string, value: string | null, attributes: CookieAttributes) => void
}

const identity = (value: string) => value

function parseRawCookies(cookies: string): RawCookies {
  return { ...parse(cookies, { decode: identity }) }
}

let browserCookies: RawCookies | undefined

/**
 * The parsed cookies are reused within the same microtask, because every `useAuthState` call
 * synchronizes the cookies, and all of them do that at once when a token changes.
 */
function readBrowserCookies(): RawCookies {
  if (!browserCookies) {
    browserCookies = parseRawCookies(document.cookie)
    queueMicrotask(() => {
      browserCookies = undefined
    })
  }
  return browserCookies
}

export const browserCookieJar: CookieJar = {
  read: () => ({ ...readBrowserCookies() }),
  write(name, value, attributes) {
    document.cookie = serialize(name, value ?? '', {
      ...attributes,
      ...(value === null ? { maxAge: 0 } : {}),
      encode: identity
    })
    readBrowserCookies()[name] = value ?? undefined
  }
}

function createServerCookieJar(event: H3Event): CookieJar {
  return {
    /** Cookies as the browser will have them after the response, including the ones proxied from the backend */
    read() {
      const cookies = parseRawCookies(getRequestHeader(event, 'cookie') ?? '')
      const setCookieHeader = getResponseHeader(event, 'set-cookie') as string | string[] | undefined
      for (const header of splitCookiesString(setCookieHeader ?? [])) {
        const cookie = parseSetCookie(header, { decode: false })
        if (cookie) {
          const isRemoved = cookie.maxAge === undefined
            ? cookie.expires !== undefined && cookie.expires.getTime() <= Date.now()
            : cookie.maxAge <= 0
          cookies[cookie.name] = isRemoved ? undefined : cookie.value
        }
      }
      return cookies
    },
    write(name, value, attributes) {
      if (event.node.res.headersSent) {
        return
      }
      if (value === null) {
        deleteCookie(event, name, attributes)
      }
      else {
        setCookie(event, name, value, { ...attributes, encode: identity })
      }
    }
  }
}

/** @param event The current request, only available on the server */
export function createCookieJar(event: H3Event | undefined): CookieJar {
  if (import.meta.client) {
    return browserCookieJar
  }
  return event ? createServerCookieJar(event) : { read: () => ({}), write: () => {} }
}
