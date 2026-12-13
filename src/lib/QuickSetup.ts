/**
 * The pre-canned setups of the new-profile view's quick setup: a use case
 * plus a service decide every setting except the credentials and, in the
 * browser, the local folder.
 *
 * The server locations are fixed on purpose. Running the same use case with
 * the same service on a second device has to end up at the same place as on
 * the first, and the tab viewer has to find what the tab profiles wrote.
 */

export type TQuickUseCase =
  | 'bookmarks' // sync a bookmarks folder (merge)
  | 'tabs' // merge the open tabs of all devices
  | 'tabsBackup' // upload this device's tabs into a folder of its own
  | 'tabsByHand' // tabs only move with "push up once" / "pull down once"
  | 'tabsViewer' // download everybody's tabs into a bookmarks folder

export const QUICK_USE_CASES: TQuickUseCase[] = ['bookmarks', 'tabs', 'tabsBackup', 'tabsByHand', 'tabsViewer']

/** The use cases that sync this browser's tabs (and so exist in the browser only) */
export const TAB_USE_CASES: TQuickUseCase[] = ['tabs', 'tabsBackup', 'tabsByHand']

const ALL_SERVICES = ['nextcloud-bookmarks', 'linkwarden', 'karakeep', 'webdav', 's3', 'git', 'google-drive', 'dropbox']

/** The file services that can encrypt their file with a passphrase (git can't) */
export const ENCRYPTABLE_SERVICES = ['webdav', 's3', 'google-drive', 'dropbox']

/**
 * The tabs that all devices share ("tabs", "tabsByHand"): every top-level
 * folder in there is a window
 */
export const TABS_FILE = 'tabs.xbel'
export const TABS_NEXTCLOUD_FOLDER = '/Tabs'
export const TABS_COLLECTION = 'Floccus Tabs'

/**
 * The per-device tab backups ("tabsBackup") and what "tabsViewer" shows: one
 * top-level folder per device. Kept apart from the shared tabs, whose profiles
 * would otherwise open every device's backup as windows of their own.
 */
export const DEVICE_TABS_FILE = 'device-tabs.xbel'
export const DEVICE_TABS_NEXTCLOUD_FOLDER = '/Device tabs'
export const DEVICE_TABS_COLLECTION = 'Floccus Device Tabs'

export function getQuickUseCases(isBrowser: boolean): TQuickUseCase[] {
  return isBrowser ? QUICK_USE_CASES : QUICK_USE_CASES.filter(u => !TAB_USE_CASES.includes(u))
}

/**
 * The services a use case can be set up with. Karakeep keeps neither the
 * order nor non-http(s) links, both of which matter for tabs. Git records a
 * commit for every sync that changes something, and tabs change all the time.
 */
export function getQuickServices(useCase: TQuickUseCase): string[] {
  if (useCase === 'bookmarks') {
    return ALL_SERVICES
  }
  return ALL_SERVICES.filter(s => s !== 'karakeep' && s !== 'git')
}

/**
 * A device name as a folder name: the folder-based services would read a
 * slash as a nested folder.
 */
export function sanitizeDeviceName(name: string): string {
  return name.replace(/\//g, '-').trim()
}

/**
 * Where on the server a use case keeps its bookmarks
 */
export function getQuickServerLocation(useCase: TQuickUseCase, service: string, deviceName = ''): Record<string, string> {
  if (useCase === 'bookmarks') {
    switch (service) {
      case 'nextcloud-bookmarks':
        return { serverRoot: '' }
      case 'linkwarden':
      case 'karakeep':
        return { serverFolder: 'Floccus' }
      default:
        return { bookmark_file: 'bookmarks.xbel', bookmark_file_folder: '' }
    }
  }
  if (useCase === 'tabs' || useCase === 'tabsByHand') {
    switch (service) {
      case 'nextcloud-bookmarks':
        return { serverRoot: TABS_NEXTCLOUD_FOLDER }
      case 'linkwarden':
        return { serverFolder: TABS_COLLECTION }
      default:
        return { bookmark_file: TABS_FILE, bookmark_file_folder: '' }
    }
  }
  // tabsBackup writes its own device's folder, tabsViewer reads all of them
  const device = useCase === 'tabsBackup' ? sanitizeDeviceName(deviceName) : ''
  switch (service) {
    case 'nextcloud-bookmarks':
      return { serverRoot: device ? `${DEVICE_TABS_NEXTCLOUD_FOLDER}/${device}` : DEVICE_TABS_NEXTCLOUD_FOLDER }
    case 'linkwarden':
      return { serverFolder: device ? `${DEVICE_TABS_COLLECTION}/${device}` : DEVICE_TABS_COLLECTION }
    default:
      // One file, in which the profile owns only its device's folder
      return { bookmark_file: DEVICE_TABS_FILE, bookmark_file_folder: device ? `/${device}` : '' }
  }
}

export interface IQuickSyncBehavior {
  strategy: 'default' | 'slave' | 'overwrite'
  enabled: boolean
  syncIntervalEnabled: boolean
  syncOnStartupEnabled: boolean
  // whether a profile syncing a folder above this one's syncs it, too
  nestedSync: boolean
}

/**
 * When and in which direction a use case syncs; the tab setups follow the
 * recommendations of the tabs guide.
 */
export function getQuickSyncBehavior(useCase: TQuickUseCase, isBrowser: boolean): IQuickSyncBehavior {
  switch (useCase) {
    case 'tabsBackup':
      // A browser starting with an empty window after a crash would upload
      // that window right away and overwrite the backup
      return { strategy: 'overwrite', enabled: false, syncIntervalEnabled: true, syncOnStartupEnabled: false, nestedSync: true }
    case 'tabsByHand':
      return { strategy: 'default', enabled: false, syncIntervalEnabled: false, syncOnStartupEnabled: false, nestedSync: true }
    case 'tabsViewer':
      // Changing a downloaded copy only gets the change undone, so there is
      // nothing to sync on change.
      // A bookmarks profile syncing a folder above the viewer's would upload
      // the downloaded tabs into its own bookmarks, so it has to skip it
      return {
        strategy: 'slave',
        enabled: !isBrowser,
        syncIntervalEnabled: isBrowser,
        syncOnStartupEnabled: true,
        nestedSync: false,
      }
    default:
      return { strategy: 'default', enabled: true, syncIntervalEnabled: isBrowser, syncOnStartupEnabled: false, nestedSync: true }
  }
}

/**
 * A default device name for the tab backup, e.g. "Firefox on Linux"
 */
export function guessDeviceName(userAgent: string): string {
  const browsers: [RegExp, string][] = [
    [/Edg\//, 'Edge'],
    [/OPR\//, 'Opera'],
    [/Vivaldi/, 'Vivaldi'],
    [/Firefox\//, 'Firefox'],
    [/Chrome\//, 'Chrome'],
    [/Safari\//, 'Safari'],
  ]
  const systems: [RegExp, string][] = [
    [/Android/, 'Android'],
    [/iPhone|iPad/, 'iOS'],
    [/Windows/, 'Windows'],
    [/Mac OS X|Macintosh/, 'macOS'],
    [/CrOS/, 'ChromeOS'],
    [/Linux/, 'Linux'],
  ]
  const browser = browsers.find(([re]) => re.test(userAgent))?.[1] || 'Browser'
  const system = systems.find(([re]) => re.test(userAgent))?.[1]
  return system ? `${browser} on ${system}` : browser
}
