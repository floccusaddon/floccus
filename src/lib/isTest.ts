// A function, not a constant: the native app runs its tests on the hash route
// #/test, which the Appium runner navigates to in the already running app --
// after this module has been loaded. The browser test page has 'test' in its
// path.
export function isTest(): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  const { pathname, hash } = window.location
  return pathname.includes('test') || hash.startsWith('#/test')
}
