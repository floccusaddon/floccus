import { expect } from './utils'
import { completeUrl, extractSharedUrls } from '../lib/SharedUrls'

describe('extractSharedUrls', function() {
  it('returns a single shared URL unchanged', function() {
    expect(extractSharedUrls('https://example.com/foo?bar=baz')).to.deep.equal(['https://example.com/foo?bar=baz'])
  })

  it('finds a URL at the end of a shared text', function() {
    expect(extractSharedUrls('Look at this product https://example.com/item')).to.deep.equal(['https://example.com/item'])
  })

  it('splits several tabs shared from Firefox for Android', function() {
    const text = 'http://example1.com/\n\nhttp://example2.com\n\nhttp://example3.com/foo/index.html\n\nhttp://example4.com'
    expect(extractSharedUrls(text)).to.deep.equal([
      'http://example1.com/',
      'http://example2.com',
      'http://example3.com/foo/index.html',
      'http://example4.com',
    ])
  })

  it('drops duplicates and text between the URLs', function() {
    const text = 'Two pages:\nhttps://a.example/ and https://b.example/\nhttps://a.example/'
    expect(extractSharedUrls(text)).to.deep.equal(['https://a.example/', 'https://b.example/'])
  })

  it('returns nothing for an empty share', function() {
    expect(extractSharedUrls('')).to.deep.equal([])
    expect(extractSharedUrls(undefined)).to.deep.equal([])
  })
})

describe('completeUrl', function() {
  it('adds https:// to a bare host (#2450)', function() {
    expect(completeUrl('facebook.com')).to.equal('https://facebook.com')
    expect(completeUrl('  example.com/page?x=1#top ')).to.equal('https://example.com/page?x=1#top')
    expect(completeUrl('192.168.1.1')).to.equal('https://192.168.1.1')
  })

  it('reads a host with a port as a host, not as a scheme', function() {
    expect(completeUrl('localhost:8080')).to.equal('https://localhost:8080')
    expect(completeUrl('example.com:8080/foo')).to.equal('https://example.com:8080/foo')
    expect(completeUrl('[::1]:3000')).to.equal('https://[::1]:3000')
  })

  it('leaves URLs with a scheme alone', function() {
    expect(completeUrl('http://example.com')).to.equal('http://example.com')
    expect(completeUrl('file:///home/me/notes.txt')).to.equal('file:///home/me/notes.txt')
    expect(completeUrl('mailto:me@example.com')).to.equal('mailto:me@example.com')
    expect(completeUrl('about:blank')).to.equal('about:blank')
    expect(completeUrl('magnet:?xt=urn:btih:abc')).to.equal('magnet:?xt=urn:btih:abc')
    expect(completeUrl('ext+container:name=Work&url=https://example.com')).to.equal('ext+container:name=Work&url=https://example.com')
  })

  it('keeps bookmarklets, spaces included', function() {
    expect(completeUrl('javascript:alert(1); void 0')).to.equal('javascript:alert(1); void 0')
  })

  it('rejects what is not a URL', function() {
    expect(completeUrl('')).to.equal(null)
    expect(completeUrl('   ')).to.equal(null)
    expect(completeUrl(undefined)).to.equal(null)
    expect(completeUrl('facebook')).to.equal(null)
    expect(completeUrl('some text')).to.equal(null)
    expect(completeUrl('foo bar.com')).to.equal(null)
    expect(completeUrl('me@example.com')).to.equal(null)
  })
})
