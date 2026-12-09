/** The auth endpoint answered successfully, but not with the data the module expects. */
export class NuxtAuthUnexpectedResponseError extends Error {
  override name = 'NuxtAuthUnexpectedResponseError'
}

/** The module configuration makes the request impossible, e.g. it would recurse into the auth endpoint. */
export class NuxtAuthFetchConfigurationError extends Error {
  override name = 'NuxtAuthFetchConfigurationError'
}
