import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core'

export interface IWebDavHttpRequest {
  url: string
  method: string
  headers?: Record<string, string>
  data?: string
  disableRedirects?: boolean
}

export interface IWebDavHttpResponse {
  status: number
  headers: Record<string, string>
  data: any
}

interface WebDavHttpPlugin {
  request(options: IWebDavHttpRequest): Promise<IWebDavHttpResponse>
}

let plugin: WebDavHttpPlugin | null = null

/**
 * A request in the native app with any HTTP method. CapacitorHttp can't send
 * the WebDAV ones (PROPFIND, MKCOL) on Android, where HttpURLConnection
 * refuses them, so there it goes through the app's own WebDavHttpPlugin
 * (android/app/.../WebDavHttpPlugin.java). iOS' URLSession sends any method.
 */
export async function nativeWebDavRequest(options: IWebDavHttpRequest): Promise<IWebDavHttpResponse> {
  if (Capacitor.getPlatform() === 'android') {
    if (!plugin) {
      plugin = registerPlugin<WebDavHttpPlugin>('WebDavHttp')
    }
    return plugin.request(options)
  }
  return CapacitorHttp.request({
    url: options.url,
    method: options.method,
    headers: options.headers,
    responseType: 'text',
    disableRedirects: options.disableRedirects,
    ...(typeof options.data === 'string' && { data: options.data }),
  })
}
