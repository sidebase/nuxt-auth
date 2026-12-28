import { parse, serialize } from 'cookie-es'
import { deleteCookie, getRequestHeader, setCookie } from 'h3'
import type { H3Event } from 'h3'
import type { CookieOptions as NuxtCookieOptions } from '#app'

export type CookieAttributes = Pick<NuxtCookieOptions, 'domain' | 'httpOnly' | 'maxAge' | 'path' | 'sameSite' | 'secure'>

/** Cookie values by name, exactly as they are stored (not decoded) */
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

export const browserCookieJar: CookieJar = {
  read: () => parseRawCookies(document.cookie),
  write(name, value, attributes) {
    document.cookie = serialize(name, value ?? '', {
      ...attributes,
      ...(value === null ? { maxAge: 0 } : {}),
      encode: identity
    })
  }
}

/** Cookies as the browser will have them after the response, by request */
const requestCookies = new WeakMap<H3Event, RawCookies>()

function createServerCookieJar(event: H3Event): CookieJar {
  function read() {
    let cookies = requestCookies.get(event)
    if (!cookies) {
      cookies = parseRawCookies(getRequestHeader(event, 'cookie') ?? '')
      requestCookies.set(event, cookies)
    }
    return cookies
  }

  return {
    read: () => ({ ...read() }),
    write(name, value, attributes) {
      if (event.node.res.headersSent) {
        return
      }
      if (value === null) {
        deleteCookie(event, name, attributes)
        delete read()[name]
      }
      else {
        setCookie(event, name, value, { ...attributes, encode: identity })
        read()[name] = value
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
