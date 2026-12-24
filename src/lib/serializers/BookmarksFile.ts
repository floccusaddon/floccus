import { Folder, TItemLocation } from '../Tree'
import XbelSerializer from './Xbel'
import Html from './Html'
import { FileUnreadableError } from '../../errors/Error'
import { readHighestIdComment } from '../FileBackups'

/**
 * Read a bookmarks file in either format floccus writes, telling them apart by
 * their content: a backup may predate a change of the profile's file type.
 * Returns the tree and the highest id in it (from floccus' comment, or the
 * items themselves for a file another program wrote).
 */
export function parseBookmarksFile(text: string): { tree: Folder<TItemLocation>, highestId: number } {
  let tree: Folder<TItemLocation>
  if (text.includes('<?xml version="1.0" encoding="UTF-8"?>')) {
    tree = XbelSerializer.deserializeFile(text).tree
  } else if (text.includes('<!DOCTYPE NETSCAPE-Bookmark-file-1>')) {
    tree = Html.deserializeFile(text).tree
  } else {
    throw new FileUnreadableError()
  }
  return { tree, highestId: Math.max(readHighestIdComment(text), highestIdIn(tree)) }
}

/** The highest numeric id in a tree; derived ids are negative and don't count */
export function highestIdIn(tree: Folder<TItemLocation>): number {
  let highest = 0
  const walk = (folder: Folder<TItemLocation>) => {
    for (const child of folder.children) {
      const id = Number(child.id)
      if (Number.isFinite(id)) {
        highest = Math.max(highest, id)
      }
      if (child instanceof Folder) {
        walk(child)
      }
    }
  }
  const rootId = Number(tree.id)
  if (Number.isFinite(rootId)) {
    highest = Math.max(highest, rootId)
  }
  walk(tree)
  return highest
}
