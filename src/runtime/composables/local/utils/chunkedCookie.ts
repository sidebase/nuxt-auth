import { parse } from 'cookie-es'
import { computed, effectScope, shallowReactive } from 'vue'
import type { Ref, WritableComputedRef } from 'vue'

/**
 * Browsers only guarantee 4096 bytes per cookie, which includes the name and its attributes.
 * The values mirror the chunking done by NextAuth/Auth.js.
 *
 * @see https://github.com/nextauthjs/next-auth/blob/v4/packages/next-auth/src/core/lib/cookie.ts
 */
const ALLOWED_COOKIE_SIZE = 4096
const ESTIMATED_EMPTY_COOKIE_SIZE = 163
export const COOKIE_CHUNK_SIZE = ALLOWED_COOKIE_SIZE - ESTIMATED_EMPTY_COOKIE_SIZE

/** Options for chunk cookies: values are stored pre-encoded, so they are written and read as-is */
export const RAW_COOKIE_CODEC = {
  encode: (value: string) => value,
  decode: (value: string) => value
}

export function getChunkCookieName(name: string, index: number): string {
  return `${name}.${index}`
}

export function splitIntoChunks(value: string, chunkSize = COOKIE_CHUNK_SIZE): string[] {
  const chunks: string[] = []
  for (let i = 0; i < value.length; i += chunkSize) {
    chunks.push(value.slice(i, i + chunkSize))
  }
  return chunks
}

/** Joins chunks, starting from the first one and until one is missing. Returns `null` if there are none or they are malformed */
function joinChunks(getChunk: (index: number) => string | null | undefined): string | null {
  let encoded = ''
  for (let index = 0, chunk = getChunk(0); chunk; chunk = getChunk(++index)) {
    encoded += chunk
  }
  if (!encoded) {
    return null
  }

  try {
    return decodeURIComponent(encoded)
  }
  catch {
    // Chunks are malformed (e.g. one of them is missing)
    return null
  }
}

/** Reads a value stored in chunks directly from a cookie string, e.g. `document.cookie` */
export function readChunksFromCookieString(cookieString: string, name: string): string | null {
  const cookies = parse(cookieString, {
    filter: key => key.startsWith(`${name}.`),
    decode: RAW_COOKIE_CODEC.decode
  })
  return joinChunks(index => cookies[getChunkCookieName(name, index)])
}

/**
 * Creates a cookie with the given name.
 * - The main cookie (`isChunk: false`) must use the default cookie encoding;
 * - Chunk cookies (`isChunk: true`) must use {@link RAW_COOKIE_CODEC}.
 */
export type CookieFactory = (name: string, isChunk: boolean) => Ref<string | null | undefined>

/**
 * A cookie-backed ref which transparently splits values that do not fit into a single cookie.
 *
 * Values that fit are stored in the cookie `name` exactly like before.
 * Larger values are URI-encoded and stored across `name.0`, `name.1`, ... (like Auth.js does),
 * while the cookie `name` is removed. Chunks which are no longer needed get removed as well.
 */
export function createChunkedCookie(
  name: string,
  createCookie: CookieFactory,
  chunkSize = COOKIE_CHUNK_SIZE
): WritableComputedRef<string | null> {
  const mainCookie = createCookie(name, false)

  // Chunks can be created outside of the component setup, the scope ensures they still get disposed with the component
  const scope = effectScope()
  const chunkCookies = shallowReactive<Ref<string | null | undefined>[]>([])

  /** Picks up existing chunks which are not tracked yet */
  function discoverChunks() {
    while (true) {
      const chunkScope = scope.run(() => effectScope())!
      const chunkCookie = chunkScope.run(() => createCookie(getChunkCookieName(name, chunkCookies.length), true))!
      if (!chunkCookie.value) {
        chunkScope.stop()
        break
      }
      chunkCookies.push(chunkCookie)
    }
  }
  discoverChunks()

  function writeChunks(chunks: string[]) {
    // Another tab may have stored more chunks since, they need to be overwritten or removed
    discoverChunks()

    while (chunkCookies.length < chunks.length) {
      const index = chunkCookies.length
      chunkCookies.push(scope.run(() => createCookie(getChunkCookieName(name, index), true))!)
    }
    chunkCookies.forEach((chunkCookie, index) => {
      chunkCookie.value = chunks[index] ?? null
    })
  }

  return computed({
    get() {
      return mainCookie.value ?? joinChunks(index => chunkCookies[index]?.value)
    },
    set(value) {
      const encoded = value === null || value === undefined ? null : encodeURIComponent(value)

      if (encoded === null || encoded.length <= chunkSize) {
        mainCookie.value = value ?? null
        writeChunks([])
      }
      else {
        mainCookie.value = null
        writeChunks(splitIntoChunks(encoded, chunkSize))
      }
    }
  })
}
