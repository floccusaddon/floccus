/* global globalThis */
import { expect } from 'chai'
import { Bookmark, ItemLocation } from '../lib/Tree'

describe('LocalTabs updates', function() {
  let LocalTabs, browser, originalBrowser
  let originalTabs, originalTabGroups, originalWindows, tabs, tab, navigations, moves, groups
  const url = 'https://www.youtube.com/watch?v=test-video'

  before(async function() {
    originalBrowser = globalThis.browser
    if (globalThis.browser === undefined) {
      globalThis.browser = {}
    }
    browser = (await import('../lib/browser-api')).default
    LocalTabs = (await import('../lib/LocalTabs')).default
  })

  beforeEach(function() {
    originalTabs = browser.tabs
    originalTabGroups = browser.tabGroups
    originalWindows = browser.windows
    tab = { id: 42, windowId: 1, title: '(1) Video', url }
    navigations = []
    moves = []
    groups = []
    browser.tabs = {
      async get(id) {
        expect(id).to.equal(tab.id)
        return { ...tab }
      },
      async update(id, properties) {
        navigations.push({ id, ...properties })
      },
      async move(id, properties) {
        moves.push({ id, ...properties })
      },
      async group(properties) {
        groups.push(properties)
      },
      onUpdated: {
        addListener: () => undefined,
        removeListener: () => undefined,
      },
    }
    browser.tabGroups = undefined
    browser.windows = {}
    tabs = new LocalTabs({})
  })

  afterEach(function() {
    browser.tabs = originalTabs
    browser.tabGroups = originalTabGroups
    browser.windows = originalWindows
  })

  after(function() {
    if (originalBrowser === undefined) {
      delete globalThis.browser
    } else {
      globalThis.browser = originalBrowser
    }
  })

  function bookmark(properties = {}) {
    return new Bookmark({
      id: tab.id,
      parentId: 'window-1',
      title: 'Video',
      url,
      location: ItemLocation.LOCAL,
      ...properties,
    })
  }

  it('does not navigate when only the tab title changes', async function() {
    await tabs.updateBookmark(bookmark())
    expect(navigations).to.deep.equal([])
    expect(moves).to.deep.equal([])
  })

  it('moves a tab to another window without navigating to the same URL', async function() {
    await tabs.updateBookmark(bookmark({ parentId: 'window-2' }))
    expect(navigations).to.deep.equal([])
    expect(moves).to.deep.equal([{ id: tab.id, windowId: 2, index: -1 }])
  })

  it('moves a tab into a group without navigating to the same URL', async function() {
    browser.tabGroups = {
      async get(id) {
        expect(id).to.equal(7)
        return { id, windowId: 1 }
      },
    }
    await tabs.updateBookmark(bookmark({ parentId: 'group-7' }))
    expect(navigations).to.deep.equal([])
    expect(groups).to.deep.equal([{ tabIds: [tab.id], groupId: 7 }])
  })

  it('still navigates when the synced video URL changes', async function() {
    const newUrl = 'https://www.youtube.com/watch?v=another-video'
    await tabs.updateBookmark(bookmark({ url: newUrl }))
    expect(navigations).to.deep.equal([{ id: tab.id, url: newUrl }])
  })

  it('still applies changes to URL parameters and fragments', async function() {
    const newUrl = url + '&t=120#player'
    await tabs.updateBookmark(bookmark({ url: newUrl }))
    expect(navigations).to.deep.equal([{ id: tab.id, url: newUrl }])
  })
})
