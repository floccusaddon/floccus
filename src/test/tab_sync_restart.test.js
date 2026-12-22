/* global globalThis */
import { expect } from 'chai'
import Account from '../lib/Account'
import { Folder } from '../lib/Tree'
import { DUMP_LOGS } from './utils'

/**
 * A simulated browser: windows, tabs and tab groups, with the session ids a
 * real browser hands out -- and replaces with new ones on every restart.
 */
class SimBrowser {
  constructor(nextId) {
    this.nextId = nextId
    this.tabs = [] // in window order: {id, windowId, groupId, index, url, title, pinned, incognito}
    this.groups = [] // {id, windowId, title}
    this.windows = []
  }

  id() {
    return this.nextId++
  }

  reindex() {
    this.tabs = this.windows.flatMap((w) => this.tabs.filter((t) => t.windowId === w))
    const counts = {}
    for (const t of this.tabs) {
      t.index = counts[t.windowId] = (counts[t.windowId] ?? -1) + 1
    }
    // groups go with their last tab, windows too
    this.groups = this.groups.filter((g) => this.tabs.some((t) => t.groupId === g.id))
    this.windows = this.windows.filter((w) => this.tabs.some((t) => t.windowId === w))
  }

  openWindow(urls) {
    const windowId = this.id()
    this.windows.push(windowId)
    for (const url of urls) this.openTab(windowId, url)
    return windowId
  }

  openTab(windowId, url, groupId = -1) {
    const tab = { id: this.id(), windowId, groupId, url, title: url, pinned: false, incognito: false }
    const last = groupId === -1 ? -1 : this.tabs.map((t) => t.groupId).lastIndexOf(groupId)
    if (last !== -1) {
      this.tabs.splice(last + 1, 0, tab)
    } else {
      this.tabs.push(tab)
    }
    this.reindex()
    return tab.id
  }

  openGroup(windowId, title, urls) {
    const groupId = this.id()
    this.groups.push({ id: groupId, windowId, title })
    for (const url of urls) this.openTab(windowId, url, groupId)
    return groupId
  }

  findTab(url) {
    const tab = this.tabs.find((t) => t.url === url)
    if (!tab) throw new Error('No tab with ' + url)
    return tab
  }

  closeTab(url) {
    this.tabs.splice(this.tabs.indexOf(this.findTab(url)), 1)
    this.reindex()
  }

  navigate(url, newUrl) {
    const tab = this.findTab(url)
    tab.url = tab.title = newUrl
  }

  closeWindow(windowId) {
    this.tabs = this.tabs.filter((t) => t.windowId !== windowId)
    this.reindex()
  }

  /**
   * The browser is restarted: the session comes back under new ids (in
   * reverse window order, if asked), or a fresh window opens in its place
   */
  restart({ restore = true, reverseWindows = false } = {}) {
    if (!restore) {
      this.tabs = []
      this.groups = []
      this.windows = []
      this.openWindow(['https://start.example/'])
      return
    }
    const windowIds = new Map(this.windows.map((w) => [w, this.id()]))
    const groupIds = new Map(this.groups.map((g) => [g.id, this.id()]))
    this.windows = this.windows.map((w) => windowIds.get(w))
    if (reverseWindows) this.windows.reverse()
    this.groups = this.groups.map((g) => ({ ...g, id: groupIds.get(g.id), windowId: windowIds.get(g.windowId) }))
    this.tabs = this.tabs.map((t) => ({
      ...t,
      id: this.id(),
      windowId: windowIds.get(t.windowId),
      groupId: t.groupId === -1 ? -1 : groupIds.get(t.groupId),
    }))
    this.reindex()
  }

  urls() {
    return this.tabs.map((t) => t.url).sort()
  }

  tabOrThrow(id) {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) throw new Error('No tab with id: ' + id)
    return tab
  }

  groupOrThrow(id) {
    const group = this.groups.find((g) => g.id === id)
    if (!group) throw new Error('No group with id: ' + id)
    return group
  }

  insertAtEnd(tab, windowId) {
    const windowTabs = this.tabs.filter((t) => t.windowId === windowId)
    const last = windowTabs[windowTabs.length - 1]
    this.tabs.splice(last ? this.tabs.indexOf(last) + 1 : this.tabs.length, 0, tab)
  }

  /** The parts of the WebExtension API that LocalTabs uses */
  api() {
    const copy = (t) => ({ ...t })
    return {
      tabs: {
        query: async(q = {}) => this.tabs
          .filter((t) => q.windowId === undefined || t.windowId === q.windowId)
          .filter((t) => q.groupId === undefined || t.groupId === q.groupId)
          .filter((t) => q.pinned === undefined || t.pinned === q.pinned)
          .map(copy),
        get: async(id) => copy(this.tabOrThrow(id)),
        create: async({ windowId, url }) => {
          windowId = windowId ?? this.windows[0]
          if (!this.windows.includes(windowId)) throw new Error(`No window with id: ${windowId}.`)
          return copy(this.tabOrThrow(this.openTab(windowId, url)))
        },
        update: async(id, { url }) => {
          const tab = this.tabOrThrow(id)
          tab.url = tab.title = url
        },
        remove: async(ids) => {
          ids = [].concat(ids)
          this.tabs = this.tabs.filter((t) => !ids.includes(t.id))
          this.reindex()
        },
        move: async(id, { windowId, index }) => {
          const tab = this.tabOrThrow(id)
          this.tabs.splice(this.tabs.indexOf(tab), 1)
          if (windowId !== undefined && windowId !== tab.windowId) {
            if (!this.windows.includes(windowId)) throw new Error(`No window with id: ${windowId}.`)
            tab.windowId = windowId
            tab.groupId = -1
          }
          const windowTabs = this.tabs.filter((t) => t.windowId === tab.windowId)
          if (index === -1 || index >= windowTabs.length) {
            this.insertAtEnd(tab, tab.windowId)
          } else {
            this.tabs.splice(this.tabs.indexOf(windowTabs[index]), 0, tab)
          }
          this.reindex()
          return copy(tab)
        },
        group: async({ tabIds, groupId, createProperties }) => {
          tabIds = [].concat(tabIds)
          if (groupId === undefined) {
            groupId = this.id()
            const windowId = createProperties?.windowId ?? this.tabOrThrow(tabIds[0]).windowId
            this.groups.push({ id: groupId, windowId, title: '' })
          }
          const group = this.groupOrThrow(groupId)
          for (const id of tabIds) {
            const tab = this.tabOrThrow(id)
            this.tabs.splice(this.tabs.indexOf(tab), 1)
            tab.windowId = group.windowId
            tab.groupId = groupId
            const members = this.tabs.filter((t) => t.groupId === groupId)
            if (members.length) {
              this.tabs.splice(this.tabs.indexOf(members[members.length - 1]) + 1, 0, tab)
            } else {
              this.insertAtEnd(tab, group.windowId)
            }
          }
          this.reindex()
          return groupId
        },
        ungroup: async(ids) => {
          for (const id of [].concat(ids)) this.tabOrThrow(id).groupId = -1
          this.reindex()
        },
        onUpdated: {
          addListener: (listener) => setTimeout(listener, 0),
          removeListener: () => undefined,
        },
      },
      tabGroups: {
        query: async() => this.groups.map((g) => ({ ...g })),
        get: async(id) => ({ ...this.groupOrThrow(id) }),
        update: async(id, { title }) => {
          this.groupOrThrow(id).title = title
        },
        move: async(id, { index }) => {
          const group = this.groupOrThrow(id)
          const members = this.tabs.filter((t) => t.groupId === id)
          this.tabs = this.tabs.filter((t) => t.groupId !== id)
          const windowTabs = this.tabs.filter((t) => t.windowId === group.windowId)
          if (index >= windowTabs.length) {
            const last = windowTabs[windowTabs.length - 1]
            this.tabs.splice(last ? this.tabs.indexOf(last) + 1 : this.tabs.length, 0, ...members)
          } else {
            this.tabs.splice(this.tabs.indexOf(windowTabs[index]), 0, ...members)
          }
          this.reindex()
        },
      },
      windows: {
        create: async({ url } = {}) => {
          const windowId = this.openWindow([url ?? 'chrome://newtab/'])
          return { id: windowId, tabs: [copy(this.tabs.find((t) => t.windowId === windowId))] }
        },
        remove: async(windowId) => {
          this.closeWindow(windowId)
        },
      },
    }
  }
}

describe('Tab sync across browser restarts', function() {
  this.timeout(60000)
  let browser, originalApi, LocalTabs
  const browsers = {}

  before(async function() {
    if (globalThis.browser === undefined) {
      globalThis.browser = {}
    }
    browser = (await import('../lib/browser-api')).default
    originalApi = { ...browser }
    LocalTabs = (await import('../lib/LocalTabs')).default
  })

  after(function() {
    for (const key of Object.keys(browser)) delete browser[key]
    Object.assign(browser, originalApi)
  })

  beforeEach('set up two browsers syncing their tabs', async function() {
    let db = new Folder({ id: '', title: 'root', location: 'Server' })
    for (const [name, firstId] of [['A', 1000], ['B', 5000]]) {
      const account = await Account.create({ type: 'fake', strategy: 'default', failsafe: false })
      await account.init()
      // Both work on the same fake db, each on its own snapshot, like the file backends
      account.server.bookmarksCache = new Folder({ id: '', title: 'root', location: 'Server' })
      account.server.onSyncStart = () => {
        account.server.bookmarksCache = db.copy(false)
      }
      account.server.onSyncComplete = () => {
        db = account.server.bookmarksCache.copy(false)
      }
      const localTabs = new LocalTabs({})
      account.getResource = async() => localTabs
      browsers[name] = { sim: new SimBrowser(firstId), account }
    }
    browsers.B.account.server.__defineSetter__('highestId', (id) => {
      browsers.A.account.server.highestId = id
    })
    browsers.B.account.server.__defineGetter__('highestId', () => browsers.A.account.server.highestId)
  })

  afterEach('clean up', async function() {
    DUMP_LOGS(this.currentTest)
    await browsers.A.account.delete()
    await browsers.B.account.delete()
  })

  function use(name) {
    for (const key of Object.keys(browser)) delete browser[key]
    Object.assign(browser, browsers[name].sim.api())
  }

  async function sync(name) {
    use(name)
    const { account } = browsers[name]
    await account.sync()
    expect(account.getData().error, 'sync of ' + name).to.not.be.ok
  }

  /** The browser restarts, and BrowserController#onStartup runs */
  async function restart(name, options) {
    const { sim, account } = browsers[name]
    sim.restart(options)
    await account.setData({ rematchTabs: true })
    // A new background page, a new LocalTabs
    const localTabs = new LocalTabs({})
    account.getResource = async() => localTabs
  }

  const unique = (urls) => [...new Set(urls)]

  /** A has a window with three tabs, B one with one tab, and both have all four */
  async function syncTwoBrowsers() {
    const { A, B } = browsers
    A.sim.openWindow(['https://a.example/1', 'https://a.example/2', 'https://a.example/3'])
    B.sim.openWindow(['https://b.example/1'])
    await sync('A')
    await sync('B')
    await sync('A')
    expect(A.sim.urls()).to.deep.equal(B.sim.urls())
    expect(A.sim.urls()).to.have.lengthOf(4)
  }

  it('keeps a tab closed that was closed on another browser while this one was restarted', async function() {
    const { A, B } = browsers
    await syncTwoBrowsers()
    A.sim.closeTab('https://a.example/2')
    await sync('A')
    await restart('B')
    await sync('B')
    await sync('A')
    expect(A.sim.urls()).to.not.include('https://a.example/2')
    expect(B.sim.urls()).to.not.include('https://a.example/2')
    expect(B.sim.urls()).to.deep.equal(A.sim.urls())
    expect(B.account.getData().rematchTabs).to.equal(false)
  })

  it('does not duplicate tabs when both browsers restart', async function() {
    const { A, B } = browsers
    await syncTwoBrowsers()
    const before = A.sim.urls()
    await restart('A')
    await restart('B')
    await sync('A')
    await sync('B')
    await sync('A')
    expect(A.sim.urls()).to.deep.equal(before)
    expect(B.sim.urls()).to.deep.equal(before)
  })

  it('does not duplicate tabs when the windows come back in another order', async function() {
    const { A, B } = browsers
    A.sim.openWindow(['https://w0.example/1', 'https://w0.example/2'])
    A.sim.openWindow(['https://w1.example/1', 'https://w1.example/2'])
    B.sim.openWindow(['https://b.example/1'])
    await sync('A')
    await sync('B')
    await sync('A')
    const before = A.sim.urls()
    await restart('A', { reverseWindows: true })
    await sync('A')
    await sync('B')
    await sync('A')
    expect(A.sim.urls()).to.deep.equal(before)
    expect(B.sim.urls()).to.deep.equal(before)
    expect(A.sim.windows).to.have.lengthOf(2)
  })

  it('does not duplicate an unnamed tab group when the browser restarts', async function() {
    const { A, B } = browsers
    A.sim.openWindow(['https://a.example/1'])
    A.sim.openGroup(A.sim.windows[0], '', ['https://g.example/1', 'https://g.example/2'])
    B.sim.openWindow(['https://b.example/1'])
    await sync('A')
    await sync('B')
    await sync('A')
    await restart('A')
    await sync('A')
    await sync('B')
    await sync('A')
    expect(A.sim.groups).to.have.lengthOf(1)
    expect(B.sim.groups).to.have.lengthOf(1)
    // ...and it stays unnamed everywhere, instead of being labelled with its id
    expect(A.sim.groups[0].title).to.equal('')
    expect(B.sim.groups[0].title).to.equal('')
    expect(A.sim.urls()).to.deep.equal(unique(A.sim.urls()))
    expect(B.sim.urls()).to.deep.equal(A.sim.urls())
  })

  it('unnames a tab group on the other browsers once it has no name any more', async function() {
    const { A, B } = browsers
    A.sim.openWindow(['https://a.example/1'])
    // Also how a group synced by an older version arrives: under the
    // "Group <id>" title it was given, which its browser now reads as unnamed
    const groupId = A.sim.openGroup(A.sim.windows[0], 'Group 1002', ['https://g.example/1'])
    B.sim.openWindow(['https://b.example/1'])
    await sync('A')
    await sync('B')
    expect(B.sim.groups.map((g) => g.title)).to.deep.equal(['Group 1002'])
    A.sim.groupOrThrow(groupId).title = ''
    await sync('A')
    await sync('B')
    expect(A.sim.groups.map((g) => g.title)).to.deep.equal([''])
    expect(B.sim.groups.map((g) => g.title)).to.deep.equal([''])
    // ...and naming it again reaches the others as well
    A.sim.groupOrThrow(groupId).title = 'Work'
    await sync('A')
    await sync('B')
    expect(B.sim.groups.map((g) => g.title)).to.deep.equal(['Work'])
  })

  it('updates a tab navigated just before the restart instead of duplicating it', async function() {
    const { A, B } = browsers
    await syncTwoBrowsers()
    A.sim.navigate('https://a.example/2', 'https://a.example/2b')
    await restart('A')
    await sync('A')
    await sync('B')
    expect(A.sim.urls()).to.not.include('https://a.example/2')
    expect(B.sim.urls()).to.deep.equal(A.sim.urls())
  })

  it('closes no tabs anywhere when the browser starts without restoring the session', async function() {
    const { A, B } = browsers
    await syncTwoBrowsers()
    const before = B.sim.urls()
    await restart('A', { restore: false })
    await sync('A')
    await sync('B')
    // Nothing was found again, so A merges: it gets everything back and
    // uploads its start page, and B loses nothing
    expect(B.sim.urls()).to.deep.equal([...before, 'https://start.example/'].sort())
    expect(A.sim.urls()).to.deep.equal(B.sim.urls())
  })

  it('carries nothing over in a check for changes', async function() {
    const { A, B } = browsers
    await syncTwoBrowsers()
    A.sim.closeTab('https://a.example/2')
    await sync('A')
    await restart('B')
    use('B')
    const pending = await B.account.detectChanges()
    // The tab closed on A is to be closed here, nothing is new
    expect(pending).to.deep.equal({ local: 1, server: 0 })
    expect(B.account.getData().rematchTabs).to.equal(true)
    await sync('B')
    expect(B.sim.urls()).to.not.include('https://a.example/2')
  })

  it('keeps the tabs of the other windows when the first window is closed', async function() {
    const { A, B } = browsers
    A.sim.openWindow(['https://w0.example/1', 'https://w0.example/2'])
    A.sim.openWindow(['https://w1.example/1', 'https://w1.example/2'])
    B.sim.openWindow(['https://b.example/1'])
    await sync('A')
    await sync('B')
    await sync('A')
    // Window 0 holds B's tab by now, which goes with it
    A.sim.closeWindow(A.sim.windows[0])
    await sync('A')
    await sync('B')
    await sync('A')
    const expected = ['https://w1.example/1', 'https://w1.example/2']
    expect(A.sim.urls()).to.deep.equal(expected)
    expect(B.sim.urls()).to.deep.equal(expected)
  })
})
