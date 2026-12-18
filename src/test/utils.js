/* global IS_BROWSER */
import chai from 'chai'
import NullCacheStore from '../lib/NullCacheStore'
import chaiAsPromised from 'chai-as-promised'
import { Bookmark, Folder } from '../lib/Tree'
import Logger from '../lib/Logger'
import FakeAdapter from '../lib/adapters/Fake'
import random from 'random'
import seedrandom from 'seedrandom'
import FakeNcBookmarksAdapter from '../lib/adapters/FakeNcBookmarks'
import FakeFileSnapshotAdapter from '../lib/adapters/FakeFileSnapshot'

const DEFAULT_SEED = Math.random() + ''

// Use a dedicated Random instance for the test suite so its state can't be
// poisoned by anything else that imports `random` (chai, libraries, leaked
// callers from prior tests). Reset via seedTestRandom(SEED) in beforeEach.
export const testRandom = random.clone(seedrandom(DEFAULT_SEED))
export function seedTestRandom(seed) {
  testRandom.use(seedrandom(seed))
}

function getSearchParams() {
  if (typeof window !== 'undefined' && window.location?.href) {
    return new URL(window.location.href).searchParams
  }
  return new URLSearchParams()
}

function getProcessEnv(name) {
  if (typeof process === 'undefined' || !process?.env) {
    return undefined
  }
  return process.env[name]
}

function filterAccounts(accounts, selector) {
  if (!selector) {
    return accounts
  }

  const selectors = selector
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)

  const filteredAccounts = accounts.filter((account) =>
    selectors.some((selector) => stringifyAccountData(account) === selector)
  )

  if (!filteredAccounts.length) {
    throw new Error(
      `No test accounts matched FLOCCUS_TEST_ACCOUNTS/accounts filter: ${selector}`
    )
  }

  return filteredAccounts
}

export function getEnv() {
  const params = getSearchParams()
  let SERVER,
    CREDENTIALS,
    ACCOUNTS,
    APP_VERSION,
    SEED,
    BROWSER,
    RANDOM_MANIPULATION_ITERATIONS,
    TEST_URL,
    IS_CI,
    ACCOUNT_FILTER,
    S3
  SERVER =
    params.get('server') ||
    getProcessEnv('TEST_SERVER') ||
    (getProcessEnv('TEST_HOST') ? `http://${getProcessEnv('TEST_HOST')}` : null) ||
    'http://localhost'
  TEST_URL = params.get('test_url') || getProcessEnv('TEST_URL') || 'https://example.org/'
  CREDENTIALS = {
    username: params.get('username') || getProcessEnv('TEST_USERNAME') || 'admin',
    password: params.get('password') || getProcessEnv('TEST_PASSWORD') || 'admin',
  }
  APP_VERSION = params.get('app_version') || getProcessEnv('APP_VERSION') || 'stable'
  BROWSER =
    params.get('browser') ||
    getProcessEnv('SELENIUM_BROWSER') ||
    getProcessEnv('FLOCCUS_TEST_BROWSER') ||
    (typeof process !== 'undefined' ? 'node' : 'firefox')
  IS_CI = params.get('ci') === 'true' || getProcessEnv('CI') === 'true'
  ACCOUNT_FILTER = params.get('accounts') || getProcessEnv('FLOCCUS_TEST_ACCOUNTS')
  // A MinIO instance by default, see .github/workflows/tests.yml
  S3 = {
    type: 's3',
    url: params.get('s3_server') || getProcessEnv('S3_TEST_SERVER') || 'http://localhost:9000',
    region: 'us-east-1',
    bucket: params.get('s3_bucket') || getProcessEnv('S3_TEST_BUCKET') || 'floccus-test',
    pathStyle: true,
    username: params.get('s3_access_key') || getProcessEnv('S3_TEST_ACCESS_KEY') || 'minioadmin',
    password: params.get('s3_secret_key') || getProcessEnv('S3_TEST_SECRET_KEY') || 'minioadmin',
  }

  SEED =
    params.get('seed') || getProcessEnv('FLOCCUS_TEST_SEED') || DEFAULT_SEED
  console.log('RANDOMNESS SEED', SEED)

  // needed for credentials below
  seedTestRandom(SEED)

  RANDOM_MANIPULATION_ITERATIONS = 35

  ACCOUNTS = filterAccounts(
    [
      FakeAdapter.getDefaultValues(),
      FakeNcBookmarksAdapter.getDefaultValues(),
      FakeFileSnapshotAdapter.getDefaultValues(),
      {
        ...FakeFileSnapshotAdapter.getDefaultValues(),
        bookmark_file_folder: SUBFOLDER,
      },
      {
        ...FakeAdapter.getDefaultValues(),
        noCache: true,
      },
      {
        type: 'nextcloud-bookmarks',
        url: SERVER,
        ...CREDENTIALS,
      },
      {
        type: 'nextcloud-bookmarks',
        url: SERVER,
        serverRoot: SUBFOLDER,
        ...CREDENTIALS,
      },
      {
        type: 'webdav',
        url: `${SERVER}/remote.php/webdav/`,
        bookmark_file: 'bookmarks书签.xbel',
        bookmark_file_type: 'xbel',
        ...CREDENTIALS,
      },
      {
        type: 'webdav',
        url: `${SERVER}/remote.php/webdav/`,
        bookmark_file: 'bookmarks书签.xbel',
        bookmark_file_type: 'xbel',
        bookmark_file_folder: SUBFOLDER,
        ...CREDENTIALS,
      },
      {
        type: 'webdav',
        url: `${SERVER}/remote.php/webdav/`,
        bookmark_file: 'bookmarks书签.xbel',
        bookmark_file_type: 'xbel',
        passphrase: testRandom.float(),
        ...CREDENTIALS,
      },
      {
        type: 'webdav',
        url: `${SERVER}/remote.php/webdav/`,
        bookmark_file: 'bookmarks书签.html',
        bookmark_file_type: 'html',
        ...CREDENTIALS,
      },
      {
        type: 'webdav',
        url: `${SERVER}/remote.php/webdav/`,
        bookmark_file: 'bookmarks书签.html',
        bookmark_file_type: 'html',
        passphrase: testRandom.float(),
        ...CREDENTIALS,
      },
      {
        ...S3,
        bookmark_file: 'floccus/bookmarks书签.xbel',
        bookmark_file_type: 'xbel',
      },
      {
        ...S3,
        bookmark_file: 'floccus/bookmarks书签.xbel',
        bookmark_file_type: 'xbel',
        bookmark_file_folder: SUBFOLDER,
      },
      {
        ...S3,
        bookmark_file: 'floccus/bookmarks书签-encrypted.xbel',
        bookmark_file_type: 'xbel',
        passphrase: testRandom.float(),
      },
      {
        ...S3,
        bookmark_file: 'floccus/bookmarks书签.html',
        bookmark_file_type: 'html',
      },
      {
        ...S3,
        bookmark_file: 'floccus/bookmarks书签-encrypted.html',
        bookmark_file_type: 'html',
        passphrase: testRandom.float(),
      },
      {
        type: 'git',
        url: `${SERVER}/test.git`,
        branch: 'main',
        bookmark_file: 'bookmarks书签.xbel',
        bookmark_file_type: 'xbel',
        ...CREDENTIALS,
      },
      {
        type: 'git',
        url: `${SERVER}/test.git`,
        branch: 'main',
        bookmark_file: 'bookmarks书签.xbel',
        bookmark_file_type: 'xbel',
        bookmark_file_folder: SUBFOLDER,
        ...CREDENTIALS,
      },
      {
        type: 'git',
        url: `${SERVER}/test.git`,
        branch: 'main',
        bookmark_file: 'bookmarks书签.html',
        bookmark_file_type: 'html',
        ...CREDENTIALS,
      },
      {
        type: 'google-drive',
        bookmark_file: Math.random() + '_书签.xbel',
        password: '',
        refreshToken: CREDENTIALS.password,
      },
      {
        type: 'google-drive',
        bookmark_file: Math.random() + '_书签.xbel',
        bookmark_file_folder: SUBFOLDER,
        password: '',
        refreshToken: CREDENTIALS.password,
      },
      {
        type: 'google-drive',
        bookmark_file: Math.random() + '_书签.xbel',
        password: testRandom.float(),
        refreshToken: CREDENTIALS.password,
      },
      {
        type: 'dropbox',
        bookmark_file: Math.random() + '_书签.xbel',
        password: '',
        refreshToken: CREDENTIALS.password,
      },
      {
        type: 'dropbox',
        bookmark_file: Math.random() + '_书签.xbel',
        bookmark_file_folder: SUBFOLDER,
        password: '',
        refreshToken: CREDENTIALS.password,
      },
      {
        type: 'dropbox',
        bookmark_file: Math.random() + '_书签.xbel',
        password: testRandom.float(),
        refreshToken: CREDENTIALS.password,
      },
      {
        type: 'linkwarden',
        url: SERVER,
        serverFolder: 'Floccus-' + Math.random(),
        syncOrder: true,
        ...CREDENTIALS,
      },
      {
        type: 'karakeep',
        url: SERVER,
        serverFolder: 'Floccus-' + Math.random(),
        ...CREDENTIALS,
      },
    ],
    ACCOUNT_FILTER
  )

  return {
    SERVER,
    CREDENTIALS,
    ACCOUNTS,
    APP_VERSION,
    SEED,
    BROWSER,
    IS_CI,
    TEST_URL,
    RANDOM_MANIPULATION_ITERATIONS,
  }
}

Logger.persist = () => Promise.resolve()
export const DUMP_LOGS = function(currentTest) {
  // Dump logs if test failed
  if (getEnv().IS_CI && currentTest && currentTest.isFailed()) {
    for (const log of Logger.messages) {
      console.log(log)
    }
  }
  Logger.messages = []
}

chai.use(chaiAsPromised)
export const expect = chai.expect

/**
 * The `checkOrder` to compare a tree with what went through `server`:
 * Linkwarden keeps its collections above the links, so there the folders' and the
 * bookmarks' order are compared separately, not how the two are interleaved.
 */
export function orderCheck(server) {
  if (!server.orderFolder) {
    return false
  }
  return server.getData().type === 'linkwarden' ? 'foldersFirst' : true
}

/**
 * `checkOrder`: true compares the order of all children, false none, and
 * 'foldersFirst' the order of the folders and of the bookmarks among each other,
 * but not where the folders sit between the bookmarks (see orderCheck)
 */
export const expectTreeEqual = function(
  tree1,
  tree2,
  ignoreEmptyFolders,
  checkOrder = true,
  checkTags = false
) {
  expectTreeEqualRec(tree1, tree2, 0, ignoreEmptyFolders, checkOrder, checkTags)
}

let expectTreeEqualRec = function(
  tree1,
  tree2,
  recDepth,
  ignoreEmptyFolders,
  checkOrder,
  checkTags
) {
  try {
    expect(tree1.title).to.equal(tree2.title)
    if (tree2.url) {
      expect(tree1.url).to.equal(tree2.url)
      if (checkTags) {
        // Tags are a set, their order carries no meaning
        expect([...(tree1.tags || [])].sort()).to.deep.equal(
          [...(tree2.tags || [])].sort()
        )
      }
    } else {
      // Sort copies: the trees passed in stay as they are
      let children1 = tree1.children.slice()
      let children2 = tree2.children.slice()
      if (checkOrder === 'foldersFirst') {
        // Array#sort is stable: folders and bookmarks each keep their order
        const foldersFirst = (a, b) => Number(Boolean(a.url)) - Number(Boolean(b.url))
        children1.sort(foldersFirst)
        children2.sort(foldersFirst)
      }
      if (checkOrder === false) {
        const byTitleAndUrl = (a, b) => {
          if (a.title < b.title) return -1
          if (a.title > b.title) return 1
          if ((a.url || '') < (b.url || '')) return -1
          if ((a.url || '') > (b.url || '')) return 1
          return 0
        }
        children1.sort(byTitleAndUrl)
        children2.sort(byTitleAndUrl)
      }
      if (ignoreEmptyFolders) {
        children1 = children1.filter((child) => !hasNoBookmarks(child))
        children2 = children2.filter((child) => !hasNoBookmarks(child))
      }
      expect(children1).to.have.length(children2.length)
      children2.forEach((child2, i) => {
        expectTreeEqualRec(
          children1[i],
          child2,
          recDepth + 1,
          ignoreEmptyFolders,
          checkOrder,
          checkTags
        )
      })
    }
  } catch (e) {
    console.log(
      `Trees are not equal: (recDepth: ${recDepth}, checkOrder: ${checkOrder}, ignoreEmptyFolders: ${ignoreEmptyFolders})\n`,
      'Tree 1:\n' + tree1.inspect(0) + '\n',
      'Tree 2:\n' + tree2.inspect(0)
    )
    throw e
  }
}

/**
 * Take the sync cache away from an account, the way the `noCache` variants of
 * the sync tests need it: the cache tree hands its changes to a store that
 * keeps nothing, so every sync has to start from scratch.
 */
export function disableCachePersistence(account) {
  const store = new NullCacheStore()
  account.storage.getCacheStore = () => store
  // Nothing in the sync writes the cache as one blob any more, but a storage
  // that still could mustn't either
  account.storage.setCache = () => Promise.resolve()
}

export function hasNoBookmarks(child) {
  if (child instanceof Bookmark) return false
  else return !child.children.some((child) => !hasNoBookmarks(child))
}

export async function getAllBookmarks(account) {
  let tree
  await withSyncConnection(account, async() => {
    tree = await account.server.getBookmarksTree(true)
  })
  return tree
}

export async function withSyncConnection(account, fn) {
  const adapter = account.server
  if (adapter.onSyncStart) await adapter.onSyncStart()
  const capabilities = await adapter.getCapabilities()
  if (adapter.setHashSettings)
    adapter.setHashSettings({
      preserveOrder: capabilities.preserveOrder,
      hashFn: capabilities.hashFn[0],
      // The local side of a native sync always supports tags, so this mirrors
      // what a real sync would negotiate -- and makes the fetched tree carry
      // tags for the assertions.
      syncTags: capabilities.supportsTags,
    })
  // Like a sync, load the tree before touching anything: adapters check their
  // mutations against the tree of the current connection (NextcloudBookmarks
  // drops the previous one in onSyncStart)
  await adapter.getBookmarksTree(true)
  await fn()
  if (adapter.onSyncComplete) await adapter.onSyncComplete()
}

export async function randomlyManipulateTree(account, folders, bookmarks, iterations) {
  for (let i = 0; i < iterations; i++) {
    await randomTreeManipulation(account, folders, bookmarks)
  }
}

function pickRandomItem(items) {
  if (!items.length) {
    return null
  }
  const idx = testRandom.int(0, items.length - 1)
  const item = items[idx]
  return item
}

async function randomTreeManipulation(account, folders, bookmarks) {
  const localResource = await account.getResource()
  const root = await localResource.getBookmarksTree(true)
  let magicBookmark
  let magicFolder1
  let magicFolder2
  let magicFolder3
  let magicFolder4
  let magicFolder5
  try {
    if (!bookmarks.length || !folders.length) {
      return
    }

    // Randomly move one bookmark
    magicBookmark = pickRandomItem(bookmarks)
    magicFolder1 = pickRandomItem(folders)
    await localResource.updateBookmark(new Bookmark({
      ...magicBookmark,
      parentId: magicFolder1.id,
    }))
    magicBookmark.parentId = magicFolder1.id
    console.log('Move ' + magicBookmark.title + ' to ' + magicFolder1.id)

    // Randomly move two folders
    magicFolder2 = pickRandomItem(folders)
    magicFolder3 = pickRandomItem(folders)
    if (magicFolder2 === magicFolder3) {
      return
    }
    const tree2 = root.findFolder(magicFolder2.id)
    if (!tree2) {
      return
    }
    const targetFolder = root.findFolder(magicFolder3.id)

    if (tree2.findFolder(magicFolder3.id)) {
      return
    }
    if (!targetFolder) {
      // This folder is not in our tree anymore for some reason
      return
    }
    await localResource.updateFolder(
      new Folder({
        ...magicFolder2,
        parentId: magicFolder3.id,
      })
    )
    magicFolder2.parentId = magicFolder3.id
    console.log(
      'Move #' +
      magicFolder2.id +
      '[' +
      magicFolder2.title +
      '] to ' +
      magicFolder3.id
    )

    // Randomly create a folder
    magicFolder4 = pickRandomItem(folders)
    let newFolder, newFolderId
    newFolderId = await localResource.createFolder(
      newFolder = new Folder({
        title: 'newFolder' + testRandom.float(),
        parentId: magicFolder4.id,
      })
    )
    newFolder.id = newFolderId
    folders.push(newFolder)
    console.log(
      'Created #' +
      newFolder.id +
      '[' +
      newFolder.title +
      '] in ' +
      magicFolder4.id
    )

    magicFolder5 = pickRandomItem(folders)
    let newBookmark, newBookmarkId
    newBookmarkId = await localResource.createBookmark(
      (newBookmark = new Bookmark({
        title: 'newBookmark' + testRandom.float(),
        url: 'http://ur.l/' + magicFolder5.id + '/' + testRandom.float(),
        parentId: magicFolder5.id,
      }))
    )
    newBookmark.id = newBookmarkId
    bookmarks.push(newBookmark)
    console.log(
      'Created #' +
      newBookmark.id +
      '[' +
      newBookmark.title +
      '] in ' +
      magicFolder5.id
    )
  } catch (e) {
    console.log(e)
  }
}

async function randomTreeManipulationWithDeletion(account, folders, bookmarks) {
  const localResource = await account.getResource()
  let magicBookmark
  let magicFolder1
  let magicFolder2
  let magicFolder3
  let magicFolder4
  let magicFolder5
  try {
    if (!bookmarks.length || !folders.length) {
      return
    }

    // Randomly remove one bookmark
    magicBookmark = pickRandomItem(bookmarks)
    await localResource.removeBookmark(magicBookmark)
    bookmarks.splice(bookmarks.indexOf(magicBookmark), 1)
    console.log('Remove ' + magicBookmark.title)

    if (!bookmarks.length || !folders.length) {
      return
    }

    // Randomly rename one bookmark
    magicBookmark = pickRandomItem(bookmarks)
    const newTitle = 'renamed' + testRandom.float()
    await localResource.updateBookmark(new Bookmark({
      ...magicBookmark,
      title: newTitle,
    }))
    magicBookmark.title = newTitle
    console.log(
      'Rename #' +
      magicBookmark.id +
      '[' +
      magicBookmark.title +
      '] to ' +
      newTitle
    )

    // randomly remove one folder
    magicFolder1 = pickRandomItem(folders)
    await localResource.removeFolder(magicFolder1)
    console.log(
      'Removed #' + magicFolder1.id + '[' + magicFolder1.title + ']'
    )

    if (!bookmarks.length || !folders.length) {
      return
    }

    // Randomly move one bookmark
    magicBookmark = pickRandomItem(bookmarks)
    magicFolder1 = pickRandomItem(folders)
    await localResource.updateBookmark(new Bookmark({
      ...magicBookmark,
      parentId: magicFolder1.id,
    }))
    magicBookmark.parentId = magicFolder1.id
    console.log('Move ' + magicBookmark.title + ' to ' + magicFolder1.id)

    // Randomly move two folders
    magicFolder2 = pickRandomItem(folders)
    magicFolder3 = pickRandomItem(folders)
    if (magicFolder2 === magicFolder3) {
      return
    }
    const root = await localResource.getBookmarksTree(true)
    const tree2 = root.findFolder(magicFolder2.id)
    if (!tree2) {
      return
    }
    if (tree2.findFolder(magicFolder3.id)) {
      return
    }
    const targetFolder = root.findFolder(magicFolder3.id)
    if (!targetFolder) {
      // This folder is not in our tree anymore for some reason
      return
    }
    await localResource.updateFolder(new Folder({
      ...magicFolder2,
      parentId: magicFolder3.id,
    }))
    magicFolder2.parentId = magicFolder3.id
    console.log(
      'Move #' +
      magicFolder2.id +
      '[' +
      magicFolder2.title +
      '] to ' +
      magicFolder3.id
    )

    // Randomly create a folder
    magicFolder4 = pickRandomItem(folders)
    let newFolder, newFolderId
    newFolderId = await localResource.createFolder(
      (newFolder = new Folder({
        title: 'newFolder' + testRandom.float(),
        parentId: magicFolder4.id,
      }))
    )
    newFolder.id = newFolderId
    folders.push(newFolder)
    console.log(
      'Created #' +
      newFolder.id +
      '[' +
      newFolder.title +
      '] in ' +
      magicFolder4.id
    )

    // Randomly create a bookmark
    magicFolder5 = pickRandomItem(folders)
    let newBookmark, newBookmarkId
    newBookmarkId = await localResource.createBookmark(
      (newBookmark = new Bookmark({
        title: 'newBookmark' + testRandom.float(),
        url: 'http://ur.l/' + magicFolder5.id + '/' + testRandom.float(),
        parentId: magicFolder5.id,
      }))
    )
    newBookmark.id = newBookmarkId
    bookmarks.push(newBookmark)
    console.log(
      'Created #' +
      newBookmark.id +
      '[' +
      newBookmark.title +
      '] in ' +
      magicFolder5.id
    )
  } catch (e) {
    console.log(e)
  }
}

export async function randomlyManipulateTreeWithDeletions(
  account,
  folders,
  bookmarks,
  iterations
) {
  for (let i = 0; i < iterations; i++) {
    await randomTreeManipulationWithDeletion(account, folders, bookmarks)
  }
}

export async function syncAccountWithInterrupts(account) {
  await account.sync()
  try {
    expect(account.getData().error).to.not.be.ok
  } catch (e) {
    if (
      !account.getData().error.includes('E026') &&
      !account.getData().error.includes('E027')
    ) {
      throw e
    } else {
      console.log(account.getData().error)
      account.lockTimeout = 0
      await syncAccountWithInterrupts(account)
    }
  }
}

// The backends that keep all bookmarks in one file, see `bookmark_file_folder`
export const FILE_BACKENDS = ['webdav', 's3', 'git', 'google-drive', 'dropbox', 'fake-file-snapshot']

// The matrix runs some backends a second time with only a folder of the
// server synced: `serverRoot` for nextcloud-bookmarks, `bookmark_file_folder`
// for the file backends. The suites call them "subfolder" in their names.
// Backends that keep one bookmark per url, which can sit in several folders
// (nextcloud-bookmarks, and the fake standing in for it)
export const ONE_BOOKMARK_PER_URL = ['nextcloud-bookmarks', 'fake-nc-bookmarks']

export const SUBFOLDER = '/my folder/some subfolder'

export function isSubfolderAccount(ACCOUNT_DATA) {
  return Boolean(ACCOUNT_DATA.serverRoot || ACCOUNT_DATA.bookmark_file_folder)
}

export function stringifyAccountData(ACCOUNT_DATA) {
  return `${ACCOUNT_DATA.type}${
    (ACCOUNT_DATA.noCache ? '-noCache' : '') +
    (typeof ACCOUNT_DATA.bookmark_file_type !== 'undefined'
      ? '-' + ACCOUNT_DATA.bookmark_file_type
      : '') +
    ((ACCOUNT_DATA.type === 'google-drive' && ACCOUNT_DATA.password) ||
    (ACCOUNT_DATA.type === 'dropbox' && ACCOUNT_DATA.password) ||
    (ACCOUNT_DATA.type === 'webdav' && ACCOUNT_DATA.passphrase) ||
    (ACCOUNT_DATA.type === 's3' && ACCOUNT_DATA.passphrase)
      ? '-encrypted'
      : '')
  }`
}

let testFolderCount = 0

/**
 * The account data a test account needs to have a local folder to sync into.
 *
 * In the browser, a profile syncs into the folder the user picked for it and
 * floccus will not invent one (BrowserAccount#init throws
 * LocalFolderNotFoundError when the folder is missing), so the tests have to
 * play the user and put a fresh folder on the bookmarks bar for each account.
 * Native accounts own their local tree, so there is nothing to pick.
 */
export async function createTestLocalRoot() {
  if (!IS_BROWSER) {
    return {}
  }
  const { default: browser } = await import('../lib/browser-api.js')
  const BrowserTree = (await import('../lib/browser/BrowserTree')).default
  const absoluteRoot = await BrowserTree.getAbsoluteRootFolder()
  const bookmarksBar = (await browser.bookmarks.getChildren(absoluteRoot.id))[0]
  const node = await browser.bookmarks.create({
    title: 'Floccus test ' + ++testFolderCount,
    parentId: bookmarksBar.id,
  })
  return { localRoot: node.id }
}

export async function awaitTabsUpdated() {
  const {default: browser} = await import('../lib/browser-api.js')
  return Promise.race([
    new Promise((resolve) => {
      browser.tabs.onUpdated.addListener(function listener() {
        browser.tabs.onUpdated.removeListener(listener)
        setTimeout(() => resolve(), 1000)
      })
    }),
    new Promise((resolve) => setTimeout(resolve, 1300)),
  ])
}

export function filterBookmarksInTree(tree, fn) {
  tree.children = tree.children.filter((item) => {
    if (item instanceof Bookmark) return fn(item)
    else {
      filterBookmarksInTree(item, fn)
      return true
    }
  })
  return tree
}

export async function clearLocalResource(account) {
  const resource = await account.getResource()
  try {
    const tree = await resource.getBookmarksTree(true)
    for (const child of [...tree.children]) {
      try {
        if (child instanceof Folder) {
          await resource.removeFolder(child)
        } else {
          await resource.removeBookmark(child)
        }
      } catch (e) {
        console.log(e)
      }
    }
    if (IS_BROWSER) {
      try {
        await resource.removeFolder(tree)
      } catch (e) {
        console.log(e)
      }
    }
  } catch (e) {
    console.log(e)
  }
}