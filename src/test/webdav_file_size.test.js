import { expect } from './utils'
import WebDavAdapter from '../lib/adapters/WebDav'
import { AuthenticationError, HttpError, NetworkError } from '../errors/Error'

describe('WebDav file size errors', function() {
  function adapterThrowing(error) {
    const adapter = new WebDavAdapter(WebDavAdapter.getDefaultValues())
    adapter.getFileSize = async function() {
      throw error
    }
    return adapter
  }

  it('propagates transient network errors so automatic sync retries', async function() {
    const adapter = adapterThrowing(new NetworkError())
    let error = null
    try {
      await adapter.getRemoteFileSizeOrNull('https://example.org/bookmarks.xbel')
    } catch (e) {
      error = e
    }
    expect(error).to.be.instanceOf(NetworkError)
  })

  it('propagates transient HTTP errors so automatic sync retries', async function() {
    const adapter = adapterThrowing(new HttpError(503, 'PROPFIND'))
    let error = null
    try {
      await adapter.getRemoteFileSizeOrNull('https://example.org/bookmarks.xbel')
    } catch (e) {
      error = e
    }
    expect(error).to.be.instanceOf(HttpError)
  })

  it('still returns null for permanent errors', async function() {
    const adapter = adapterThrowing(new AuthenticationError())
    expect(await adapter.getRemoteFileSizeOrNull('https://example.org/bookmarks.xbel')).to.equal(null)
  })
})
