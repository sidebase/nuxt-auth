import { serialize } from 'cookie-es'
import { customRef } from 'vue'
import type { Ref } from 'vue'
import { ERROR_PREFIX } from '../../../utils/logger'
import type { CookieAttributes, CookieJar, RawCookies } from './cookieJar'

/**
 * The lowest limit across browsers (Safari), others allow 4096 bytes.
 * Includes the name, the value and the attributes of a cookie.
 */
const MAX_COOKIE_SIZE = 4093

/** How long an encoded value can be to still fit into the cookie `name` */
export function getMaxValueLength(name: string, attributes: CookieAttributes): number {
  return MAX_COOKIE_SIZE - serialize(name, '', attributes).length
}

/** Encodes a value like `useCookie` does by default: strings that would be parsed as JSON get wrapped in quotes */
function encodeLikeUseCookie(value: string): string {
  try {
    if (typeof JSON.parse(value) !== 'string') {
      return encodeURIComponent(JSON.stringify(value))
    }
  }
  catch {
    // Not JSON, this is the case for most tokens
  }
  return encodeURIComponent(value)
}

function splitIntoChunks(value: string, chunkLength: number): string[] {
  if (chunkLength <= 0) {
    throw new Error(`${ERROR_PREFIX} the name and attributes of the token cookie are too long`)
  }
  const chunks: string[] = []
  for (let i = 0; i < value.length; i += chunkLength) {
    chunks.push(value.slice(i, i + chunkLength))
  }
  return chunks
}

/** Returns indices of all stored chunks, in no particular order and possibly with gaps */
function getChunkIndices(cookies: RawCookies, name: string): number[] {
  const prefix = `${name}.`
  return Object.keys(cookies)
    .filter(key => key.startsWith(prefix) && cookies[key] !== undefined && /^(?:0|[1-9]\d*)$/.test(key.slice(prefix.length)))
    .map(key => Number(key.slice(prefix.length)))
}

/**
 * Reads a value stored across chunks. Returns `null` if there are no chunks, there is a gap or the value is malformed.
 * A missing last chunk cannot be detected.
 */
export function readChunks(cookies: RawCookies, name: string): string | null {
  const { length } = getChunkIndices(cookies, name)
  const chunks = Array.from({ length }, (_, index) => cookies[`${name}.${index}`])
  if (length === 0 || chunks.includes(undefined)) {
    return null
  }

  try {
    return decodeURIComponent(chunks.join(''))
  }
  catch {
    return null
  }
}

/**
 * A cookie ref which splits values that do not fit into a single cookie.
 *
 * Values that fit are stored in `mainCookie`, the `useCookie` ref for `name`. Larger values are URI-encoded and stored
 * across `name.0`, `name.1`, ... (like Auth.js does), while the main cookie is removed.
 *
 * Chunks only make sense together, and other tabs or the server can change them at any time.
 * They are therefore always read from and written to the `jar` as a whole, without keeping them in memory.
 */
export function createChunkedCookie(
  name: string,
  mainCookie: Ref<string | null | undefined>,
  jar: CookieJar,
  attributes: CookieAttributes
): Ref<string | null> {
  function getChunks(value: string | null): string[] {
    if (value === null) {
      return []
    }
    return encodeLikeUseCookie(value).length > getMaxValueLength(name, attributes)
      // Reserve space for a two-digit index
      ? splitIntoChunks(encodeURIComponent(value), getMaxValueLength(`${name}.00`, attributes))
      : []
  }

  function removeChunks(cookies: RawCookies, startIndex: number) {
    getChunkIndices(cookies, name)
      .filter(index => index >= startIndex)
      .forEach(index => jar.write(`${name}.${index}`, null, attributes))
  }

  // Clean up incomplete chunks, as no one would do it on sign-out when there is no token.
  // Not on the server: another tab may sign in before the response arrives, which would then remove its chunks.
  if (!import.meta.server) {
    const storedCookies = jar.read()
    if (readChunks(storedCookies, name) === null) {
      removeChunks(storedCookies, 0)
    }
  }

  return customRef(() => ({
    get: () => mainCookie.value ?? readChunks(jar.read(), name),
    set(value) {
      const chunks = getChunks(value)
      const storedCookies = jar.read()

      // `useCookie` does not write when its ref is empty already, but another tab may have stored a value since.
      // On the server there are no other tabs, and `useCookie` only writes the final value.
      if (
        !import.meta.server
        && (value === null || chunks.length > 0)
        && (mainCookie.value ?? null) === null
        && storedCookies[name] !== undefined
      ) {
        jar.write(name, null, attributes)
      }
      mainCookie.value = chunks.length > 0 ? null : value

      // Write all chunks even when only some have changed, otherwise they would expire at different times.
      // Nothing to do when the same value is stored already, e.g. by another `useAuthState` call.
      if (chunks.length > 0 && readChunks(storedCookies, name) !== value) {
        chunks.forEach((chunk, index) => jar.write(`${name}.${index}`, chunk, attributes))
      }
      removeChunks(storedCookies, chunks.length)
    }
  }))
}
