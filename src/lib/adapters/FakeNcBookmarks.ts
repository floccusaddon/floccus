import CachingAdapter from './Caching'
import { Bookmark, Folder, normalizeTags, TItemLocation } from '../Tree'
import { UnknownBookmarkUpdateError, UnknownCreateTargetError } from '../../errors/Error'

/**
 * A stand-in for nextcloud-bookmarks, with its data model:
 *
 * - One bookmark per url. The same bookmark may sit in several folders, and
 *   floccus sees one item per folder, `<upstreamId>;<folderId>`.
 * - Creating a bookmark whose url exists already puts the existing bookmark
 *   into the folder as well, keeping its title and adding the new item's tags
 *   to its own.
 * - The url, title and tags belong to the bookmark, so changing them on one
 *   item changes them in every folder the bookmark is in. A move takes the
 *   bookmark out of the one folder only.
 * - Removing an item takes the bookmark out of that one folder only.
 *
 * Everything is kept in `bookmarksCache` (the upstream id is the first part
 * of an item's id), because the two-client tests share that one tree between
 * two adapters.
 */
export default class FakeNcBookmarksAdapter extends CachingAdapter {
  constructor(server) {
    super(server)
    this.server = server
  }

  static getDefaultValues() {
    return {
      type: 'fake-nc-bookmarks',
    }
  }

  setData(data) {
    this.server = data
  }

  getData() {
    return JSON.parse(JSON.stringify(this.server))
  }

  getLabel() {
    return 'Fake Nextcloud Bookmarks account (floccus)'
  }

  /**
   * This adapter stands in for nextcloud-bookmarks, where every action hits the
   * server as its own request: an interrupted sync leaves partial state behind
   * and the next one has to resume from a continuation. CachingAdapter, which we
   * inherit the tree handling from, is atomic instead -- so say so explicitly.
   */
  isAtomic(): boolean {
    return false
  }

  private static upstreamIdOf(id: string | number): string {
    return String(id).split(';')[0]
  }

  private allBookmarks(): Bookmark<TItemLocation>[] {
    if (!this.bookmarksCache.index) {
      this.bookmarksCache.createIndex()
    }
    return Object.values(this.bookmarksCache.index.bookmark) as Bookmark<TItemLocation>[]
  }

  /**
   * The items of one bookmark, one per folder it sits in
   */
  private placementsOf(upstreamId: string): Bookmark<TItemLocation>[] {
    return this.allBookmarks().filter((item) =>
      FakeNcBookmarksAdapter.upstreamIdOf(item.id) === upstreamId)
  }

  private findByUrl(url: string): Bookmark<TItemLocation> | undefined {
    return this.allBookmarks().find((item) => item.url === url)
  }

  private addPlacement(
    folder: Folder<TItemLocation>,
    upstreamId: string,
    like: Bookmark<TItemLocation>
  ): Bookmark<TItemLocation> {
    const id = upstreamId + ';' + folder.id
    const existing = folder.children.find((item) =>
      item.type === 'bookmark' && String(item.id) === id) as Bookmark<TItemLocation> | undefined
    if (existing) {
      return existing
    }
    const placement = new Bookmark({
      id,
      parentId: folder.id,
      url: like.url,
      title: like.title,
      tags: like.tags ? like.tags.slice() : like.tags,
      location: this.location,
    })
    folder.children.push(placement)
    this.bookmarksCache.updateIndex(placement)
    this.invalidateHashes(folder.id)
    return placement
  }

  private removePlacement(placement: Bookmark<TItemLocation>): void {
    const folder = this.bookmarksCache.findFolder(placement.parentId)
    if (!folder) {
      return
    }
    folder.children.splice(folder.children.indexOf(placement), 1)
    this.bookmarksCache.removeFromIndex(placement)
    this.invalidateHashes(folder.id)
  }

  /**
   * Set the bookmark's own data on all of its items. Tags that are
   * `undefined` are unknown to the caller and left alone, as in
   * CachingAdapter#updateBookmark.
   */
  private applyToPlacements(
    placements: Bookmark<TItemLocation>[],
    data: { url?: string, title?: string, tags?: string[] }
  ): void {
    placements.forEach((placement) => {
      if (typeof data.url !== 'undefined') placement.url = data.url
      if (typeof data.title !== 'undefined') placement.title = data.title
      if (typeof data.tags !== 'undefined') placement.tags = data.tags.slice()
      placement.invalidateHash()
      this.invalidateHashes(placement.parentId)
    })
  }

  async createBookmark(bm: Bookmark<TItemLocation>): Promise<string | number> {
    // No await in here: bulkImportFolder creates a folder's bookmarks in
    // parallel, and two of them with the same url have to find each other
    const folder = this.bookmarksCache.findFolder(bm.parentId)
    if (!folder) {
      throw new UnknownCreateTargetError()
    }
    const existing = this.findByUrl(bm.url)
    if (!existing) {
      const placement = this.addPlacement(folder, String(++this.highestId), bm)
      this.endMutation('createBookmark')
      return placement.id
    }
    // The url exists already: the server puts the existing bookmark into this
    // folder too, keeps its title and adds the new item's tags to its own
    // (NextcloudBookmarks#createBookmark)
    const upstreamId = FakeNcBookmarksAdapter.upstreamIdOf(existing.id)
    this.applyToPlacements(this.placementsOf(upstreamId), {
      tags: typeof bm.tags === 'undefined' ? undefined : normalizeTags([...(existing.tags || []), ...bm.tags]),
    })
    const placement = this.addPlacement(folder, upstreamId, existing)
    this.endMutation('createBookmark')
    return placement.id
  }

  async updateBookmark(newBm: Bookmark<TItemLocation>): Promise<void> {
    let upstreamId = FakeNcBookmarksAdapter.upstreamIdOf(newBm.id)
    let placements = this.placementsOf(upstreamId)
    if (!placements.length) {
      throw new UnknownBookmarkUpdateError()
    }
    const newFolder = this.bookmarksCache.findFolder(newBm.parentId)
    if (!newFolder) {
      throw new UnknownCreateTargetError()
    }

    const oldPlacement = placements.find((item) => String(item.id) === String(newBm.id))
    // What the bookmark has that the caller may not know about (tags, when it
    // doesn't sync them), for the item in the new folder
    const current = oldPlacement || placements[0]
    if (oldPlacement && String(oldPlacement.parentId) !== String(newBm.parentId)) {
      // A move takes the bookmark out of this one folder only
      this.removePlacement(oldPlacement)
      placements = placements.filter((item) => item !== oldPlacement)
    }

    const collision = this.findByUrl(newBm.url)
    if (collision && FakeNcBookmarksAdapter.upstreamIdOf(collision.id) !== upstreamId) {
      // Another bookmark has this url already: ours joins it, in every folder
      // it was in, and takes on the other one's title
      const target = collision
      upstreamId = FakeNcBookmarksAdapter.upstreamIdOf(target.id)
      placements.forEach((placement) => {
        const folder = this.bookmarksCache.findFolder(placement.parentId)
        this.removePlacement(placement)
        if (folder) {
          this.addPlacement(folder, upstreamId, target)
        }
      })
      const placement = this.addPlacement(newFolder, upstreamId, target)
      this.applyToPlacements(this.placementsOf(upstreamId), { tags: newBm.tags })
      newBm.id = placement.id
      this.endMutation('updateBookmark')
      return
    }

    const placement = this.addPlacement(newFolder, upstreamId, current)
    this.applyToPlacements(this.placementsOf(upstreamId), {
      url: newBm.url,
      title: newBm.title,
      tags: newBm.tags,
    })
    newBm.id = placement.id
    this.endMutation('updateBookmark')
  }

  // Like nextcloud-bookmarks' import endpoint, bulkImportFolder adds to the
  // folder, so Default#executeCreate imports large subtrees in chunks here too
  bulkImportAppendsChildren = true

  async bulkImportFolder(
    id: number | string,
    folder: Folder<TItemLocation>
  ): Promise<Folder<TItemLocation>> {
    const importedIds = new Set<string>()
    await Promise.all(
      folder.children.map(async(child) => {
        child.parentId = id
        if (child instanceof Bookmark) {
          importedIds.add(String(await this.createBookmark(child)))
        }
        if (child instanceof Folder) {
          const folderId = await this.createFolder(child)
          importedIds.add(String(folderId))
          await this.bulkImportFolder(folderId, child)
        }
      })
    )
    this.bookmarksCache.createIndex()
    // The endpoint answers with what it imported, not the whole folder
    const imported = this.bookmarksCache.findFolder(id).copy(false)
    imported.children = imported.children.filter(
      (child) => importedIds.has(String(child.id))
    )
    return imported
  }
}
