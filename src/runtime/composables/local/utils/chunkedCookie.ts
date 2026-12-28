import { serialize } from 'cookie-es'
import { customRef } from 'vue'
import type { Ref } from 'vue'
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

function splitIntoChunks(value: string, chunkLength: number): string[] {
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
    .filter(key => key.startsWith(prefix) && /^\d+$/.test(key.slice(prefix.length)))
    .map(key => Number(key.slice(prefix.length)))
}

/** Reads a value stored across chunks. Returns `null` if there are no chunks or some of them are missing or malformed */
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
    const encoded = encodeURIComponent(value ?? '')
    return encoded.length > getMaxValueLength(name, attributes)
      // Reserve space for a two-digit index
      ? splitIntoChunks(encoded, getMaxValueLength(`${name}.00`, attributes))
      : []
  }

  return customRef(() => ({
    get: () => mainCookie.value ?? readChunks(jar.read(), name),
    set(value) {
      const chunks = getChunks(value)
      const mainValue = chunks.length > 0 ? null : value
      const storedCookies = jar.read()

      mainCookie.value = mainValue
      // `useCookie` does not write when its ref was empty already, but another tab may have stored a value since
      if (mainValue === null && storedCookies[name] !== undefined) {
        jar.write(name, null, attributes)
      }

      // Write all chunks even when only some have changed, otherwise they would expire at different times
      chunks.forEach((chunk, index) => jar.write(`${name}.${index}`, chunk, attributes))
      getChunkIndices(storedCookies, name)
        .filter(index => index >= chunks.length)
        .forEach(index => jar.write(`${name}.${index}`, null, attributes))
    }
  }))
}
