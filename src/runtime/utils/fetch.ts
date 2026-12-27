import { resolveApiUrlPath } from './url'
import { ERROR_PREFIX } from './logger'
import { NuxtAuthFetchConfigurationError } from './error'
import { useRequestEvent, useRuntimeConfig } from '#imports'
import type { useNuxtApp } from '#imports'
import { callWithNuxt } from '#app/nuxt'
import type { H3Event } from 'h3'

export async function _fetch<T>(
  nuxt: ReturnType<typeof useNuxtApp>,
  path: string,
  fetchOptions: Parameters<typeof $fetch>[1] = {},
  proxyCookies = false
): Promise<T> {
  // This fixes https://github.com/sidebase/nuxt-auth/issues/927
  const runtimeConfigOrPromise = callWithNuxt(nuxt, useRuntimeConfig)
  const runtimeConfig = runtimeConfigOrPromise instanceof Promise
    ? await runtimeConfigOrPromise
    : runtimeConfigOrPromise

  const joinedPath = resolveApiUrlPath(path, runtimeConfig)

  // Prevent callback recursion when doing internal routing
  if (runtimeConfig.public.auth.disableInternalRouting === false) {
    const currentPath = nuxt.ssrContext?.event?.path
    if (currentPath?.startsWith(joinedPath)) {
      console.error(`${ERROR_PREFIX} Recursion detected at ${joinedPath}. Have you set the correct \`auth.baseURL\`?`)
      throw new NuxtAuthFetchConfigurationError('Server configuration error')
    }
  }

  // Always include cookies to the request on browser by default
  // https://github.com/sidebase/nuxt-auth/issues/1063
  if (!fetchOptions.credentials) {
    fetchOptions.credentials = 'include'
  }

  // Add browser cookies to the request on server when `proxyCookies` param is set
  let event: H3Event | undefined
  if (import.meta.server && proxyCookies) {
    const fetchOptionsHeaders = new Headers(fetchOptions.headers ?? {})

    event = await callWithNuxt(nuxt, useRequestEvent)

    // Only set when headers were not set already
    if (event && fetchOptionsHeaders.get('cookie') === null) {
      const cookies = event.node.req.headers.cookie
      if (cookies) {
        fetchOptionsHeaders.set('cookie', cookies)
        fetchOptions.headers = fetchOptionsHeaders
      }
    }
  }

  // Adapted from https://nuxt.com/docs/getting-started/data-fetching#pass-cookies-from-server-side-api-calls-on-ssr-response
  // Errors are not caught here: callers rely on the original `FetchError` and its `data`
  return $fetch.raw(joinedPath, fetchOptions).then((res) => {
    if (import.meta.server && proxyCookies && event) {
      const cookies = res.headers.getSetCookie()
      event.node.res.appendHeader('set-cookie', cookies)
    }

    return res._data as T
  })
}
