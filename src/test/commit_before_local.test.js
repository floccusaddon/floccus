/* global globalThis */
import './node-shims/indexeddb.js'
import fs from 'fs'
import os from 'os'
import path from 'path'
import * as git from 'isomorphic-git'
import httpNode from 'isomorphic-git/http/node'
import Account from '../lib/Account'
import Controller from '../lib/Controller'
import GitAdapter, { setGitHttpClient } from '../lib/adapters/Git'
import XbelSerializer from '../lib/serializers/Xbel'
import { Bookmark, ItemLocation } from '../lib/Tree'
import { NetworkError, RemoteFileChangedError } from '../errors/Error'
import { clearLocalResource, createTestLocalRoot, expect } from './utils'
import { createFileSnapshotHarness } from './file-snapshot-harness'
import { createGitHttpServer } from './git-http-server'

// LightningFS picks its Web Locks mutex when navigator.locks exists (node ships
// it), and that mutex keeps the process alive long after the suite has ended.
// See file_snapshot_harness.test.js.
Object.defineProperty(globalThis.navigator, 'locks', {
  value: undefined,
  configurable: true,
})

function titles(tree) {
  return tree.children.map((child) => child.title).sort()
}

async function localTitles(client) {
  return titles(await client.localTree())
}

function serverTitles(harness) {
  return titles(harness.serverTree())
}

function folderTitles(tree, title) {
  const folder = tree.children.find((child) => child.title === title)
  if (!folder) {
    throw new Error(`No folder ${title}`)
  }
  return folder.children.map((child) => child.title)
}

async function localBookmarkByTitle(client, title) {
  const tree = await client.localTree()
  return tree.children.find((child) => child.title === title)
}

function gitData(server) {
  return {
    type: 'git',
    url: server.url,
    branch: 'main',
    username: 'floccus',
    password: 'floccus',
    bookmark_file: 'bookmarks.xbel',
    bookmark_file_type: 'xbel',
    includeCredentials: false,
    allowRedirects: false,
    allowNetwork: false,
  }
}

async function seedGitServer(server, ...bookmarkTitles) {
  const adapter = new GitAdapter(gitData(server))
  await adapter.onSyncStart(false)
  const root = await adapter.getBookmarksTree(true)
  for (const title of bookmarkTitles) {
    await adapter.createBookmark(new Bookmark({
      title,
      url: `http://${title}.example/`,
      parentId: root.id,
      location: ItemLocation.SERVER,
    }))
  }
  await adapter.onSyncComplete()
}

/**
 * Add a bookmark without an id to the server's file, as a hand edit or another
 * tool would. A file mixing explicit and derived ids has to be written back
 * (mustPersistDerivedIds), or the derived ids are not stable.
 */
async function addIdlessBookmarkOnGitServer(server, title) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'floccus-git-editor-'))
  try {
    await git.clone({ fs, http: httpNode, dir, url: server.url, ref: 'main', singleBranch: true })
    const file = path.join(dir, 'bookmarks.xbel')
    const contents = await fs.promises.readFile(file, 'utf8')
    await fs.promises.writeFile(file, contents.replace(
      '</xbel>',
      `<bookmark href="http://${title}.example/"><title>${title}</title></bookmark>\n</xbel>`
    ))
    await git.add({ fs, dir, filepath: 'bookmarks.xbel' })
    await git.commit({
      fs,
      dir,
      message: 'hand edit',
      author: { name: 'editor', email: 'editor@example.org' },
    })
    await git.push({ fs, http: httpNode, dir, remote: 'origin', ref: 'main' })
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true })
  }
}

async function gitServerTitles(server) {
  const contents = await server.git(['show', 'main:bookmarks.xbel'])
  return titles(XbelSerializer.deserializeFile(contents).tree)
}

async function gitLocalTitles(account) {
  const resource = await account.getResource()
  return titles(await resource.getBookmarksTree(true))
}

async function createLocalBookmark(account, title) {
  const resource = await account.getResource()
  const root = await resource.getBookmarksTree(true)
  await resource.createBookmark(new Bookmark({
    title,
    url: `http://${title}.example/`,
    parentId: root.id,
    location: ItemLocation.LOCAL,
  }))
}

describe('Commit-before-local ordering', function() {
  this.timeout(180000)
  this.slow(20000)

  before(async function() {
    const controller = await Controller.getSingleton()
    controller.setEnabled(false)
  })
  after(async function() {
    const controller = await Controller.getSingleton()
    controller.setEnabled(true)
  })

  describe('fake file-snapshot backend', function() {
    let harness

    beforeEach(async function() {
      harness = await createFileSnapshotHarness()
    })
    afterEach(async function() {
      if (harness) {
        await harness.dispose()
        harness = null
      }
    })

    it('aborts before applying the local plan when the commit fails', async function() {
      const { A, B } = harness.clients

      // B has a cache, so the second sync runs the default strategy
      await A.createBookmark('shared', 'http://shared.example/', await A.rootId())
      await harness.sync('A')
      await harness.sync('B')

      // A change on the server that B has not seen yet, and one made locally
      await A.createBookmark('later', 'http://later.example/', await A.rootId())
      await harness.sync('A')
      await B.createBookmark('local', 'http://local.example/', await B.rootId())

      const server = await B.account.getServer()
      server.failNextCommit = new Error('simulated push failure')

      await B.account.sync()
      expect(B.account.getData().error).to.be.ok

      // The server did not take B's change, and B's local tree did not take
      // the server's: the local plan only runs after a successful commit.
      expect(serverTitles(harness)).to.deep.equal(['later', 'shared'])
      expect(await localTitles(B)).to.deep.equal(['local', 'shared'])

      // A retry converges, with every item exactly once
      await harness.syncClient('B')
      expect(serverTitles(harness)).to.deep.equal(['later', 'local', 'shared'])
      expect(await localTitles(B)).to.deep.equal(['later', 'local', 'shared'])
    })

    it('resumes after a committed server plan without creating anything twice', async function() {
      const { A } = harness.clients

      await A.createBookmark('one', 'http://one.example/', await A.rootId())
      A.account.onSyncProcessCreated = (syncProcess) => {
        syncProcess.setInterruptAfterCommit()
      }

      await A.account.sync()
      expect(A.account.getData().error).to.contain('E026')

      // The boundary was persisted: the next sync knows the server plan is done
      const continuation = await A.account.storage.getCurrentContinuation()
      expect(continuation).to.be.ok
      expect(continuation.committedRevision).to.be.a('string').and.not.empty
      expect(serverTitles(harness)).to.deep.equal(['one'])
      expect(harness.server.writes).to.deep.equal(['A'])

      A.account.onSyncProcessCreated = null
      await A.account.sync()
      expect(A.account.getData().error).to.not.be.ok

      // A resumed sync that re-ran the server plan would create a second 'one'
      // and write the snapshot again.
      expect(serverTitles(harness)).to.deep.equal(['one'])
      expect(harness.server.writes).to.deep.equal(['A'])
      expect(await localTitles(A)).to.deep.equal(['one'])
    })

    it('persists a cache that both the committed server and the local side agree on', async function() {
      const { A, B } = harness.clients

      await A.createBookmark('gone', 'http://gone.example/', await A.rootId())
      await harness.sync('A')
      await harness.sync('B')

      // The server drops 'gone' while B still has it; B adds 'kept'
      await A.removeBookmark((await localBookmarkByTitle(A, 'gone')).id)
      await harness.sync('A')
      await B.createBookmark('kept', 'http://kept.example/', await B.rootId())

      B.account.onSyncProcessCreated = (syncProcess) => {
        syncProcess.setInterruptAfterCommit()
      }
      await B.account.sync()
      expect(B.account.getData().error).to.contain('E026')

      // The commit landed, so the server has 'kept' and no longer has 'gone'.
      // The local plan has not run, so B's tree still has 'gone'. The cache is
      // exactly that common ancestor: it must not drop 'gone' (the local side
      // still has it, and dropping it would make the next scan think the item
      // was created locally and resurrect it) and it must not gain anything B
      // has not got yet.
      expect(serverTitles(harness)).to.deep.equal(['kept'])
      expect(await localTitles(B)).to.deep.equal(['gone', 'kept'])
      expect(titles(await B.account.storage.getCache())).to.deep.equal(['gone', 'kept'])

      B.account.onSyncProcessCreated = null
      await B.account.sync()
      expect(B.account.getData().error).to.not.be.ok
      expect(serverTitles(harness)).to.deep.equal(['kept'])
      expect(await localTitles(B)).to.deep.equal(['kept'])
    })

    it('keeps mappings and the id counter usable after a failed commit', async function() {
      const { A, B } = harness.clients

      await A.createBookmark('shared', 'http://shared.example/', await A.rootId())
      await harness.sync('A')
      await harness.sync('B')

      await B.createBookmark('first', 'http://first.example/', await B.rootId())
      const server = await B.account.getServer()
      server.failNextCommit = new Error('simulated push failure')
      await B.account.sync()
      expect(B.account.getData().error).to.be.ok

      // The server plan's mappings must not survive the failed commit: adding
      // another item and retrying has to create both exactly once.
      await B.createBookmark('second', 'http://second.example/', await B.rootId())
      await harness.syncClient('B')

      const tree = harness.serverTree()
      const serverIds = tree.children.map((child) => String(child.id))
      expect(new Set(serverIds).size).to.equal(serverIds.length)
      expect(serverTitles(harness)).to.deep.equal(['first', 'second', 'shared'])
      expect(await localTitles(B)).to.deep.equal(['first', 'second', 'shared'])
    })

    it('does not record server reorders before the commit that makes them durable', async function() {
      const { A, B } = harness.clients

      const folderId = await A.createFolder('ordered', await A.rootId())
      for (const title of ['one', 'two', 'three']) {
        await A.createBookmark(title, `http://${title}.example/`, folderId)
      }
      await harness.sync('A', 'B')
      expect(harness.server.writes).to.deep.equal(['A'])

      // B reorders locally, so its sync has to push that order to the server
      const resource = await B.getResource()
      const folder = (await resource.getBookmarksTree(true)).children
        .find((child) => child.title === 'ordered')
      const reversed = folder.children.slice().reverse()
      await resource.orderFolder(
        folder.id,
        reversed.map((item) => ({ type: item.type, id: item.id }))
      )

      B.account.onSyncProcessCreated = (syncProcess) => {
        const executeServerReorders = syncProcess.executeServerReorders.bind(syncProcess)
        syncProcess.executeServerReorders = async(reorderings) => {
          if (reorderings && reorderings.peekActions().length) {
            // A progress tick just before the drain persists the pending
            // reorders: that continuation is what a resume starts from.
            await B.account.progressCallback(0.9, Math.max(1, syncProcess.getActionsDone()))
            // Stop at the first server reorder, after it has left its diff but
            // before its commit -- the window this test is about.
            syncProcess.setInterruptAfterActions(syncProcess.getActionsDone() + 1)
          }
          return executeServerReorders(reorderings)
        }
      }

      await B.account.sync()
      B.account.onSyncProcessCreated = null
      expect(B.account.getData().error).to.contain('E026')

      // The reorder only reached the adapter, whose staged snapshot is gone
      // with the process: the server still has the old order.
      expect(folderTitles(harness.serverTree(), 'ordered')).to.deep.equal(['one', 'two', 'three'])
      expect(harness.server.writes).to.deep.equal(['A'])

      // The interrupt must not have recorded the drained reorder as done: the
      // continuation still has the action for a resume to replay.
      const continuation = await B.account.storage.getCurrentContinuation()
      expect(continuation).to.be.ok
      expect(continuation.serverReorders).to.have.length(1)

      await B.account.sync()
      expect(B.account.getData().error).to.not.be.ok

      // The reorder was pushed exactly once, after the resume committed it
      expect(harness.server.writes).to.deep.equal(['A', 'B'])
      expect(folderTitles(harness.serverTree(), 'ordered')).to.deep.equal(['three', 'two', 'one'])
      expect(folderTitles(await B.localTree(), 'ordered')).to.deep.equal(['three', 'two', 'one'])
      expect((await B.localTree()).children
        .find((child) => child.title === 'ordered').children).to.have.length(3)
      expect(await B.account.storage.getCurrentContinuation()).to.not.be.ok
    })

    it('persists local progress before a server reorder commit fails', async function() {
      const { A, B } = harness.clients
      const folderId = await A.createFolder('ordered', await A.rootId())
      for (const title of ['one', 'two', 'three']) {
        await A.createBookmark(title, `http://${title}.example/`, folderId)
      }
      await harness.sync('A', 'B')

      // A adds a bookmark that B must CREATE locally, while B adds a local
      // bookmark and reorders the folder so B needs both commits (content +
      // reorder). No manual progressCallback call: under isTest the throttled
      // tick is a no-op, so executeServerReorders itself must flush local
      // progress before suspending persistence for the reorder commit.
      await A.createBookmark('from-server', 'http://from-server.example/', folderId)
      await harness.sync('A')

      const resource = await B.getResource()
      const bFolder = (await resource.getBookmarksTree(true)).children
        .find((child) => child.title === 'ordered')
      await B.createBookmark('from-local', 'http://from-local.example/', bFolder.id)
      const updatedFolder = (await resource.getBookmarksTree(true)).children
        .find((child) => child.title === 'ordered')
      await resource.orderFolder(
        updatedFolder.id,
        updatedFolder.children.slice().reverse()
          .map((item) => ({ type: item.type, id: item.id }))
      )

      const server = await B.account.getServer()
      const commit = server.onSyncCommit.bind(server)
      let commits = 0
      server.onSyncCommit = async() => {
        commits++
        if (commits === 2) {
          throw new RemoteFileChangedError()
        }
        return commit()
      }

      await B.account.sync()
      expect(commits).to.equal(2)
      expect(B.account.getData().error).to.contain('E060')

      // Local CREATE already ran before the reorder commit failed; the
      // continuation must record that it finished (now at the reorder stage)
      // so resuming does not create 'from-server' a second time.
      const continuation = await B.account.storage.getCurrentContinuation()
      expect(continuation).to.be.ok
      expect(continuation.serverReorders).to.be.an('array')
      expect(continuation.localPlanStage2).to.be.undefined

      server.onSyncCommit = commit
      await B.account.sync()
      expect(B.account.getData().error).to.not.be.ok

      const expected = ['from-local', 'from-server', 'one', 'three', 'two']
      const localOrder = folderTitles(await B.localTree(), 'ordered')
      const serverOrder = folderTitles(harness.serverTree(), 'ordered')
      expect(localOrder.slice().sort()).to.deep.equal(expected)
      expect(serverOrder.slice().sort()).to.deep.equal(expected)
      expect(serverOrder[0]).to.equal('from-local')
      expect(await B.account.storage.getCurrentContinuation()).to.not.be.ok
    })

    it('does not commit a second time when there are no reorders', async function() {
      const { A } = harness.clients
      const server = await A.account.getServer()
      let commits = 0
      const commit = server.onSyncCommit.bind(server)
      server.onSyncCommit = async() => {
        commits++
        return commit()
      }

      await A.createBookmark('one', 'http://one.example/', await A.rootId())
      await A.account.sync()
      expect(A.account.getData().error).to.not.be.ok

      // One commit for the server plan; the reorder commit has nothing to do
      // and must not hash and upload the unchanged tree again.
      expect(commits).to.equal(1)
      expect(harness.server.writes).to.deep.equal(['A'])
    })

    // A progress tick that passed canPersistProgress before the server
    // reorders started, but only gets to write once they are drained from
    // their diff and not committed yet, must not store a continuation without
    // them: if the commit then fails, the resumed sync would never reorder
    // the server.
    it('does not let an earlier tick persist drained server reorders', async function() {
      const { A } = harness.clients
      const root = await A.rootId()
      for (const title of ['a', 'b', 'c']) {
        await A.createBookmark(title, `http://${title}.example/`, root)
      }
      await harness.sync('A')

      // A server CREATE, so actions are done, and a reorder for the server
      await A.createBookmark('d', 'http://d.example/', root)
      const resource = await A.getResource()
      const children = (await resource.getBookmarksTree(true)).children
      const byTitle = Object.fromEntries(children.map((child) => [child.title, child]))
      const order = ['d', 'c', 'b', 'a']
      await resource.orderFolder(root, order.map((title) => ({ type: byTitle[title].type, id: byTitle[title].id })))

      const server = await A.account.getServer()
      let release
      const gate = new Promise((resolve) => { release = resolve })
      let tick = null
      let commits = 0
      const commit = server.onSyncCommit.bind(server)
      server.onSyncCommit = async() => {
        commits++
        if (commits === 2) {
          // The reorder commit: the reorders are drained by now. Let the
          // earlier tick write, then fail the upload the way a dropped
          // connection would -- an error that keeps the continuation.
          release()
          await tick
          throw new NetworkError()
        }
        return commit()
      }
      A.account.onSyncProcessCreated = (syncProcess) => {
        const executeServerReorders = syncProcess.executeServerReorders.bind(syncProcess)
        syncProcess.executeServerReorders = async(reorderings) => {
          // A tick that is past its entry check and waits in saveCache
          const cache = A.account.localCachingResource
          const isCacheDirty = cache.isCacheDirty.bind(cache)
          const saveCache = cache.saveCache.bind(cache)
          let held = false
          cache.isCacheDirty = () => true
          cache.saveCache = async(...args) => {
            if (!held) {
              held = true
              await gate
            }
            cache.isCacheDirty = isCacheDirty
            return saveCache(...args)
          }
          tick = A.account.persistProgress()
          return executeServerReorders(reorderings)
        }
      }

      await A.account.sync()
      A.account.onSyncProcessCreated = null
      server.onSyncCommit = commit
      expect(commits).to.equal(2)
      expect(A.account.getData().error).to.contain('E017')
      expect(await A.account.storage.getCurrentContinuation()).to.be.ok

      await harness.syncClient('A')
      expect(harness.serverTree().children.map((child) => child.title)).to.deep.equal(order)
      expect((await A.localTree()).children.map((child) => child.title)).to.deep.equal(order)
    })
  })

  // Once the server has committed, the local plan is all that is left, and how
  // far it got has to be on record: a resume must neither repeat the server
  // plan nor the local actions already done.
  describe('progress of the local plan on the fake file-snapshot backend', function() {
    let harness

    beforeEach(async function() {
      harness = await createFileSnapshotHarness()
    })
    afterEach(async function() {
      if (harness) {
        await harness.dispose()
        harness = null
      }
    })

    // A has one change for the server (so the server plan does something) and
    // two of the server's to apply locally
    async function pendingInBothDirections() {
      const { A, B } = harness.clients
      await A.createBookmark('seed', 'http://seed.example/', await A.rootId())
      await harness.sync('A', 'B')
      await B.createBookmark('fromB1', 'http://fromb1.example/', await B.rootId())
      await B.createBookmark('fromB2', 'http://fromb2.example/', await B.rootId())
      await harness.sync('B')
      await A.createBookmark('fromA', 'http://froma.example/', await A.rootId())
    }

    it('records the commit before the first local action runs', async function() {
      const { A } = harness.clients
      await pendingInBothDirections()

      // What a process killed during the local plan would leave behind: there
      // is no failure path to write anything then, and the throttled ticks may
      // be seconds away.
      const resource = await A.getResource()
      const createBookmark = resource.createBookmark.bind(resource)
      let stored
      resource.createBookmark = async(bookmark) => {
        if (stored === undefined) {
          stored = null
          stored = await A.account.storage.getCurrentContinuation()
        }
        return createBookmark(bookmark)
      }
      await A.account.sync()
      resource.createBookmark = createBookmark
      expect(A.account.getData().error).to.not.be.ok

      expect(stored).to.be.ok
      expect(stored.committedRevision).to.be.a('string').and.not.empty
      expect(await localTitles(A)).to.deep.equal(['fromA', 'fromB1', 'fromB2', 'seed'])
    })

    it('does not repeat local actions done before the local plan failed', async function() {
      const { A } = harness.clients
      await pendingInBothDirections()

      let syncProcess
      A.account.onSyncProcessCreated = (process) => {
        syncProcess = process
      }
      // The first local create goes through; the second fails with a network
      // error once the first has been counted as done. No tick has run since
      // the commit (they are off under test), so only what the failure path
      // writes can tell the resume that the first one is done.
      const resource = await A.getResource()
      const createBookmark = resource.createBookmark.bind(resource)
      let calls = 0
      let doneBefore
      resource.createBookmark = async(bookmark) => {
        calls++
        if (calls === 1) {
          doneBefore = syncProcess.getActionsDone()
          return createBookmark(bookmark)
        }
        while (syncProcess.getActionsDone() <= doneBefore) {
          await new Promise((resolve) => setTimeout(resolve, 5))
        }
        throw new NetworkError()
      }
      await A.account.sync()
      resource.createBookmark = createBookmark
      A.account.onSyncProcessCreated = null
      expect(A.account.getData().error).to.contain('E017')

      const writes = [...harness.server.writes]
      const created = (await A.localTree()).children.filter((child) => child.title.startsWith('fromB'))
      expect(created).to.have.length(1)
      expect(await A.account.storage.getCurrentContinuation()).to.be.ok

      await A.account.sync()
      expect(A.account.getData().error).to.not.be.ok

      // Every item once, and the one created before the failure is still the
      // same item rather than a second one
      const tree = await A.localTree()
      expect(titles(tree)).to.deep.equal(['fromA', 'fromB1', 'fromB2', 'seed'])
      expect(String(tree.children.find((child) => child.title === created[0].title).id)).to.equal(String(created[0].id))
      expect(serverTitles(harness)).to.deep.equal(['fromA', 'fromB1', 'fromB2', 'seed'])
      expect(harness.server.writes).to.deep.equal(writes)
    })
  })

  // Unidirectional has a commit point of its own for either direction: towards
  // LOCAL (slave) it commits before the first local action, like Default;
  // towards SERVER (overwrite) everything it changes lives on the server, so
  // the one commit comes at the very end.
  describe('unidirectional strategies on the fake file-snapshot backend', function() {
    let harness

    beforeEach(async function() {
      harness = await createFileSnapshotHarness()
    })
    afterEach(async function() {
      if (harness) {
        await harness.dispose()
        harness = null
      }
    })

    async function countCommits(client) {
      const server = await client.account.getServer()
      const commit = server.onSyncCommit.bind(server)
      const counter = { count: 0 }
      server.onSyncCommit = async() => {
        counter.count++
        return commit()
      }
      return counter
    }

    async function bothSyncedWith(title) {
      const { A } = harness.clients
      await A.createBookmark(title, `http://${title}.example/`, await A.rootId())
      await harness.sync('A', 'B')
    }

    it('leaves the local tree alone when the commit of a slave sync fails', async function() {
      const { A, B } = harness.clients
      await bothSyncedWith('shared')

      await A.createBookmark('later', 'http://later.example/', await A.rootId())
      await harness.sync('A')
      await B.createBookmark('local', 'http://local.example/', await B.rootId())

      const server = await B.account.getServer()
      server.failNextCommit = new RemoteFileChangedError()
      await B.account.sync('slave')
      expect(B.account.getData().error).to.contain('E060')

      // The revert plan only runs after the commit: B neither lost its own
      // bookmark nor gained the server's.
      expect(await localTitles(B)).to.deep.equal(['local', 'shared'])
      expect(serverTitles(harness)).to.deep.equal(['later', 'shared'])

      await B.account.sync('slave')
      expect(B.account.getData().error).to.not.be.ok
      expect(await localTitles(B)).to.deep.equal(['later', 'shared'])
      expect(serverTitles(harness)).to.deep.equal(['later', 'shared'])
    })

    it('resumes an interrupted slave sync without committing or creating anything again', async function() {
      const { A, B } = harness.clients
      await bothSyncedWith('seed')

      await A.createBookmark('fromA1', 'http://froma1.example/', await A.rootId())
      await A.createBookmark('fromA2', 'http://froma2.example/', await A.rootId())
      await harness.sync('A')
      const writes = [...harness.server.writes]

      // Stop after the first local action of the revert plan
      B.account.onSyncProcessCreated = (syncProcess) => {
        syncProcess.setInterruptAfterActions(1)
      }
      await B.account.sync('slave')
      B.account.onSyncProcessCreated = null
      expect(B.account.getData().error).to.contain('E026')

      // The commit came first, so the progress of the local plan was recorded
      const continuation = await B.account.storage.getCurrentContinuation()
      expect(continuation).to.be.ok
      expect(continuation.strategy).to.equal('unidirectional')
      expect(continuation.committedRevision).to.be.a('string').and.not.empty

      const created = (await B.localTree()).children.filter((child) => child.title.startsWith('fromA'))
      expect(created).to.not.be.empty

      const commits = await countCommits(B)
      await B.account.sync('slave')
      expect(B.account.getData().error).to.not.be.ok

      // The resumed run knows the server is committed, and what it had already
      // created locally is still the same item rather than a second one.
      expect(commits.count).to.equal(0)
      expect(harness.server.writes).to.deep.equal(writes)
      const tree = await B.localTree()
      expect(titles(tree)).to.deep.equal(['fromA1', 'fromA2', 'seed'])
      for (const bookmark of created) {
        expect(String(tree.children.find((child) => child.title === bookmark.title).id)).to.equal(String(bookmark.id))
      }
      expect(serverTitles(harness)).to.deep.equal(['fromA1', 'fromA2', 'seed'])
    })

    it('does not commit when a slave profile is only checked for changes', async function() {
      const { A, B } = harness.clients
      await bothSyncedWith('shared')
      await A.createBookmark('later', 'http://later.example/', await A.rootId())
      await harness.sync('A')
      await B.account.setData({ strategy: 'slave' })

      const commits = await countCommits(B)
      const pending = await B.account.detectChanges()
      expect(B.account.getData().error).to.not.be.ok
      expect(pending).to.deep.include({ local: 1, server: 0 })
      expect(commits.count).to.equal(0)
      expect(await localTitles(B)).to.deep.equal(['shared'])
    })

    it('leaves the server and the stored state alone when the commit of an overwrite fails', async function() {
      const { A, B } = harness.clients
      await bothSyncedWith('shared')

      await A.createBookmark('later', 'http://later.example/', await A.rootId())
      await harness.sync('A')
      await B.createBookmark('local', 'http://local.example/', await B.rootId())
      const cacheBefore = titles(await B.account.storage.getCache())

      const server = await B.account.getServer()
      server.failNextCommit = new RemoteFileChangedError()
      await B.account.sync('overwrite')
      expect(B.account.getData().error).to.contain('E060')

      expect(serverTitles(harness)).to.deep.equal(['later', 'shared'])
      expect(await localTitles(B)).to.deep.equal(['local', 'shared'])
      // Nothing the server did not take was recorded as synced
      expect(titles(await B.account.storage.getCache())).to.deep.equal(cacheBefore)
      expect(await B.account.storage.getCurrentContinuation()).to.not.be.ok

      await B.account.sync('overwrite')
      expect(B.account.getData().error).to.not.be.ok
      expect(serverTitles(harness)).to.deep.equal(['local', 'shared'])
      expect(await localTitles(B)).to.deep.equal(['local', 'shared'])
    })

    it('starts an interrupted overwrite over without creating anything twice', async function() {
      const { B } = harness.clients
      await bothSyncedWith('seed')

      await B.createBookmark('fromB1', 'http://fromb1.example/', await B.rootId())
      await B.createBookmark('fromB2', 'http://fromb2.example/', await B.rootId())
      const writes = [...harness.server.writes]
      const cacheBefore = titles(await B.account.storage.getCache())

      B.account.onSyncProcessCreated = (syncProcess) => {
        syncProcess.setInterruptAfterActions(1)
      }
      await B.account.sync('overwrite')
      B.account.onSyncProcessCreated = null
      expect(B.account.getData().error).to.contain('E026')

      // The interrupt came before the one commit of an overwrite: the server
      // has none of it, so there is nothing to resume from.
      expect(harness.server.writes).to.deep.equal(writes)
      expect(serverTitles(harness)).to.deep.equal(['seed'])
      expect(await B.account.storage.getCurrentContinuation()).to.not.be.ok
      expect(titles(await B.account.storage.getCache())).to.deep.equal(cacheBefore)

      await B.account.sync('overwrite')
      expect(B.account.getData().error).to.not.be.ok
      expect(serverTitles(harness)).to.deep.equal(['fromB1', 'fromB2', 'seed'])
      expect(await localTitles(B)).to.deep.equal(['fromB1', 'fromB2', 'seed'])
      expect(harness.server.writes).to.deep.equal([...writes, 'B'])
    })
  })

  describe('git smart-HTTP backend', function() {
    it('does not advance the local tree when the push is rejected', async function() {
      setGitHttpClient(httpNode)
      const server = await createGitHttpServer()
      let account
      try {
        await seedGitServer(server, 'shared')

        account = await Account.create({ ...gitData(server), ...(await createTestLocalRoot()) })
        await account.init()
        await account.sync()
        expect(account.getData().error).to.not.be.ok
        expect(await gitLocalTitles(account)).to.deep.equal(['shared'])

        // A server-side change the account has not seen, and a local change
        await seedGitServer(server, 'later')
        await createLocalBookmark(account, 'local')

        // Reject the next push by moving the branch to a commit that is not a
        // descendant of the revision this sync read.
        let raced = false
        server.beforeRequest = async(req) => {
          if (!raced && req.method === 'POST' && req.url.includes('git-receive-pack')) {
            raced = true
            const tree = (await server.git(['rev-parse', 'refs/heads/main^{tree}'])).trim()
            const oid = (await server.git(['commit-tree', tree, '-m', 'concurrent writer'])).trim()
            await server.git(['update-ref', 'refs/heads/main', oid])
          }
        }

        await account.sync()
        server.beforeRequest = null
        expect(raced).to.be.true
        expect(account.getData().error).to.be.ok

        // The push failed, so no local action ran: 'later' is not local yet.
        expect(await gitLocalTitles(account)).to.deep.equal(['local', 'shared'])
        expect(await gitServerTitles(server)).to.deep.equal(['later', 'shared'])

        await account.sync()
        expect(account.getData().error).to.not.be.ok
        expect(await gitLocalTitles(account)).to.deep.equal(['later', 'local', 'shared'])
        expect(await gitServerTitles(server)).to.deep.equal(['later', 'local', 'shared'])
      } finally {
        if (account) {
          await clearLocalResource(account)
          await account.delete()
        }
        await server.close()
        setGitHttpClient(null)
      }
    })

    // The slave strategy changes nothing on the server, but the file may
    // still have to be written: here it carries ids derived for an item that
    // had none, which the next read could otherwise assign differently.
    it('writes back derived ids in a slave sync', async function() {
      setGitHttpClient(httpNode)
      const server = await createGitHttpServer()
      let account
      try {
        await seedGitServer(server, 'shared')
        await addIdlessBookmarkOnGitServer(server, 'derived')
        const before = (await server.git(['rev-parse', 'refs/heads/main'])).trim()
        expect(XbelSerializer.deserializeFile(await server.git(['show', 'main:bookmarks.xbel'])).persistIds).to.be.true

        account = await Account.create({
          ...gitData(server),
          strategy: 'slave',
          ...(await createTestLocalRoot()),
        })
        await account.init()
        await account.sync()
        expect(account.getData().error).to.not.be.ok
        expect(await gitLocalTitles(account)).to.deep.equal(['derived', 'shared'])

        expect((await server.git(['rev-parse', 'refs/heads/main'])).trim()).to.not.equal(before)
        const written = XbelSerializer.deserializeFile(await server.git(['show', 'main:bookmarks.xbel']))
        const derived = written.tree.children.find((child) => child.title === 'derived')
        expect(written.persistIds).to.not.be.ok
        expect(derived.id).to.be.ok
      } finally {
        if (account) {
          await clearLocalResource(account)
          await account.delete()
        }
        await server.close()
        setGitHttpClient(null)
      }
    })
  })
})
