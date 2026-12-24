import Controller from '../lib/Controller'
import { ResourceLockedError } from '../errors/Error'
import { Bookmark, Folder, hydrate } from '../lib/Tree'
import { expect, expectTreeEqual } from './utils'
import { createFileSnapshotHarness } from './file-snapshot-harness'
import { backupName, parseBackupName, selectBackupsToKeep } from '../lib/FileBackups'

const DAY = 24 * 60 * 60 * 1000

function folder(title, children = []) {
  return new Folder({ title, children })
}

function bookmark(title, url) {
  return new Bookmark({ title, url })
}

function topFolder(tree, title) {
  return tree.children.find((child) => child instanceof Folder && child.title === title)
}

/** The tree a backup of the fake file backend holds */
function backupTree(content) {
  return hydrate(JSON.parse(content))
}

/**
 * Backups of the bookmarks file (FileBackups), through real accounts on the
 * fake file backend, whose backups are kept in memory beside its "file"
 */
describe('File backups', function() {
  this.timeout(120000)
  this.slow(20000)

  let harness

  before(async function() {
    const controller = await Controller.getSingleton()
    controller.setEnabled(false)
  })
  after(async function() {
    const controller = await Controller.getSingleton()
    controller.setEnabled(true)
  })

  beforeEach(async function() {
    harness = await createFileSnapshotHarness({ labels: ['A', 'B'], accountData: { backups: true } })
  })
  afterEach(async function() {
    if (harness) {
      await harness.dispose()
      harness = null
    }
  })

  async function restore(label, backupId) {
    const { account } = harness.clients[label]
    const result = await account.restoreBackup(backupId)
    const error = account.getData().error
    if (error) {
      throw new Error(`Client ${label} failed to restore: ${error}`)
    }
    expect(result).to.deep.equal({ restored: true })
  }

  function titles(tree) {
    return tree.children.map((child) => child.title).sort()
  }

  describe('backing up', function() {
    it('backs up the file it is about to overwrite', async function() {
      const { A } = harness.clients
      await A.createBookmark('one', 'http://one.example/')
      await harness.sync('A')
      // Creating the file has nothing to back up
      expect(harness.server.backups.size).to.equal(0)

      await A.createBookmark('two', 'http://two.example/')
      await harness.sync('A')
      expect(harness.server.backups.size).to.equal(1)
      const [[name, content]] = [...harness.server.backups]
      expect(parseBackupName('bookmarks.xbel', name)).to.be.a('number')
      expectTreeEqual(backupTree(content), folder('root', [
        bookmark('one', 'http://one.example/'),
      ]), false)
      expect(A.account.getData().lastBackupAt).to.equal(parseBackupName('bookmarks.xbel', name))
      expect(A.account.getData().backupError).to.equal(null)
    })

    it('backs up once a day, also across devices', async function() {
      const { A, B } = harness.clients
      await A.createBookmark('one', 'http://one.example/')
      await harness.sync('A', 'B')
      expect(harness.server.backups.size).to.equal(0)

      await A.createBookmark('two', 'http://two.example/')
      await harness.sync('A')
      expect(harness.server.backups.size).to.equal(1)

      await A.createBookmark('three', 'http://three.example/')
      await harness.sync('A')
      // B has never seen a backup, so it looks -- and finds today's
      await B.createBookmark('four', 'http://four.example/')
      await harness.sync('B')
      expect(harness.server.backups.size).to.equal(1)
      expect(B.account.getData().lastBackupAt).to.equal(A.account.getData().lastBackupAt)
    })

    it('backs up nothing when the sync writes nothing', async function() {
      const { A } = harness.clients
      await A.createBookmark('one', 'http://one.example/')
      await harness.sync('A', 'A', 'A')
      expect(harness.server.backups.size).to.equal(0)
    })

    it('backs up nothing when backups are off', async function() {
      const { A } = harness.clients
      await A.account.setData({ backups: false })
      await A.createBookmark('one', 'http://one.example/')
      await harness.sync('A')
      await A.createBookmark('two', 'http://two.example/')
      await harness.sync('A')
      expect(harness.server.backups.size).to.equal(0)
    })

    it('backs up on a new day and prunes the old backups by their tiers', async function() {
      const { A } = harness.clients
      await A.createBookmark('one', 'http://one.example/')
      await harness.sync('A')

      // Forty days of backups, the newest from yesterday, and a file of the user's
      const now = Date.now()
      for (let i = 1; i <= 40; i++) {
        harness.server.backups.set(backupName('bookmarks.xbel', now - i * DAY), 'day ' + i)
      }
      harness.server.backups.set('notes.txt', 'mine')
      await A.account.setData({ lastBackupAt: now - DAY })

      await A.createBookmark('two', 'http://two.example/')
      await harness.sync('A')

      const all = [...harness.server.backups.keys()]
        .filter((name) => name !== 'notes.txt')
        .map((name) => ({ name, date: parseBackupName('bookmarks.xbel', name) }))
      // Today's is there, and nothing that the tiers would drop
      expect(all.some(({ date }) => Date.now() - date < DAY && date > now - DAY)).to.equal(true)
      expect(selectBackupsToKeep(all).size).to.equal(all.length)
      expect(all.length).to.be.below(41)
      expect(harness.server.backups.get('notes.txt')).to.equal('mine')
    })

    it('syncs on when the backup fails, and tells', async function() {
      const { A } = harness.clients
      await A.createBookmark('one', 'http://one.example/')
      await harness.sync('A')

      harness.server.failBackups = new Error('The backup folder is full')
      await A.createBookmark('two', 'http://two.example/')
      await harness.sync('A')
      expectTreeEqual(harness.serverTree(), folder('root', [
        bookmark('one', 'http://one.example/'),
        bookmark('two', 'http://two.example/'),
      ]), false)
      expect(A.account.getData().backupError).to.contain('The backup folder is full')

      harness.server.failBackups = null
      await A.createBookmark('three', 'http://three.example/')
      await harness.sync('A')
      expect(harness.server.backups.size).to.equal(1)
      expect(A.account.getData().backupError).to.equal(null)
    })
  })

  describe('restoring', function() {
    it('lists the backups, newest first', async function() {
      const { A } = harness.clients
      const now = Date.now()
      harness.server.backups.set(backupName('bookmarks.xbel', now - 2 * DAY), '{}')
      harness.server.backups.set(backupName('bookmarks.xbel', now - DAY), '{}')
      harness.server.backups.set('notes.txt', 'mine')
      const backups = await A.account.listBackups()
      expect(backups.map((backup) => backup.name)).to.deep.equal([
        backupName('bookmarks.xbel', now - DAY),
        backupName('bookmarks.xbel', now - 2 * DAY),
      ])
    })

    it('restores a backup on the server and here, past the failsafe, and can be undone', async function() {
      const { A } = harness.clients
      await A.createBookmark('one', 'http://one.example/')
      await harness.sync('A')
      // Enough to trip the failsafe when the backup takes it away again
      for (let i = 0; i < 10; i++) {
        await A.createBookmark('new ' + i, `http://new${i}.example/`)
      }
      await harness.sync('A')
      const [backup] = await A.account.listBackups()
      expect(backup).to.not.be.undefined

      await restore('A', backup.id)
      const restored = folder('root', [bookmark('one', 'http://one.example/')])
      expectTreeEqual(harness.serverTree(), restored, false)
      const local = await A.localTree()
      expectTreeEqual(local, folder(local.title, restored.children), false)

      // The file it replaced was backed up first
      const backups = await A.account.listBackups()
      const replaced = backups.find((other) => other.id !== backup.id)
      expect(replaced).to.not.be.undefined
      expect(backupTree(harness.server.backups.get(replaced.id)).children).to.have.length(11)

      await restore('A', replaced.id)
      expect(harness.serverTree().children).to.have.length(11)
      expect((await A.localTree()).children).to.have.length(11)
    })

    it('leaves the other devices to their failsafe', async function() {
      const { A, B } = harness.clients
      await A.createBookmark('one', 'http://one.example/')
      await harness.sync('A')
      for (let i = 0; i < 10; i++) {
        await A.createBookmark('new ' + i, `http://new${i}.example/`)
      }
      await harness.sync('A', 'B')
      const [backup] = await A.account.listBackups()
      await restore('A', backup.id)

      await B.account.sync()
      expect(B.account.getData().error).to.contain('E050')
      expect((await B.localTree()).children).to.have.length(11)
    })

    it('does not restore without backing up the file first', async function() {
      const { A } = harness.clients
      await A.createBookmark('one', 'http://one.example/')
      await harness.sync('A')
      await A.createBookmark('two', 'http://two.example/')
      await harness.sync('A')
      const [backup] = await A.account.listBackups()

      harness.server.backups.set = () => { throw new Error('The backup folder is full') }
      await A.account.restoreBackup(backup.id)
      expect(A.account.getData().error).to.contain('The backup folder is full')
      expect(harness.serverTree().children).to.have.length(2)
      expect((await A.localTree()).children).to.have.length(2)
    })

    it('restores only the folder a profile syncs', async function() {
      const { A, B } = harness.clients
      await A.account.setData({ bookmark_file_folder: '/Device A' })
      await B.account.setData({ bookmark_file_folder: '/Device B' })
      await A.createBookmark('a1', 'http://a1.example/')
      await B.createBookmark('b1', 'http://b1.example/')
      await harness.sync('A', 'B')

      await A.createBookmark('a2', 'http://a2.example/')
      await harness.sync('A')
      await B.createBookmark('b2', 'http://b2.example/')
      await harness.sync('B')

      const [backup] = await A.account.listBackups()
      await restore('A', backup.id)

      const server = harness.serverTree()
      expectTreeEqual(topFolder(server, 'Device A'), folder('Device A', [
        bookmark('a1', 'http://a1.example/'),
      ]), false)
      expectTreeEqual(topFolder(server, 'Device B'), folder('Device B', [
        bookmark('b1', 'http://b1.example/'),
        bookmark('b2', 'http://b2.example/'),
      ]), false)
      const local = await A.localTree()
      expectTreeEqual(local, folder(local.title, [bookmark('a1', 'http://a1.example/')]), false)

      // B still syncs its own folder as before
      await B.createBookmark('b3', 'http://b3.example/')
      await harness.sync('B')
      expect(topFolder(harness.serverTree(), 'Device B').children).to.have.length(3)
      expect(topFolder(harness.serverTree(), 'Device A').children).to.have.length(1)
    })

    it('refuses a backup without the folder the profile syncs', async function() {
      const { A, B } = harness.clients
      await B.account.setData({ bookmark_file_folder: '/Device B' })
      await B.createBookmark('b1', 'http://b1.example/')
      await harness.sync('B')

      await A.account.setData({ bookmark_file_folder: '/Device A' })
      await A.createBookmark('a1', 'http://a1.example/')
      await harness.sync('A')
      // A's first write backed up the file from before it had a folder
      const [backup] = await A.account.listBackups()
      await A.account.restoreBackup(backup.id)
      expect(A.account.getData().error).to.contain('E064')
      expect(topFolder(harness.serverTree(), 'Device A').children).to.have.length(1)
    })

    it('keeps the sync state when a restore fails before writing anything', async function() {
      const { A, B } = harness.clients
      await A.createBookmark('one', 'http://one.example/')
      await A.createBookmark('two', 'http://two.example/')
      await harness.sync('A', 'B')
      await A.createBookmark('three', 'http://three.example/')
      await harness.sync('A', 'B')
      const [backup] = await A.account.listBackups()

      // Another device has pruned the backup in the meantime
      harness.server.backups.delete(backup.id)
      const result = await A.account.restoreBackup(backup.id)
      expect(result.restored).to.be.false
      expect(result.error).to.contain('No such backup')
      expect(A.account.getData().error).to.contain('No such backup')
      expect(harness.serverTree().children).to.have.length(3)

      // The cache and mappings survived: a removal on B reaches A rather than
      // coming back from A as a merge would bring it back
      const one = (await B.localTree()).children.find((child) => child.title === 'one')
      await B.removeBookmark(one.id)
      await harness.sync('B', 'A')
      expect(A.account.getData().error).to.not.be.ok
      expect(titles(await A.localTree())).to.deep.equal(['three', 'two'])
      expect(titles(harness.serverTree())).to.deep.equal(['three', 'two'])
    })

    it('fails a restore that finds the server locked rather than syncing later', async function() {
      const { A } = harness.clients
      await A.createBookmark('one', 'http://one.example/')
      await harness.sync('A')
      await A.createBookmark('two', 'http://two.example/')
      await harness.sync('A')
      const [backup] = await A.account.listBackups()

      const server = await A.account.getServer()
      const onSyncStart = server.onSyncStart
      server.onSyncStart = async() => { throw new ResourceLockedError() }
      let result
      try {
        result = await A.account.restoreBackup(backup.id)
      } finally {
        server.onSyncStart = onSyncStart
      }
      expect(result.restored).to.be.false
      expect(result.error).to.contain('E037')
      // Nothing left to run later as a plain slave sync
      expect(A.account.getData().scheduled).to.not.be.ok
      expect(harness.serverTree().children).to.have.length(2)
      expect((await A.localTree()).children).to.have.length(2)
    })

    it('tells that a restore did not start', async function() {
      const { A } = harness.clients
      await A.createBookmark('one', 'http://one.example/')
      await harness.sync('A')
      await A.createBookmark('two', 'http://two.example/')
      await harness.sync('A')
      const [backup] = await A.account.listBackups()

      // Another sync of the profile is running
      await A.account.setData({ syncing: 0.5 })
      let result
      try {
        result = await A.account.restoreBackup(backup.id)
      } finally {
        await A.account.setData({ syncing: false })
      }
      expect(result).to.deep.equal({ restored: false })
      expect(harness.serverTree().children).to.have.length(2)
      expect((await A.localTree()).children).to.have.length(2)
    })

    it('resumes an interrupted restore past the failsafe', async function() {
      const { A } = harness.clients
      await A.createBookmark('one', 'http://one.example/')
      await harness.sync('A')
      for (let i = 0; i < 10; i++) {
        await A.createBookmark('new ' + i, `http://new${i}.example/`)
      }
      await harness.sync('A')
      const [backup] = await A.account.listBackups()

      // Stop after the first local removal, once the restore is committed
      A.account.onSyncProcessCreated = (syncProcess) => {
        syncProcess.setInterruptAfterActions(1)
      }
      try {
        await A.account.restoreBackup(backup.id)
      } finally {
        A.account.onSyncProcessCreated = null
      }
      expect(A.account.getData().error).to.contain('E026')
      const continuation = await A.account.storage.getCurrentContinuation()
      expect(continuation).to.be.ok
      expect(continuation.skipFailsafe).to.be.true

      // The rest of the removals would trip the failsafe on their own
      await A.account.sync('slave')
      expect(A.account.getData().error).to.not.be.ok
      const restored = folder('root', [bookmark('one', 'http://one.example/')])
      expectTreeEqual(harness.serverTree(), restored, false)
      const local = await A.localTree()
      expectTreeEqual(local, folder(local.title, restored.children), false)
    })
  })
})
