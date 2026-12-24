import { expect, getEnv, stringifyAccountData } from './utils'
import S3Adapter from '../lib/adapters/S3'
import WebDavAdapter from '../lib/adapters/WebDav'
import { Bookmark, ItemLocation } from '../lib/Tree'
import { backupName, selectBackupsToKeep } from '../lib/FileBackups'

const DAY = 24 * 60 * 60 * 1000

/**
 * Backups of the bookmarks file (FileBackups) against the real servers of the
 * selenium workflow: MinIO for S3, Nextcloud for WebDAV. The adapters are
 * driven directly, as in s3.test.js.
 */
describe('File backups on servers', function() {
  const { ACCOUNTS } = getEnv()
  ACCOUNTS.filter((data) => data.type === 's3' || data.type === 'webdav').forEach((ACCOUNT_DATA) => {
    describe(`${stringifyAccountData(ACCOUNT_DATA)} test file backups`, function() {
      this.timeout(120000)
      let data

      const newAdapter = () => data.type === 's3' ? new S3Adapter(data) : new WebDavAdapter(data)

      const titlesOf = async(adapter) => (await adapter.getBookmarksTree()).children.map((child) => child.title)

      /** One "sync" that adds a bookmark */
      const write = async(title) => {
        const adapter = newAdapter()
        await adapter.onSyncStart()
        const root = await adapter.getBookmarksTree()
        await adapter.createBookmark(new Bookmark({
          title,
          url: 'http://example.org/' + title,
          parentId: root.id,
          location: ItemLocation.SERVER,
        }))
        await adapter.onSyncComplete()
      }

      const read = async() => {
        const adapter = newAdapter()
        await adapter.onSyncStart(false)
        const titles = await titlesOf(adapter)
        await adapter.onSyncComplete(false)
        return titles
      }

      /** Whether a file of the backup folder that floccus doesn't list is still there */
      const foreignFileExists = async(name) => {
        const adapter = newAdapter()
        if (data.type === 's3') {
          return (await adapter.request('GET', adapter.getBackupPrefix() + name)).status === 200
        }
        return (await adapter.downloadFile(adapter.getBackupFolderURL() + encodeURIComponent(name))).status === 200
      }

      beforeEach(function() {
        const random = String(Math.random()).substring(2)
        data = {
          ...ACCOUNT_DATA,
          backups: true,
          // Not in a folder: a WebDAV PUT into a missing collection fails
          bookmark_file: `backups-${random}书签.${ACCOUNT_DATA.bookmark_file_type}`,
        }
      })

      afterEach(async function() {
        const adapter = newAdapter()
        const store = adapter.getBackupStore()
        for (const backup of await store.list()) {
          await store.remove(backup.id)
        }
        if (data.type === 's3') {
          await adapter.request('DELETE', adapter.getBackupPrefix() + 'notes.txt')
          await adapter.request('DELETE', adapter.getLockKey())
          await adapter.request('DELETE', adapter.getBookmarkKey())
        } else {
          await adapter.deleteFile(adapter.getBackupFolderURL())
          await adapter.deleteFile(adapter.getBookmarkLockURL())
          await adapter.deleteFile(adapter.getBookmarkURL())
        }
      })

      it('backs up the file before overwriting it, once a day, and restores it', async function() {
        await write('a')
        expect(await newAdapter().listBackups()).to.have.length(0)

        await write('b')
        const backups = await newAdapter().listBackups()
        expect(backups).to.have.length(1)
        expect(backups[0].name).to.contain('书签')

        await write('c')
        expect(await newAdapter().listBackups()).to.have.length(1)
        expect(await read()).to.deep.equal(['a', 'b', 'c'])

        const adapter = newAdapter()
        await adapter.onSyncStart()
        await adapter.restoreBackup(backups[0].id)
        await adapter.onSyncComplete()
        expect(await read()).to.deep.equal(['a'])

        // The file it replaced was backed up first
        const after = await newAdapter().listBackups()
        expect(after).to.have.length(2)
        const undo = after.find((backup) => backup.id !== backups[0].id)
        const undoing = newAdapter()
        await undoing.onSyncStart()
        await undoing.restoreBackup(undo.id)
        await undoing.onSyncComplete()
        expect(await read()).to.deep.equal(['a', 'b', 'c'])
      })

      it('prunes old backups and leaves other files alone', async function() {
        await write('a')
        const store = newAdapter().getBackupStore()
        const now = Date.now()
        for (let i = 1; i <= 30; i++) {
          await store.put(backupName(data.bookmark_file, now - i * DAY), 'old ' + i)
        }
        await store.put('notes.txt', 'mine')

        await write('b')
        const backups = await newAdapter().listBackups()
        expect(backups.length).to.be.below(31)
        expect(backups[0].date).to.be.above(now - DAY)
        expect(selectBackupsToKeep(backups).size).to.equal(backups.length)
        expect(await foreignFileExists('notes.txt')).to.equal(true)
      })
    })
  })
})
