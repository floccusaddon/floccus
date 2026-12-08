import { expect } from './utils'
import S3Adapter from '../lib/adapters/S3'
import { Bookmark, ItemLocation } from '../lib/Tree'

const BASE_ACCOUNT = {
  type: 's3',
  url: 'https://example.r2.cloudflarestorage.com',
  region: 'auto',
  bucket: 'bookmarks',
  username: 'access-key',
  password: 'secret-key',
  bookmark_file: 'bookmarks.xbel',
  bookmark_file_type: 'xbel',
}

const EMPTY_XBEL = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xbel PUBLIC "+//IDN python.org//DTD XML Bookmark Exchange Language 1.0//EN//XML" "http://pyxml.sourceforge.net/topics/dtds/xbel.dtd">
<xbel version="1.0">
<!--- highestId :0: for Floccus bookmark sync browser extension -->
</xbel>`

describe('S3Adapter ETag normalization', function() {
  it('strips weak ETag prefix and preserves strong ETags', function() {
    expect(S3Adapter.normalizeEtag('W/"3cdb5f7fd030e9f3de5bdba714d41878"'))
      .to.equal('"3cdb5f7fd030e9f3de5bdba714d41878"')
    expect(S3Adapter.normalizeEtag('"3cdb5f7fd030e9f3de5bdba714d41878"'))
      .to.equal('"3cdb5f7fd030e9f3de5bdba714d41878"')
    expect(S3Adapter.normalizeEtag(undefined)).to.equal(null)
    expect(S3Adapter.normalizeEtag(null)).to.equal(null)
    expect(S3Adapter.normalizeEtag('')).to.equal(null)
  })

  it('sends a strong If-Match ETag when GET returned a weak ETag', async function() {
    const adapter = new S3Adapter(BASE_ACCOUNT)
    const calls = []
    adapter.request = async(method, key, opts = {}) => {
      calls.push({ method, key, opts })
      if (method === 'GET' && key === 'bookmarks.xbel') {
        return {
          status: 200,
          data: EMPTY_XBEL,
          headers: { etag: 'W/"abc123"' },
        }
      }
      if (method === 'PUT' && key === 'bookmarks.xbel') {
        return {
          status: 200,
          data: '',
          headers: { etag: 'W/"def456"' },
        }
      }
      throw new Error(`Unexpected request: ${method} ${key}`)
    }

    await adapter.pullFromServer()
    const root = await adapter.getBookmarksTree()
    await adapter.createBookmark(new Bookmark({
      title: 'Example',
      url: 'https://example.com/',
      parentId: root.id,
      location: ItemLocation.SERVER,
    }))
    const rev = await adapter.onSyncCommit()

    const putCall = calls.find((c) => c.method === 'PUT' && c.key === 'bookmarks.xbel')
    expect(putCall.opts.conditions).to.deep.equal({ ifMatch: '"abc123"' })
    expect(rev).to.equal('"def456"')
  })

  it('strips weak ETag prefix when taking over a stale lock', async function() {
    const adapter = new S3Adapter(BASE_ACCOUNT)
    const calls = []
    adapter.request = async(method, key, opts = {}) => {
      calls.push({ method, key, opts })
      if (method === 'GET' && key === 'bookmarks.xbel.lock') {
        return {
          status: 200,
          data: 'I am a lock file',
          headers: {
            'last-modified': 'Thu, 01 Jan 1970 00:00:00 GMT',
            etag: 'W/"lock1"',
          },
        }
      }
      if (method === 'PUT' && key === 'bookmarks.xbel.lock') {
        return { status: 200, data: '', headers: { etag: '"lock2"' } }
      }
      throw new Error(`Unexpected request: ${method} ${key}`)
    }

    await adapter.obtainLock()

    const putCall = calls.find((c) => c.method === 'PUT' && c.key === 'bookmarks.xbel.lock')
    expect(putCall.opts.conditions).to.deep.equal({ ifMatch: '"lock1"' })
  })
})
