import { Bookmark, Folder, ItemLocation, ItemType, TItem } from './Tree'
import { InternalItemTypeMapping, MappingSnapshot } from './Mappings'

type TLocalFolder = Folder<typeof ItemLocation.LOCAL>
type TLocalBookmark = Bookmark<typeof ItemLocation.LOCAL>
type TLocalItem = TItem<typeof ItemLocation.LOCAL>
type TId = string | number

/**
 * Which item of the restored session each cached item is: old local id -> new
 * local id
 */
export interface ITabRematch {
  folders: Map<string, TId>
  bookmarks: Map<string, TId>
}

/**
 * Tab, window and tab group ids only live as long as the browser session.
 * After a restart the browser restores the same windows, groups and tabs under
 * new ids, and a tab profile's sync cache and mappings would name items that
 * no longer exist. Wiping them (which is what we used to do) leaves the next
 * sync without a cache: it merges, and a merge never removes anything, so
 * every tab that was closed on another device meanwhile came back.
 *
 * This finds the restored counterpart of each cached item instead, so that the
 * cache and the mappings can be carried over to the new ids:
 *  - windows are paired by the urls they have in common (their titles are
 *    just their position),
 *  - inside paired windows, tab groups the same way,
 *  - tabs by url, in order, first within their paired window or group, then
 *    anywhere (a tab moved just before the browser was closed),
 *  - finally, the tabs left over in a paired window or group by position, if
 *    as many are left on both sides (a tab navigated just before).
 *
 * A cached item without a counterpart is left out: to the next sync it is as
 * if it had never been synced, so its server copy is opened again rather than
 * removed. That is what makes this safe when the browser starts without
 * restoring the session: nothing matches, and the sync merges, as it did
 * before. Treating those items as closed would close them on every other
 * device instead.
 */
export function matchRestoredTabs(cache: TLocalFolder, restored: TLocalFolder): ITabRematch {
  const match: ITabRematch = { folders: new Map(), bookmarks: new Map() }
  const usedBookmarks = new Set<string>()
  match.folders.set(String(cache.id), restored.id)

  const containers: [TLocalFolder, TLocalFolder][] = []
  for (const [cachedWindow, restoredWindow] of pairFolders(folderChildren(cache), folderChildren(restored))) {
    match.folders.set(String(cachedWindow.id), restoredWindow.id)
    containers.push([cachedWindow, restoredWindow])
    for (const [cachedGroup, restoredGroup] of pairFolders(folderChildren(cachedWindow), folderChildren(restoredWindow))) {
      match.folders.set(String(cachedGroup.id), restoredGroup.id)
      containers.push([cachedGroup, restoredGroup])
    }
  }

  const pair = (cached: TLocalBookmark, found: TLocalBookmark) => {
    match.bookmarks.set(String(cached.id), found.id)
    usedBookmarks.add(String(found.id))
  }
  const isFree = (bookmark: TLocalBookmark) => !usedBookmarks.has(String(bookmark.id))
  const isUnmatched = (bookmark: TLocalBookmark) => !match.bookmarks.has(String(bookmark.id))

  // Tabs by url, within their window or group
  for (const [cachedFolder, restoredFolder] of containers) {
    const candidates = bookmarkChildren(restoredFolder)
    for (const cached of bookmarkChildren(cachedFolder)) {
      const found = candidates.find((bookmark) => isFree(bookmark) && bookmark.url === cached.url)
      if (found) pair(cached, found)
    }
  }

  // Tabs by url anywhere, as long as their cached parent was found
  const allRestored = allBookmarks(restored)
  for (const [cachedFolder] of containers) {
    for (const cached of bookmarkChildren(cachedFolder).filter(isUnmatched)) {
      const found = allRestored.find((bookmark) => isFree(bookmark) && bookmark.url === cached.url)
      if (found) pair(cached, found)
    }
  }

  // The leftovers of a window or group by position, if they add up
  for (const [cachedFolder, restoredFolder] of containers) {
    const cachedLeft = bookmarkChildren(cachedFolder).filter(isUnmatched)
    const restoredLeft = bookmarkChildren(restoredFolder).filter(isFree)
    if (cachedLeft.length && cachedLeft.length === restoredLeft.length) {
      cachedLeft.forEach((cached, i) => pair(cached, restoredLeft[i]))
    }
  }

  return match
}

/**
 * The cache as it was, under the restored ids, without the items that weren't
 * found. It keeps its own titles and urls: it is still the state of the last
 * sync, which the next one diffs both sides against.
 */
export function rekeyCache(cache: TLocalFolder, match: ITabRematch): TLocalFolder {
  const rekey = (folder: TLocalFolder, parentId: TId | undefined): TLocalFolder => {
    const id = match.folders.get(String(folder.id))
    const children: TLocalItem[] = []
    for (const child of folder.children) {
      if (child instanceof Folder) {
        if (match.folders.has(String(child.id))) {
          children.push(rekey(child, id))
        }
      } else if (match.bookmarks.has(String(child.id))) {
        children.push(new Bookmark({
          id: match.bookmarks.get(String(child.id)),
          parentId: id,
          title: child.title,
          url: child.url,
          tags: child.tags,
          location: ItemLocation.LOCAL,
        }))
      }
    }
    // No hashValue: the stored hashes were computed for the old tree
    return new Folder({
      id,
      parentId,
      title: folder.title,
      children,
      isRoot: folder.isRoot,
      location: ItemLocation.LOCAL,
    })
  }
  return rekey(cache, cache.parentId)
}

/**
 * The mappings of the items that were found, under their restored ids. The
 * mappings of the others go, together with their cache entries.
 */
export function rekeyMappings(snapshot: MappingSnapshot, match: ITabRematch): { folders: InternalItemTypeMapping, bookmarks: InternalItemTypeMapping } {
  const rekey = (type: typeof ItemType.FOLDER | typeof ItemType.BOOKMARK, ids: Map<string, TId>): InternalItemTypeMapping => {
    // Ids keep their type (a server id '007' must not turn into 7)
    const mappings = { LocalToServer: {} as Record<string, TId>, ServerToLocal: {} as Record<string, TId> }
    for (const [oldId, newId] of ids) {
      const serverId = snapshot.LocalToServer[type][oldId]
      if (typeof serverId === 'undefined' || serverId === null) continue
      mappings.LocalToServer[newId] = serverId
      mappings.ServerToLocal[serverId] = newId
    }
    return mappings as InternalItemTypeMapping
  }
  return {
    folders: rekey(ItemType.FOLDER, match.folders),
    bookmarks: rekey(ItemType.BOOKMARK, match.bookmarks),
  }
}

/**
 * Pairs the folders with the most urls in common first; among equals, those
 * with the same title, then those closest in position. Folders without a url
 * in common stay unpaired.
 */
function pairFolders(cached: TLocalFolder[], restored: TLocalFolder[]): [TLocalFolder, TLocalFolder][] {
  const candidates: { a: TLocalFolder, b: TLocalFolder, overlap: number, sameTitle: boolean, distance: number }[] = []
  cached.forEach((a, i) => {
    const urlsA = allBookmarks(a).map((bookmark) => bookmark.url)
    restored.forEach((b, j) => {
      const overlap = countCommon(urlsA, allBookmarks(b).map((bookmark) => bookmark.url))
      if (overlap > 0) {
        candidates.push({ a, b, overlap, sameTitle: a.title === b.title, distance: Math.abs(i - j) })
      }
    })
  })
  candidates.sort((x, y) =>
    y.overlap - x.overlap ||
    Number(y.sameTitle) - Number(x.sameTitle) ||
    x.distance - y.distance
  )
  const pairs: [TLocalFolder, TLocalFolder][] = []
  const usedA = new Set<TLocalFolder>()
  const usedB = new Set<TLocalFolder>()
  for (const { a, b } of candidates) {
    if (usedA.has(a) || usedB.has(b)) continue
    usedA.add(a)
    usedB.add(b)
    pairs.push([a, b])
  }
  return pairs
}

/** How many urls the two lists have in common, duplicates counted */
function countCommon(a: string[], b: string[]): number {
  const counts = new Map<string, number>()
  for (const url of a) counts.set(url, (counts.get(url) || 0) + 1)
  let common = 0
  for (const url of b) {
    const count = counts.get(url) || 0
    if (count > 0) {
      common++
      counts.set(url, count - 1)
    }
  }
  return common
}

function folderChildren(folder: TLocalFolder): TLocalFolder[] {
  return folder.children.filter((child): child is TLocalFolder => child instanceof Folder)
}

function bookmarkChildren(folder: TLocalFolder): TLocalBookmark[] {
  return folder.children.filter((child): child is TLocalBookmark => child instanceof Bookmark)
}

function allBookmarks(folder: TLocalFolder): TLocalBookmark[] {
  return folder.children.flatMap((child) =>
    child instanceof Folder ? allBookmarks(child) : [child as TLocalBookmark]
  )
}
