import { IAccountData } from './interfaces/AccountStorage'
import Logger from './Logger'

/**
 * Sync methods that authenticate via OAuth.
 *
 * Their refresh tokens are issued to a specific client_id and we necessarily use
 * a different client_id in the browser extension than in the mobile app (see
 * google-api.credentials.json / dropbox-api.credentials.json). Thus, a refresh token
 * cannot be carried over from one platform to another: the token endpoint
 * answers such a request with `unauthorized_client`, which surfaces as E018.
 */
export const OAUTH_ACCOUNT_TYPES = ['google-drive', 'dropbox']

export function isOAuthAccount(data: IAccountData): boolean {
  return OAUTH_ACCOUNT_TYPES.includes(data.type)
}

/**
 * Whether this profile still needs the user to connect their account before it
 * can sync -- notably the case for OAuth profiles that were just imported.
 */
export function needsAuthorization(data: IAccountData): boolean {
  return isOAuthAccount(data) && !data.refreshToken
}

export interface IAuthorization {
  // eslint-disable-next-line camelcase
  refresh_token: string
  username: string
}

/**
 * Run an adapter's OAuth login and leave a trace of how it went in the debug
 * log. Rejects if the login yields no refresh token, so that callers never
 * mistake it for a success. Never logs the token itself.
 */
export async function runAuthorization(
  service: string,
  login: () => Promise<Partial<IAuthorization> | null>,
  createMissingTokenError: () => Error
): Promise<IAuthorization> {
  Logger.log(`Login with ${service}: started`)
  try {
    const result = await login()
    if (!result || !result.refresh_token) {
      Logger.log(`Login with ${service}: received no refresh token`)
      throw createMissingTokenError()
    }
    Logger.log(`Login with ${service}: received a refresh token`)
    return { refresh_token: result.refresh_token, username: result.username || '' }
  } catch (e) {
    // The native OAuth plugin puts the details of a failure into `code`
    const code = e && e.code ? ` (${e.code})` : ''
    Logger.log(`Login with ${service} failed: ${(e && e.message) || e}${code}`)
    throw e
  }
}
