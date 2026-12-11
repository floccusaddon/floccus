function isWebUrl(str) {
  try {
    const url = new URL(str)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch (e) {
    return false
  }
}

/**
 * Check that the supplied string is a valid URL. If not, look for a
 * URL at the end of the string, to match the input we see from the
 * Share action in some apps.
 */
export function findUrl(url) {
  try {
    // If we can parse this string as a URL, we are done.
    // eslint-disable-next-line no-new
    new URL(url)
    return url
  } catch (e1) {
    // noop
  }
  // If not, see whether we can find a URL at the end of this string.
  // This happens e.g. when we share from the Amazon Shopping app.
  const lastWord = url.trim().split(' ').slice(-1)[0]
  try {
    // eslint-disable-next-line no-new
    new URL(lastWord)
    // The last word is a URL - return it
    return lastWord
  } catch (e2) {
    // noop
  }
  const indexOfHttp = url.lastIndexOf('http')
  if (indexOfHttp > 0) {
    const couldBeUrl = url.substring(indexOfHttp)
    try {
      // eslint-disable-next-line no-new
      new URL(couldBeUrl)
      return couldBeUrl
    } catch (e3) {
      // noop
    }
  }
  // We didn't find a valid URL - return our input unchanged
  return url
}

/**
 * Find the URLs in a shared text. Sharing several tabs from Firefox for
 * Android sends a single text with one URL per line, which the URL parser
 * would happily accept as one URL, because it drops line breaks.
 */
export function extractSharedUrls(text) {
  if (!text) {
    return []
  }
  const urls = text.split(/\s+/).filter(isWebUrl)
  if (urls.length > 1) {
    return [...new Set(urls)]
  }
  return [findUrl(text.trim())]
}

// Schemes that are written without `//` and would otherwise be mistaken for
// a host, e.g. `mailto:me@example.com`
const SCHEMES_WITHOUT_SLASHES = /^(javascript|data|mailto|about|tel|sms|(web|ext)\+[a-z]+):/i
// Something with `://` already has its scheme
const SCHEME_WITH_SLASHES = /^[a-z][a-z0-9+.-]*:\/\//i
// `example.com`, `localhost`, `192.168.0.1` or `[::1]`, optionally with a port
const HOST = /^(localhost|[^\s.:/?#@]+(\.[^\s.:/?#@]+)+|\[[0-9a-f:.]+\])(:\d+)?$/i

function parses(url) {
  try {
    // eslint-disable-next-line no-new
    new URL(url)
    return true
  } catch (e) {
    return false
  }
}

/**
 * Complete a URL typed by the user: a bare host like `example.com/page` gets
 * `https://` in front (#2450). Note that the URL parser alone can't tell
 * these apart, because it reads `localhost:8080` or `example.com:8080/foo`
 * as a URL with the scheme `localhost:` or `example.com:`.
 *
 * @param {string} input
 * @return {string|null} the URL to store, or null if it isn't one
 */
export function completeUrl(input) {
  if (typeof input !== 'string') {
    return null
  }
  const url = input.trim()
  if (!url) {
    return null
  }
  // Bookmarklets may well contain spaces
  if (SCHEME_WITH_SLASHES.test(url) || SCHEMES_WITHOUT_SLASHES.test(url)) {
    return parses(url) ? url : null
  }
  const host = url.split(/[/?#]/)[0]
  if (HOST.test(host) && !/\s/.test(url) && parses('https://' + url)) {
    return 'https://' + url
  }
  // Any other scheme, e.g. `magnet:?xt=...`
  return parses(url) ? url : null
}
