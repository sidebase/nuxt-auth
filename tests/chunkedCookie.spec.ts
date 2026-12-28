import { describe, expect, it } from 'vitest'
import { customRef, ref } from 'vue'
import { createChunkedCookie, getMaxValueLength, readChunks } from '../src/runtime/composables/local/utils/chunkedCookie'
import type { CookieJar } from '../src/runtime/composables/local/utils/cookieJar'

const NAME = 'auth.token'
const ATTRIBUTES = { path: '/', maxAge: 1800, sameSite: 'lax' } as const
/** Reserves space for the quotes `useCookie` may add (`%22`) */
const MAX_MAIN_LENGTH = getMaxValueLength(NAME, ATTRIBUTES) - 6
const CHUNK_LENGTH = getMaxValueLength(`${NAME}.00`, ATTRIBUTES)

/** Cookies shared between tabs. Remembers which cookies were written */
function createJar(initial: Record<string, string> = {}) {
  const cookies = new Map(Object.entries(initial))
  const written: string[] = []
  const jar: CookieJar = {
    read: () => Object.fromEntries(cookies),
    write(name, value) {
      written.push(name)
      if (value === null) {
        cookies.delete(name)
      }
      else {
        cookies.set(name, value)
      }
    }
  }
  return { cookies, written, jar }
}

/** Mimics `useCookie`: the value is read once, and is only written when the ref has changed */
function openTab({ cookies, jar }: ReturnType<typeof createJar>) {
  const stored = cookies.get(NAME)
  let current: string | null | undefined = stored === undefined ? null : decodeURIComponent(stored)
  const mainCookie = customRef<string | null | undefined>(() => ({
    get: () => current,
    set(value) {
      if (value === current) {
        return
      }
      current = value
      if (value === null || value === undefined) {
        cookies.delete(NAME)
      }
      else {
        cookies.set(NAME, encodeURIComponent(value))
      }
    }
  }))
  return createChunkedCookie(NAME, mainCookie, jar, ATTRIBUTES)
}

const long = (chunks: number, char = 'x') => char.repeat(CHUNK_LENGTH * chunks)

describe('createChunkedCookie', () => {
  it('stores values that fit in a single cookie', () => {
    const storage = createJar()
    const cookie = openTab(storage)
    const longestValue = 'x'.repeat(MAX_MAIN_LENGTH)

    cookie.value = longestValue

    expect(Object.fromEntries(storage.cookies)).toEqual({ [NAME]: longestValue })
    expect(storage.written).toEqual([])
    expect(cookie.value).toBe(longestValue)
  })

  it('splits values that do not fit across several cookies', () => {
    const storage = createJar()
    const cookie = openTab(storage)
    const value = 'x'.repeat(getMaxValueLength(NAME, ATTRIBUTES) + 1)

    cookie.value = value

    expect([...storage.cookies.keys()]).toEqual([`${NAME}.0`, `${NAME}.1`])
    expect(cookie.value).toBe(value)
    expect(openTab(storage).value).toBe(value)
  })

  it('keeps every cookie within the browser limit', () => {
    const attributes = { ...ATTRIBUTES, domain: 'some.long.subdomain.example.com', secure: true, httpOnly: true }
    const serialized = '=; Max-Age=1800; Domain=some.long.subdomain.example.com; Path=/; HttpOnly; Secure; SameSite=Lax'

    expect(NAME.length + serialized.length + getMaxValueLength(NAME, attributes)).toBe(4093)
  })

  it('measures and splits the encoded value', () => {
    const storage = createJar()
    const cookie = openTab(storage)
    // 6 characters per letter when encoded, chunk borders end up within encoded characters
    const value = 'ü'.repeat(1000)

    cookie.value = value

    expect([...storage.cookies.keys()]).toEqual([`${NAME}.0`, `${NAME}.1`])
    expect(openTab(storage).value).toBe(value)
  })

  it('switches between single and chunked cookies', () => {
    const storage = createJar({ [NAME]: 'short' })
    const cookie = openTab(storage)

    cookie.value = long(3)
    expect([...storage.cookies.keys()]).toEqual([`${NAME}.0`, `${NAME}.1`, `${NAME}.2`])

    cookie.value = long(2, 'y')
    expect([...storage.cookies.keys()]).toEqual([`${NAME}.0`, `${NAME}.1`])
    expect(cookie.value).toBe(long(2, 'y'))

    cookie.value = 'short'
    expect(Object.fromEntries(storage.cookies)).toEqual({ [NAME]: 'short' })

    cookie.value = null
    expect(storage.cookies.size).toBe(0)
    expect(cookie.value).toBeNull()
  })

  it('writes all chunks even when only the last one has changed', () => {
    const storage = createJar()
    const cookie = openTab(storage)
    cookie.value = `${long(1)}first`
    storage.written.length = 0

    cookie.value = `${long(1)}second`

    expect(storage.written).toEqual([`${NAME}.0`, `${NAME}.1`])
  })

  it('does not write chunks again when the value is stored already', () => {
    const storage = createJar()
    const cookies = [openTab(storage), openTab(storage), openTab(storage)]

    cookies.forEach((cookie) => {
      cookie.value = long(2)
    })

    expect(storage.written).toEqual([`${NAME}.0`, `${NAME}.1`])
  })

  it('splits strings that `useCookie` would escape as JSON', () => {
    const storage = createJar()
    // Fits when only URI-encoded, but not with the additional escaping
    const value = JSON.stringify(Array.from({ length: 370 }).fill('a'))
    expect(encodeURIComponent(value).length).toBeLessThan(MAX_MAIN_LENGTH)

    openTab(storage).value = value

    expect(storage.cookies.has(NAME)).toBe(false)
    expect(openTab(storage).value).toBe(value)
  })

  it('throws when the cookie name leaves no space for the value', () => {
    const { jar } = createJar()
    const cookie = createChunkedCookie('n'.repeat(4093), ref(null), jar, ATTRIBUTES)

    expect(() => {
      cookie.value = 'token'
    }).toThrow('too long')
  })

  it('removes incomplete chunks, but no other cookies', () => {
    const otherCookies = { [`${NAME}.other`]: 'kept', [`${NAME}.01`]: 'kept', [`${NAME}s.0`]: 'kept' }
    const storage = createJar({ ...otherCookies, [`${NAME}.0`]: 'a', [`${NAME}.2`]: 'b', [`${NAME}.12`]: 'c' })

    expect(openTab(storage).value).toBeNull()
    expect(Object.fromEntries(storage.cookies)).toEqual(otherCookies)

    openTab(storage).value = long(2)
    expect(openTab(storage).value).toBe(long(2))
  })

  // Tabs share the cookies, but do not know what other tabs have stored
  describe('with several tabs', () => {
    it.each([
      ['short', long(2)],
      [long(2), long(3)],
      [long(2), 'short'],
      ['short', 'other']
    ])('removes everything another tab has stored', (initialValue, otherTabValue) => {
      const storage = createJar()
      const tabA = openTab(storage)
      tabA.value = initialValue
      openTab(storage).value = otherTabValue

      tabA.value = null

      expect(storage.cookies.size).toBe(0)
    })

    it('replaces everything another tab has stored', () => {
      const storage = createJar()
      const tabA = openTab(storage)
      tabA.value = long(2)

      openTab(storage).value = long(3)
      tabA.value = long(2, 'y')
      expect(openTab(storage).value).toBe(long(2, 'y'))

      openTab(storage).value = 'short'
      tabA.value = long(2, 'z')
      expect(openTab(storage).value).toBe(long(2, 'z'))
    })

    it('reads chunks another tab has stored', () => {
      const storage = createJar()
      const tabA = openTab(storage)
      openTab(storage).value = long(2)

      expect(tabA.value).toBe(long(2))
    })
  })
})

describe('readChunks', () => {
  it('joins the chunks by index and decodes the result', () => {
    const cookies = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`${NAME}.${10 - i}`, `${10 - i},`]))
    expect(readChunks(cookies, NAME)).toBe('0,1,2,3,4,5,6,7,8,9,10,')
    // The encoded character is split between the chunks
    expect(readChunks({ [`${NAME}.0`]: 'a%C3%', [`${NAME}.1`]: 'BC%20b' }, NAME)).toBe('aü b')
  })

  it.each([
    ['there are no chunks', { [NAME]: 'single' }],
    ['the first chunk is missing', { [`${NAME}.1`]: 'b' }],
    ['a chunk in between is missing', { [`${NAME}.0`]: 'a', [`${NAME}.2`]: 'c' }],
    ['the value is malformed', { [`${NAME}.0`]: 'broken%E' }]
  ])('returns null when %s', (_, cookies) => {
    expect(readChunks(cookies, NAME)).toBeNull()
  })
})
