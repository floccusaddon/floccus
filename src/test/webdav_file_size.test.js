import { expect } from './utils'
import WebDavAdapter from '../lib/adapters/WebDav'
import {
  CancelledSyncError,
  HttpError,
  NetworkError,
} from '../errors/Error'

describe('WebDAV remote file size', function() {
  let adapter

  beforeEach(function() {
    adapter = new WebDavAdapter(WebDavAdapter.getDefaultValues())
  })

  it('returns the size the server reports', async function() {
    adapter.getFileSize = async() => 1234
    expect(await adapter.getRemoteFileSizeOrNull('https://example.org/bookmarks.xbel')).to.equal(1234)
  })

  it('passes on a network error instead of reporting an unknown size', async function() {
    adapter.getFileSize = async() => {
      throw new NetworkError()
    }
    await expect(adapter.getRemoteFileSizeOrNull('https://example.org/bookmarks.xbel')).to.be.rejectedWith(NetworkError)
  })

  it('passes on a cancelled sync', async function() {
    adapter.getFileSize = async() => {
      throw new CancelledSyncError()
    }
    await expect(adapter.getRemoteFileSizeOrNull('https://example.org/bookmarks.xbel')).to.be.rejectedWith(CancelledSyncError)
  })

  it('still reports an unknown size when the server cannot tell', async function() {
    adapter.getFileSize = async() => {
      throw new HttpError(405, 'PROPFIND')
    }
    expect(await adapter.getRemoteFileSizeOrNull('https://example.org/bookmarks.xbel')).to.equal(null)
  })
})
