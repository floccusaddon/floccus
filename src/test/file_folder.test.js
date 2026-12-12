import Controller from '../lib/Controller'
import { Bookmark, Folder } from '../lib/Tree'
import { expect, expectTreeEqual } from './utils'
import { createFileSnapshotHarness } from './file-snapshot-harness'

function folder(title, children = []) {
  return new Folder({ title, children })
}

function bookmark(title, url) {
  return new Bookmark({ title, url })
}

function topFolder(tree, title) {
  return tree.children.find((child) => child instanceof Folder && child.title === title)
}

function folderAt(tree, path) {
  return path.split('/').filter(Boolean).reduce((folder, title) => folder && topFolder(folder, title), tree)
}

/**
 * `bookmark_file_folder`: a profile that owns only one folder of a shared
 * bookmarks file (a path, like Nextcloud's server folder), e.g. one folder
 * per device in a tabs file.
 */
describe('File backends syncing one folder of the file', function() {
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
    harness = await createFileSnapshotHarness({ labels: ['A', 'B', 'Viewer'] })
    await harness.clients.A.account.setData({ bookmark_file_folder: '/Device A', strategy: 'overwrite' })
    await harness.clients.B.account.setData({ bookmark_file_folder: '/Device B', strategy: 'overwrite' })
    await harness.clients.Viewer.account.setData({ strategy: 'slave' })
  })
  afterEach(async function() {
    if (harness) {
      await harness.dispose()
      harness = null
    }
  })

  it('keeps every device in its own folder and leaves the others alone', async function() {
    const { A, B } = harness.clients
    await A.createBookmark('a', 'http://a.example/')
    await B.createBookmark('b', 'http://b.example/')

    await harness.sync('A', 'B')

    const server = harness.serverTree()
    expectTreeEqual(server, folder('root', [
      folder('Device A', [bookmark('a', 'http://a.example/')]),
      folder('Device B', [bookmark('b', 'http://b.example/')]),
    ]), false, false)

    // A's local tree only ever sees its own folder
    expectTreeEqual(await A.localTree(), folder((await A.localTree()).title, [
      bookmark('a', 'http://a.example/'),
    ]), false)
  })

  it('pushes only into its own folder, even when it is pushing everything', async function() {
    const { A, B } = harness.clients
    const aId = await A.createBookmark('a', 'http://a.example/')
    await B.createBookmark('b', 'http://b.example/')
    await harness.sync('A', 'B')

    // B adds something after A's last sync; A then empties its own folder
    await B.createBookmark('b2', 'http://b2.example/')
    await harness.sync('B')
    await A.removeBookmark(aId)
    await harness.sync('A')

    const server = harness.serverTree()
    expect(topFolder(server, 'Device A').children).to.have.length(0)
    expectTreeEqual(topFolder(server, 'Device B'), folder('Device B', [
      bookmark('b', 'http://b.example/'),
      bookmark('b2', 'http://b2.example/'),
    ]), false)
  })

  it('lets a profile without a folder see all of them', async function() {
    const { A, B, Viewer } = harness.clients
    await A.createBookmark('a', 'http://a.example/')
    await B.createBookmark('b', 'http://b.example/')
    await harness.sync('A', 'B', 'Viewer')

    const local = await Viewer.localTree()
    expectTreeEqual(local, folder(local.title, [
      folder('Device A', [bookmark('a', 'http://a.example/')]),
      folder('Device B', [bookmark('b', 'http://b.example/')]),
    ]), false, false)
  })

  it('writes its folder into the file on the first sync, even if it stays empty', async function() {
    await harness.sync('A')
    const first = topFolder(harness.serverTree(), 'Device A')
    expect(first).to.not.be.undefined
    expect(first.children).to.have.length(0)

    await harness.sync('A')
    // Not allocated again by the second sync
    expect(String(topFolder(harness.serverTree(), 'Device A').id)).to.equal(String(first.id))
  })

  it('syncs a nested folder, creating the folders above it', async function() {
    const { A, B } = harness.clients
    await A.account.setData({ bookmark_file_folder: '/Devices/Laptop/Tabs' })
    await A.createBookmark('a', 'http://a.example/')
    await harness.sync('A')

    expectTreeEqual(harness.serverTree(), folder('root', [
      folder('Devices', [
        folder('Laptop', [
          folder('Tabs', [bookmark('a', 'http://a.example/')]),
        ]),
      ]),
    ]), false)

    // A second device next to it, with a sibling on every level
    await B.account.setData({ bookmark_file_folder: '/Devices/Phone/Tabs' })
    await B.createBookmark('b', 'http://b.example/')
    await harness.sync('B')
    expect(folderAt(harness.serverTree(), '/Devices').children.map((c) => c.title)).to.deep.equal(['Laptop', 'Phone'])
    expect(folderAt(harness.serverTree(), '/Devices/Phone/Tabs').children.map((c) => c.title)).to.deep.equal(['b'])
  })

  it('leaves everything beside the path alone, on every level', async function() {
    const { A, B } = harness.clients
    // B writes the whole file once, with siblings at every level of A's path
    await B.account.setData({ bookmark_file_folder: '' })
    const devicesId = await B.createFolder('Devices')
    await B.createBookmark('top', 'http://top.example/')
    await B.createBookmark('beside', 'http://beside.example/', devicesId)
    const laptopId = await B.createFolder('Laptop', devicesId)
    await B.createBookmark('in laptop', 'http://in-laptop.example/', laptopId)
    await harness.sync('B')

    await A.account.setData({ bookmark_file_folder: '/Devices/Laptop/Tabs' })
    await A.createBookmark('a', 'http://a.example/')
    await harness.sync('A')

    expectTreeEqual(harness.serverTree(), folder('root', [
      folder('Devices', [
        bookmark('beside', 'http://beside.example/'),
        folder('Laptop', [
          bookmark('in laptop', 'http://in-laptop.example/'),
          folder('Tabs', [bookmark('a', 'http://a.example/')]),
        ]),
      ]),
      bookmark('top', 'http://top.example/'),
    ]), false, false)
  })

  it('treats an empty path and a slash as the whole file', async function() {
    const { A } = harness.clients
    await A.account.setData({ bookmark_file_folder: '/' })
    await A.createBookmark('a', 'http://a.example/')
    await harness.sync('A')
    expectTreeEqual(harness.serverTree(), folder('root', [bookmark('a', 'http://a.example/')]), false)
  })

  it('gives new items ids that are unique in the whole file', async function() {
    const { A, B } = harness.clients
    await A.createBookmark('a', 'http://a.example/')
    await harness.sync('A')
    await B.createBookmark('b', 'http://b.example/')
    await harness.sync('B')
    await A.createBookmark('a2', 'http://a2.example/')
    await harness.sync('A')

    const ids = []
    const collect = (item) => {
      ids.push(String(item.id))
      if (item instanceof Folder) item.children.forEach(collect)
    }
    harness.serverTree().children.forEach(collect)
    expect(new Set(ids).size).to.equal(ids.length)
  })
})
