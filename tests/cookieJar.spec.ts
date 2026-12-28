import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { appendHeader, createEvent } from 'h3'
import { describe, expect, it } from 'vitest'
import { createCookieJar } from '../src/runtime/composables/local/utils/cookieJar'

function createRequest(cookie: string) {
  const request = new IncomingMessage(new Socket())
  request.headers.cookie = cookie
  return createEvent(request, new ServerResponse(request))
}

describe('createCookieJar on the server', () => {
  it('reads request cookies as they are stored', () => {
    const jar = createCookieJar(createRequest('a=1%202; b=%C3'))
    expect(jar.read()).toEqual({ a: '1%202', b: '%C3' })
  })

  it('reads what was written before in the same request', () => {
    const event = createRequest('a=1; b=2')
    createCookieJar(event).write('a', 'x%20y', { path: '/', maxAge: 60 })
    createCookieJar(event).write('b', null, { path: '/', maxAge: 60 })

    const { a, b } = createCookieJar(event).read()
    expect(a).toBe('x%20y')
    expect(b).toBeUndefined()
    expect(event.node.res.getHeader('set-cookie')).toEqual(['a=x%20y; Max-Age=60; Path=/', 'b=; Max-Age=0; Path=/'])
  })

  it('considers cookies proxied from the backend', () => {
    const event = createRequest('a=1; b=2; c=3')
    appendHeader(event, 'set-cookie', 'a=proxied%20value; Path=/; HttpOnly')
    appendHeader(event, 'set-cookie', 'b=; Expires=Thu, 01 Jan 1970 00:00:00 GMT')

    const { a, b, c } = createCookieJar(event).read()
    expect([a, b, c]).toEqual(['proxied%20value', undefined, '3'])
  })

  it('does nothing without a request', () => {
    const jar = createCookieJar(undefined)
    jar.write('a', '1', {})
    expect(jar.read()).toEqual({})
  })
})
