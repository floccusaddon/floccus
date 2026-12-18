import { createTestLocalRoot, expect } from './utils'
import Account from '../lib/Account'
import CachingAdapter from '../lib/adapters/Caching'
import Crypto from '../lib/Crypto'

const XML = '<?xml version="1.0" encoding="UTF-8"?>\n<xbel version="1.0"></xbel>'
const isXml = (text) => text.includes('<?xml version="1.0" encoding="UTF-8"?>')

class FileAdapter extends CachingAdapter {
  constructor(data) {
    super(data)
    this.server = { type: 'webdav', url: 'https://example.org/dav', bookmark_file: 'bookmarks.xbel', passphrase: 'secret', ...data }
  }

  read(text, legacySalt = 'bookmarks.xbel') {
    return this.decryptFile(text, legacySalt, isXml)
  }

  needsWrite() {
    return this.mustWriteFile()
  }

  written() {
    this.onFileWritten()
  }
}

async function encrypt(text, passphrase = 'secret') {
  const salt = Crypto.bufferToHexstr(Crypto.getRandomBytes(64))
  return JSON.stringify({ ciphertext: await Crypto.encryptAES(passphrase, text, salt), salt })
}

describe('E2EE plaintext downgrade', function() {
  this.timeout(20000)

  it('decrypts an encrypted file and confirms it', async function() {
    const adapter = new FileAdapter()
    expect(await adapter.read(await encrypt(XML))).to.equal(XML)
    expect(adapter.getConfirmedEncryptedFile()).to.equal(adapter.getFileIdentity())
    expect(adapter.needsWrite()).to.equal(false)
  })

  it('decrypts the legacy format salted with the file name', async function() {
    const adapter = new FileAdapter()
    const legacy = await Crypto.encryptAES('secret', XML, 'bookmarks.xbel')
    expect(await adapter.read(legacy)).to.equal(XML)
  })

  it('migrates a plaintext file the profile has never seen encrypted', async function() {
    const adapter = new FileAdapter()
    expect(await adapter.read(XML)).to.equal(XML)
    // Not confirmed before the file was written encrypted
    expect(adapter.getConfirmedEncryptedFile()).to.equal(null)
    expect(adapter.needsWrite()).to.equal(true)
    adapter.written()
    expect(adapter.needsWrite()).to.equal(false)
    expect(adapter.getConfirmedEncryptedFile()).to.equal(adapter.getFileIdentity())
  })

  it('refuses a plaintext file once the profile has seen it encrypted', async function() {
    const identity = new FileAdapter().getFileIdentity()
    const adapter = new FileAdapter({ e2eeFile: identity })
    let error
    try {
      await adapter.read(XML)
    } catch (e) {
      error = e
    }
    expect(error && error.code).to.equal(62)
    expect(adapter.needsWrite()).to.equal(false)
  })

  it('still migrates a different file of the same profile', async function() {
    const identity = new FileAdapter().getFileIdentity()
    const adapter = new FileAdapter({ e2eeFile: identity, bookmark_file: 'other.xbel' })
    expect(await adapter.read(XML)).to.equal(XML)
  })

  it('rejects a file encrypted with another passphrase', async function() {
    const adapter = new FileAdapter()
    let error
    try {
      await adapter.read(await encrypt(XML, 'other'))
    } catch (e) {
      error = e
    }
    expect(error && error.code).to.equal(30)
  })

  // The adapter outlives a sync, so what an earlier run found out about the
  // file must not carry over to the next read
  it('forgets an earlier confirmation when the file is read in plaintext again', async function() {
    const adapter = new FileAdapter()
    await adapter.read(await encrypt(XML))
    expect(adapter.getConfirmedEncryptedFile()).to.equal(adapter.getFileIdentity())
    // The user removed the passphrase, the file was written in plaintext, and
    // the passphrase was set again (which clears e2eeFile)
    expect(await adapter.read(XML)).to.equal(XML)
    expect(adapter.getConfirmedEncryptedFile()).to.equal(null)
    expect(adapter.needsWrite()).to.equal(true)
  })

  it('forgets an earlier confirmation when there is no file', async function() {
    const adapter = new FileAdapter()
    await adapter.read(await encrypt(XML))
    adapter.resetCache()
    expect(adapter.getConfirmedEncryptedFile()).to.equal(null)
  })

  it('forgets a pending migration when the file is read encrypted', async function() {
    const adapter = new FileAdapter()
    await adapter.read(XML)
    expect(adapter.needsWrite()).to.equal(true)
    // The write failed, and another device encrypted the file meanwhile
    await adapter.read(await encrypt(XML))
    expect(adapter.needsWrite()).to.equal(false)
  })

  it('stops forcing a write once the file is written without a passphrase', async function() {
    const adapter = new FileAdapter()
    await adapter.read(XML)
    adapter.setData({ ...adapter.getData(), passphrase: '' })
    adapter.written()
    expect(adapter.needsWrite()).to.equal(false)
    expect(adapter.getConfirmedEncryptedFile()).to.equal(null)
  })

  it('rejects garbage', async function() {
    const adapter = new FileAdapter()
    let error
    try {
      await adapter.read('not a bookmarks file', null)
    } catch (e) {
      error = e
    }
    expect(error && error.code).to.equal(30)
  })
})

describe('E2EE plaintext downgrade: account data', function() {
  this.timeout(20000)

  const cases = [
    // WebDAV and S3 keep the login in `password`, the passphrase in `passphrase`
    { type: 'webdav', data: { url: 'https://example.org/dav', bookmark_file: 'b.xbel', username: 'u', password: 'login', passphrase: 'secret' }, passphraseKey: 'passphrase', otherKey: 'password' },
    // Dropbox and Google Drive keep the passphrase in `password`
    { type: 'dropbox', data: { bookmark_file: 'b.xbel', password: 'secret' }, passphraseKey: 'password', otherKey: 'username' },
  ]

  cases.forEach(({ type, data, passphraseKey, otherKey }) => {
    describe(type, function() {
      let account
      beforeEach(async function() {
        account = await Account.create({ type, ...data, ...(await createTestLocalRoot()) })
        await account.setData({ e2eeFile: 'the file' })
      })
      afterEach(async function() {
        if (account) await account.delete()
      })

      it('keeps e2eeFile when something other than the passphrase changes', async function() {
        await account.setData({ [otherKey]: 'changed', lastSync: 1 })
        expect(account.getData().e2eeFile).to.equal('the file')
      })

      it('clears e2eeFile when the passphrase changes', async function() {
        await account.setData({ [passphraseKey]: 'another secret' })
        expect(account.getData().e2eeFile).to.equal(null)
      })

      it('clears e2eeFile when the passphrase is removed', async function() {
        await account.setData({ [passphraseKey]: '' })
        expect(account.getData().e2eeFile).to.equal(null)
      })
    })
  })
})
