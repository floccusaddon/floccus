import { expect } from './utils'
import CachingAdapter from '../lib/adapters/Caching'
import Crypto from '../lib/Crypto'
import { Folder } from '../lib/Tree'
import {
  backupFolderName,
  backupName,
  isBackupDue,
  isoWeek,
  parseBackupName,
  runBackup,
  selectBackupsToKeep,
} from '../lib/FileBackups'
import { parseBookmarksFile } from '../lib/serializers/BookmarksFile'
import WebDavAdapter from '../lib/adapters/WebDav'
import S3Adapter from '../lib/adapters/S3'

const DAY = 24 * 60 * 60 * 1000

/** An in-memory IBackupStore that names its entries the way a backend would */
function memoryStore(file = 'bookmarks.xbel', entries = {}) {
  const files = new Map(Object.entries(entries))
  return {
    files,
    async list() {
      return [...files.entries()]
        .map(([name, content]) => ({ id: name, name, date: parseBackupName(file, name), size: content.length }))
        .filter((backup) => backup.date !== null)
    },
    async put(name, content) {
      files.set(name, content)
    },
    async get(id) {
      return files.get(id)
    },
    async remove(id) {
      files.delete(id)
    },
  }
}

const XBEL = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xbel PUBLIC "+//IDN python.org//DTD XML Bookmark Exchange Language 1.0//EN//XML" "http://pyxml.sourceforge.net/topics/dtds/xbel.dtd">
<xbel version="1.0">
<!--- highestId :7: for Floccus bookmark sync browser extension -->
<folder id="3"><title>Work</title><bookmark href="https://example.org/" id="5"><title>Example</title></bookmark></folder>
</xbel>`

const HTML = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
<DT><A HREF="https://example.org/" id="4">Example</A>
</DL><p>`

class FileAdapter extends CachingAdapter {
  constructor(data) {
    super(data)
    this.server = { type: 'webdav', url: 'https://example.org/dav', bookmark_file: 'bookmarks.xbel', passphrase: 'secret', ...data }
  }

  read(text) {
    return this.readBackup(text)
  }
}

async function encrypt(text, passphrase = 'secret') {
  const salt = Crypto.bufferToHexstr(Crypto.getRandomBytes(64))
  return JSON.stringify({ ciphertext: await Crypto.encryptAES(passphrase, text, salt), salt })
}

async function errorOf(promise) {
  try {
    await promise
  } catch (e) {
    return e
  }
  return null
}

describe('File backups', function() {
  this.timeout(20000)

  describe('names', function() {
    it('names a backup after the file and the UTC time', function() {
      const date = Date.UTC(2026, 11, 23, 10, 15, 0)
      expect(backupName('bookmarks.xbel', date)).to.equal('bookmarks-20261223T101500Z.xbel')
      expect(backupName('floccus/bookmarks.html', date)).to.equal('bookmarks-20261223T101500Z.html')
      expect(backupName('bookmarks', date)).to.equal('bookmarks-20261223T101500Z')
      expect(parseBackupName('bookmarks.xbel', 'bookmarks-20261223T101500Z.xbel')).to.equal(date)
      expect(parseBackupName('floccus/bookmarks.xbel', 'bookmarks-20261223T101500Z.xbel')).to.equal(date)
    })

    it('puts the backups into a folder that is not named like the file', function() {
      expect(backupFolderName('bookmarks.xbel')).to.equal('bookmarks.xbel.backups')
      expect(backupFolderName('floccus/bookmarks.xbel')).to.equal('bookmarks.xbel.backups')
    })

    it('takes no file for a backup that floccus did not write', function() {
      expect(parseBackupName('bookmarks.xbel', 'bookmarks.xbel')).to.equal(null)
      expect(parseBackupName('bookmarks.xbel', 'notes.txt')).to.equal(null)
      expect(parseBackupName('bookmarks.xbel', 'bookmarks-20261223T101500Z.html')).to.equal(null)
      expect(parseBackupName('bookmarks.xbel', 'other-20261223T101500Z.xbel')).to.equal(null)
      expect(parseBackupName('bookmarks.xbel', 'bookmarks-20261223T101500Z.xbel.tmp')).to.equal(null)
    })
  })

  describe('schedule', function() {
    it('is due once per UTC day', function() {
      const morning = Date.UTC(2026, 11, 23, 0, 0, 1)
      expect(isBackupDue(null, morning)).to.equal(true)
      expect(isBackupDue(undefined, morning)).to.equal(true)
      expect(isBackupDue(morning, Date.UTC(2026, 11, 23, 23, 59, 59))).to.equal(false)
      expect(isBackupDue(Date.UTC(2026, 11, 22, 23, 59, 59), morning)).to.equal(true)
    })

    it('counts ISO weeks across the turn of the year', function() {
      expect(isoWeek(Date.UTC(2026, 11, 28))).to.equal('2026-W53')
      expect(isoWeek(Date.UTC(2027, 0, 3))).to.equal('2026-W53')
      expect(isoWeek(Date.UTC(2027, 0, 4))).to.equal('2027-W01')
      expect(isoWeek(Date.UTC(2024, 11, 30))).to.equal('2025-W01')
    })

    it('keeps 7 daily, 4 weekly and 12 monthly backups after a year of daily backups', async function() {
      const store = memoryStore()
      let now = Date.UTC(2026, 0, 1, 12)
      for (let i = 0; i < 400; i++) {
        await runBackup(store, 'bookmarks.xbel', 'day ' + i, { now })
        now += DAY
      }
      const dates = (await store.list()).map((backup) => backup.date).sort((a, b) => b - a)
      const last = now - DAY
      // The last seven days
      for (let i = 0; i < 7; i++) {
        expect(dates).to.include(last - i * DAY)
      }
      // At most 7 + 4 + 12 (the tiers overlap at the newest end)
      expect(dates.length).to.be.at.most(23)
      expect(dates.length).to.be.at.least(18)
      // A year back, but not much further
      expect(dates[dates.length - 1]).to.be.at.most(last - 300 * DAY)
      expect(dates[dates.length - 1]).to.be.at.least(last - 366 * DAY)
    })

    it('keeps the newest backup of a period', function() {
      const day = Date.UTC(2026, 11, 23)
      const backups = [
        { date: day + 1000 },
        { date: day + 2000 },
        { date: day - DAY },
      ]
      const keep = selectBackupsToKeep(backups, { daily: 1, weekly: 0, monthly: 0 })
      expect([...keep]).to.deep.equal([backups[1]])
    })
  })

  describe('runBackup', function() {
    it('backs up once a day and keeps the others', async function() {
      const store = memoryStore()
      const now = Date.UTC(2026, 11, 23, 10)
      const first = await runBackup(store, 'bookmarks.xbel', 'one', { now })
      expect(first.created).to.equal(true)
      const second = await runBackup(store, 'bookmarks.xbel', 'two', { now: now + 1000 })
      expect(second.created).to.equal(false)
      expect([...store.files.values()]).to.deep.equal(['one'])
    })

    it('does not list the backups again on a day it saw one', async function() {
      const store = memoryStore()
      store.list = () => { throw new Error('listed') }
      const now = Date.UTC(2026, 11, 23, 10)
      const result = await runBackup(store, 'bookmarks.xbel', 'one', { now, lastBackupAt: now - 1000 })
      expect(result).to.deep.equal({ created: false, latest: now - 1000 })
    })

    it('backs up again on a restore', async function() {
      const store = memoryStore()
      const now = Date.UTC(2026, 11, 23, 10)
      await runBackup(store, 'bookmarks.xbel', 'one', { now })
      const result = await runBackup(store, 'bookmarks.xbel', 'two', { now: now + 60000, force: true, lastBackupAt: now })
      expect(result.created).to.equal(true)
      expect(store.files.size).to.equal(2)
      // Within the same second, too
      await runBackup(store, 'bookmarks.xbel', 'three', { now: now + 60000, force: true })
      expect([...store.files.values()]).to.deep.equal(['one', 'two', 'three'])
    })

    it('never removes a file it did not write', async function() {
      const store = memoryStore('bookmarks.xbel', {
        'notes.txt': 'mine',
        'bookmarks-20200101T000000Z.xbel.tmp': 'also mine',
      })
      let now = Date.UTC(2026, 0, 1)
      for (let i = 0; i < 100; i++) {
        await runBackup(store, 'bookmarks.xbel', 'day ' + i, { now })
        now += DAY
      }
      expect(store.files.get('notes.txt')).to.equal('mine')
      expect(store.files.get('bookmarks-20200101T000000Z.xbel.tmp')).to.equal('also mine')
    })

    it('carries on when an old backup cannot be removed', async function() {
      const store = memoryStore()
      let now = Date.UTC(2026, 0, 1)
      for (let i = 0; i < 10; i++) {
        await runBackup(store, 'bookmarks.xbel', 'day ' + i, { now })
        now += DAY
      }
      const before = store.files.size
      expect(before).to.be.below(10)
      store.remove = async() => { throw new Error('nope') }
      const result = await runBackup(store, 'bookmarks.xbel', 'day 10', { now })
      expect(result.created).to.equal(true)
      expect(store.files.size).to.equal(before + 1)
    })
  })

  describe('listing responses', function() {
    it('reads the members of a WebDAV collection', function() {
      const xml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">
 <d:response><d:href>/remote.php/dav/files/u/bookmarks.xbel.backups/</d:href>
  <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
 <d:response><d:href>/remote.php/dav/files/u/bookmarks.xbel.backups/bookmarks-20261223T101500Z.xbel</d:href>
  <d:propstat><d:prop><d:getcontentlength>1234</d:getcontentlength><d:resourcetype/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
 <d:response><d:href>/remote.php/dav/files/u/bookmarks.xbel.backups/my%20notes%20&amp;%20more.txt</d:href>
  <d:propstat><d:prop><d:getcontentlength>5</d:getcontentlength></d:prop></d:propstat><d:responsedescription>fine</d:responsedescription></d:response>
 <d:response><d:href>/remote.php/dav/files/u/bookmarks.xbel.backups/sub</d:href>
  <d:propstat><d:prop><d:resourcetype><d:collection /></d:resourcetype></d:prop></d:propstat></d:response>
</d:multistatus>`
      expect(WebDavAdapter.parseMultistatus(xml)).to.deep.equal([
        { name: 'bookmarks-20261223T101500Z.xbel', size: 1234 },
        { name: 'my notes & more.txt', size: 5 },
      ])
      // Servers that use the default namespace
      expect(WebDavAdapter.parseMultistatus(
        '<multistatus xmlns="DAV:"><response><href>http://dav.example/b/bookmarks-20261223T101500Z.xbel</href><propstat><prop><getcontentlength>7</getcontentlength></prop></propstat></response></multistatus>'
      )).to.deep.equal([{ name: 'bookmarks-20261223T101500Z.xbel', size: 7 }])
    })

    it('reads the objects of an S3 listing', function() {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Name>floccus-test</Name><Prefix>bookmarks.xbel.backups/</Prefix><KeyCount>2</KeyCount><IsTruncated>false</IsTruncated>
  <Contents><Key>bookmarks.xbel.backups/bookmarks-20261223T101500Z.xbel</Key><LastModified>2026-12-23T10:15:00.000Z</LastModified><Size>1234</Size></Contents>
  <Contents><Key>bookmarks.xbel.backups/a &amp; b.txt</Key><Size>5</Size></Contents>
</ListBucketResult>`
      expect(S3Adapter.parseListObjects(xml)).to.deep.equal([
        { key: 'bookmarks.xbel.backups/bookmarks-20261223T101500Z.xbel', size: 1234 },
        { key: 'bookmarks.xbel.backups/a & b.txt', size: 5 },
      ])
      expect(S3Adapter.parseListObjects('<ListBucketResult><KeyCount>0</KeyCount></ListBucketResult>')).to.deep.equal([])
    })
  })

  describe('reading a backup', function() {
    it('reads XBEL and HTML files', function() {
      const xbel = parseBookmarksFile(XBEL)
      expect(xbel.highestId).to.equal(7)
      expect(xbel.tree.children[0]).to.be.instanceOf(Folder)
      expect(xbel.tree.children[0].title).to.equal('Work')
      const html = parseBookmarksFile(HTML)
      expect(html.highestId).to.be.at.least(4)
      expect(html.tree.children[0].url).to.equal('https://example.org/')
    })

    it('decrypts an encrypted backup with the passphrase of the profile', async function() {
      const { tree } = await new FileAdapter().read(await encrypt(XBEL))
      expect(tree.children[0].title).to.equal('Work')
    })

    it('decrypts the legacy format where the adapter had it', async function() {
      class LegacyAdapter extends FileAdapter {
        getLegacySalt() {
          return 'bookmarks.xbel'
        }
      }
      const legacy = await Crypto.encryptAES('secret', XBEL, 'bookmarks.xbel')
      const { tree } = await new LegacyAdapter().read(legacy)
      expect(tree.children[0].title).to.equal('Work')
    })

    it('refuses a backup encrypted with another passphrase', async function() {
      const error = await errorOf(new FileAdapter().read(await encrypt(XBEL, 'other')))
      expect(error && error.code).to.equal(63)
    })

    it('refuses an encrypted backup in a profile without a passphrase', async function() {
      const error = await errorOf(new FileAdapter({ passphrase: '' }).read(await encrypt(XBEL)))
      expect(error && error.code).to.equal(63)
    })

    it('takes a plaintext backup from before the file was encrypted', async function() {
      const { tree } = await new FileAdapter().read(XBEL)
      expect(tree.children[0].title).to.equal('Work')
    })

    it('refuses a plaintext backup once the profile has seen its file encrypted', async function() {
      const identity = new FileAdapter().getFileIdentity()
      const adapter = new FileAdapter({ e2eeFile: identity })
      const error = await errorOf(adapter.read(XBEL))
      expect(error && error.code).to.equal(65)
      // ...and leaves what the run found out about its own file alone
      expect(adapter.mustWriteFile()).to.equal(false)
    })
  })
})
