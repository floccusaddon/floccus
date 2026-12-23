import * as Tree from '../Tree'
import { Bookmark, Folder, ItemLocation, TItemLocation } from '../Tree'
import Logger from '../Logger'
import Adapter from '../interfaces/Adapter'

import Ordering from '../interfaces/Ordering'
import {
  BackupDecryptionError,
  BackupFolderMissingError,
  CancelledSyncError,
  DecryptionError,
  UnencryptedBackupError,
  UnexpectedPlaintextFileError,
  UnknownBookmarkUpdateError,
  UnknownCreateTargetError, UnknownFolderOrderError, UnknownFolderUpdateError,
  UnknownMoveOriginError,
  UnknownMoveTargetError
} from '../../errors/Error'
import { BulkImportResource, ICapabilities, IHashSettings } from '../interfaces/Resource'
import { isTest } from '../isTest'
import { applyOrdering, sameOrdering } from '../Ordering'
import Crypto from '../Crypto'
import { IBackupInfo, IBackupStatus, IBackupStore, isBookmarksFileText, runBackup } from '../FileBackups'

export default class CachingAdapter implements Adapter, BulkImportResource<TItemLocation> {
  protected highestId: number
  public bookmarksCache: Folder<TItemLocation>
  protected server: any
  protected location: TItemLocation
  protected hashSettings: IHashSettings

  constructor(server: any) {
    this.location = ItemLocation.SERVER
    this.resetCache()
  }

  /**
   * The whole bookmarks file, when this profile only syncs one folder of it
   * (`bookmark_file_folder`, a path like `/Device tabs/Laptop`); null
   * otherwise. `bookmarksCache` is then that folder only, so the sync never
   * sees -- and can't change -- the rest of the file, and `getFileTree()` puts
   * the folder back into the file for writing.
   */
  protected fileTree: Folder<TItemLocation> | null = null

  /**
   * The ids of the folders along `bookmark_file_folder`, from the top of the
   * file down to the profile's folder
   */
  protected fileFolderPathIds: (string|number)[] = []

  /**
   * The profile's folder, or one above it, wasn't in the file yet: the file
   * has to be written even if the folder stays empty, or its id would be
   * allocated anew by every sync.
   */
  protected fileFolderCreated = false

  resetCache() {
    this.highestId = 0
    // The file adapters reset the cache when there is no file to read
    this.forgetFileEncryption()
    this.loadFileTree(new Folder({ id: 0, title: 'root', location: this.location }))
  }

  /**
   * The folder of the file this profile syncs, as in Nextcloud's server
   * folder: `/a/b`, or '' (or '/') for the whole file
   */
  protected getFileFolderPath(): string {
    return (this.server && this.server.bookmark_file_folder) || ''
  }

  private getFileFolderSegments(): string[] {
    return this.getFileFolderPath().split('/').filter((segment) => segment.length > 0)
  }

  /**
   * Take the tree just read from the file (and `highestId` read from it, which
   * has to be set already) as the server tree.
   */
  protected loadFileTree(tree: Folder<TItemLocation>): void {
    const segments = this.getFileFolderSegments()
    this.fileFolderCreated = false
    this.fileFolderPathIds = []
    if (!segments.length) {
      this.fileTree = null
      this.bookmarksCache = tree
      return
    }
    let folder = tree
    for (const title of segments) {
      let child = folder.children.find(
        (item) => item instanceof Folder && item.title === title
      ) as Folder<TItemLocation> | undefined
      if (!child) {
        child = new Folder({ id: ++this.highestId, parentId: folder.id, title, location: this.location })
        folder.children.push(child)
        this.fileFolderCreated = true
      }
      this.fileFolderPathIds.push(child.id)
      folder = child
    }
    if (this.fileFolderCreated) {
      tree.createIndex()
    }
    this.fileTree = tree
    // Detached from the file's tree: the root of what is synced has no parent
    this.bookmarksCache = new Folder({
      id: folder.id,
      title: folder.title,
      children: folder.children,
      location: this.location,
    })
    this.bookmarksCache.createIndex()
  }

  /**
   * The tree to write to the file: the whole file with the profile's folder as
   * it is now, in the place it had. Only the folders along the path are
   * copied; everything beside them is the file's as it was read.
   */
  protected getFileTree(): Folder<TItemLocation> {
    if (!this.fileTree) {
      return this.bookmarksCache
    }
    const pathIds = this.fileFolderPathIds
    const rebuild = (original: Folder<TItemLocation>, depth: number): Folder<TItemLocation> => {
      if (depth === pathIds.length) {
        return new Folder({
          id: original.id,
          parentId: original.parentId,
          title: original.title,
          children: this.bookmarksCache.children,
          location: this.location,
        })
      }
      return new Folder({
        id: original.id,
        parentId: original.parentId,
        title: original.title,
        location: this.location,
        children: original.children.map((child) =>
          child instanceof Folder && String(child.id) === String(pathIds[depth])
            ? rebuild(child, depth + 1)
            : child
        ),
      })
    }
    return rebuild(this.fileTree, 0)
  }

  /**
   * Whether the file has to be written although the synced tree's hash didn't
   * change
   */
  protected mustWriteFile(): boolean {
    return this.fileFolderCreated || this.plaintextFileRead || this.restorePending
  }

  /**
   * The file was written
   */
  protected onFileWritten(): void {
    this.fileFolderCreated = false
    this.plaintextFileRead = false
    this.restorePending = false
    if (this.getPassphrase()) {
      this.encryptedFileConfirmed = true
    }
  }

  /**
   * The bookmarks file as this run downloaded it (still encrypted, if it is),
   * for the backup made before it is overwritten; null if there was none
   */
  private rawFile: string | null = null
  /** A backup was attempted in this run already (a run may commit twice) */
  private backupAttempted = false
  /** restoreBackup() put a backup in place of the file: write it, backing up the file first */
  private restorePending = false
  private backupStatus: IBackupStatus | null = null

  /**
   * To be called by onSyncStart with the file it downloaded, as it came from
   * the server, or with null if there is no file: starts the run's backup
   * bookkeeping afresh.
   */
  protected onFileRead(raw: string | null): void {
    this.rawFile = raw
    this.backupAttempted = false
    this.restorePending = false
    this.backupStatus = null
  }

  /**
   * Where this adapter keeps backups of its file; null if it doesn't. Only the
   * adapters that do define listBackups() & co., since a capability is told by
   * `'listBackups' in adapter`.
   */
  protected getBackupStore(): IBackupStore | null {
    return null
  }

  /** The name the backups are named after */
  protected getBackupFileName(): string {
    return this.getData().bookmark_file || 'bookmarks.xbel'
  }

  /**
   * To be called by onSyncCommit right before it overwrites the file: backs up
   * the file it read, if a backup is due. A failure doesn't fail the sync --
   * it is recorded for the profile to show -- unless this run restores a
   * backup: the restore has to be undoable, so it doesn't write without one.
   */
  protected async backUpBeforeWrite(): Promise<void> {
    if (this.backupAttempted || this.rawFile === null) return
    const store = this.getBackupStore()
    const force = this.restorePending
    if (!store || (!force && !this.getData().backups)) return
    this.backupAttempted = true
    try {
      const result = await runBackup(store, this.getBackupFileName(), this.rawFile, {
        now: Date.now(),
        force,
        lastBackupAt: this.getData().lastBackupAt,
        log: (message) => Logger.log(message),
      })
      this.backupStatus = { lastBackupAt: result.latest, error: null }
    } catch (e) {
      if (force || e instanceof CancelledSyncError) {
        // Not attempted after all: a retry of the commit has to try again
        this.backupAttempted = false
        throw e
      }
      Logger.log('Backing up the bookmarks file failed', e)
      this.backupStatus = { error: e }
    }
  }

  getBackupStatus(): IBackupStatus | null {
    return this.backupStatus
  }

  /** The backups there are, newest first */
  protected async listBackupsFromStore(): Promise<IBackupInfo[]> {
    const store = this.getBackupStore()
    if (!store) return []
    const backups = await store.list()
    return backups.sort((a, b) => b.date - a.date)
  }

  /**
   * Put a backup in place of the file read by onSyncStart: the whole file, or
   * for a profile syncing one folder of it only that folder, leaving the rest
   * of the file as it is now. The next commit writes it.
   */
  protected async restoreBackupFromStore(id: string): Promise<void> {
    const store = this.getBackupStore()
    if (!store) {
      throw new Error('This profile keeps no backups')
    }
    Logger.log('Restoring backup ' + id)
    const { tree, highestId } = await this.readBackup(await store.get(id))
    this.applyRestoredTree(tree, highestId)
    this.restorePending = true
  }

  /** Decrypt and parse a backup; the fake file backend overrides this */
  protected async readBackup(text: string): Promise<{ tree: Folder<TItemLocation>, highestId: number }> {
    const plaintext = await this.decryptBackup(text)
    const { parseBookmarksFile } = await import('../serializers/BookmarksFile')
    return parseBookmarksFile(plaintext)
  }

  /** The salt of the old encryption format (the bare ciphertext); null where it never existed */
  protected getLegacySalt(): string | null {
    return null
  }

  /**
   * decryptFile for a backup: the same rules, but it leaves what this run
   * found out about its own file alone. A plaintext backup is accepted as long
   * as this profile hasn't seen its file encrypted (the backup is from before
   * the migration to E2EE then); afterwards it is refused like a plaintext file.
   */
  protected async decryptBackup(text: string): Promise<string> {
    const passphrase = this.getPassphrase()
    if (!passphrase) {
      if (!isBookmarksFileText(text)) {
        throw new BackupDecryptionError()
      }
      return text
    }
    try {
      try {
        const json = JSON.parse(text)
        return await Crypto.decryptAES(passphrase, json.ciphertext, json.salt)
      } catch (e) {
        const legacySalt = this.getLegacySalt()
        if (legacySalt === null) throw e
        return await Crypto.decryptAES(passphrase, text, legacySalt)
      }
    } catch (e) {
      if (!isBookmarksFileText(text)) {
        throw new BackupDecryptionError()
      }
      const e2eeFile = this.getData().e2eeFile
      if (e2eeFile && e2eeFile === this.getFileIdentity()) {
        throw new UnencryptedBackupError()
      }
      return text
    }
  }

  private applyRestoredTree(tree: Folder<TItemLocation>, backupHighestId: number): void {
    // Ids are never handed out twice: other devices' mappings may know any of them
    this.highestId = Math.max(this.highestId, backupHighestId)
    const segments = this.getFileFolderSegments()
    if (!segments.length) {
      this.loadFileTree(tree)
      return
    }
    let backupFolder = tree
    for (const title of segments) {
      backupFolder = backupFolder.children.find(
        (item) => item instanceof Folder && item.title === title
      ) as Folder<TItemLocation> | undefined
      if (!backupFolder) {
        throw new BackupFolderMissingError(this.getFileFolderPath())
      }
    }
    // The ids the rest of the file uses now: an item of the backup may have
    // been moved out of this folder since, and must not be there twice
    const syncedFolderId = String(this.bookmarksCache.id)
    const taken = new Set<string>()
    const collect = (folder: Folder<TItemLocation>) => {
      taken.add(String(folder.id))
      for (const child of folder.children) {
        if (child instanceof Folder) {
          if (String(child.id) === syncedFolderId) {
            taken.add(syncedFolderId)
          } else {
            collect(child)
          }
        } else {
          taken.add(String(child.id))
        }
      }
    }
    collect(this.fileTree)
    const adopt = (folder: Folder<TItemLocation>) => {
      for (const child of folder.children) {
        if (taken.has(String(child.id))) {
          child.id = ++this.highestId
        }
        child.parentId = folder.id
        if (child instanceof Folder) {
          adopt(child)
        }
      }
    }
    const restored = new Folder({
      id: this.bookmarksCache.id,
      title: this.bookmarksCache.title,
      children: backupFolder.children,
      location: this.location,
    })
    adopt(restored)
    restored.createIndex()
    this.bookmarksCache = restored
  }

  // The two describe the file as this run found it. The adapter outlives a
  // sync (Account.get caches the account), so every read starts them afresh
  // (decryptFile, or resetCache when there is no file): a confirmation left
  // over from an earlier run, under an earlier passphrase, would otherwise
  // claim a file that is still in plaintext as encrypted.
  /** The file was read in plaintext although a passphrase is set: the next write encrypts it */
  private plaintextFileRead = false
  /** The file was read or written encrypted with the current passphrase */
  private encryptedFileConfirmed = false

  private forgetFileEncryption(): void {
    this.plaintextFileRead = false
    this.encryptedFileConfirmed = false
  }

  /**
   * The E2EE passphrase in the given account data, if the profile has one.
   * Dropbox and Google Drive keep it in `password`, which the other file
   * adapters use for the login.
   */
  passphraseOf(data: any): string | undefined {
    return data?.passphrase
  }

  protected getPassphrase(): string | undefined {
    return this.passphraseOf(this.server)
  }

  /**
   * What identifies the bookmarks file for `e2eeFile` (see decryptFile)
   */
  protected getFileIdentity(): string {
    return JSON.stringify([this.server.type, this.server.url || null, this.server.bookmark_file || null])
  }

  /**
   * The file identity to remember in the account's `e2eeFile`, once this run
   * has read or written the file encrypted; null otherwise
   */
  getConfirmedEncryptedFile(): string | null {
    return this.encryptedFileConfirmed && this.getPassphrase() ? this.getFileIdentity() : null
  }

  /**
   * Decrypt a downloaded bookmarks file with the profile's passphrase.
   *
   * A file that isn't encrypted yet is accepted in plaintext -- that is how a
   * profile migrates an existing file to E2EE, and the next write encrypts it
   * (mustWriteFile) -- but only as long as this profile has never seen the
   * file encrypted (`e2eeFile`). Afterwards a plaintext file means somebody
   * without the passphrase (the storage server, a MITM) replaced it, and
   * accepting it would import their bookmarks.
   *
   * @param legacySalt the salt of the old format (the bare ciphertext,
   *   salted with the file name); null where that format never existed
   * @param isPlaintextFile whether the text is a readable unencrypted file
   */
  protected async decryptFile(text: string, legacySalt: string | null, isPlaintextFile: (text: string) => boolean): Promise<string> {
    this.forgetFileEncryption()
    const passphrase = this.getPassphrase()
    let plaintext: string
    try {
      try {
        const json = JSON.parse(text)
        plaintext = await Crypto.decryptAES(passphrase, json.ciphertext, json.salt)
      } catch (e) {
        if (legacySalt === null) throw e
        plaintext = await Crypto.decryptAES(passphrase, text, legacySalt)
      }
    } catch (e) {
      if (!text || !isPlaintextFile(text)) {
        throw new DecryptionError()
      }
      if (this.server.e2eeFile && this.server.e2eeFile === this.getFileIdentity()) {
        Logger.log('The bookmarks file is not encrypted, although this profile has seen it encrypted before. Refusing to read it.')
        throw new UnexpectedPlaintextFileError()
      }
      Logger.log('The bookmarks file is not encrypted yet. It will be encrypted when it is written.')
      this.plaintextFileRead = true
      return text
    }
    this.encryptedFileConfirmed = true
    return plaintext
  }

  /**
   * Drop the cached hashes of a folder and of all its ancestors.
   *
   * A folder's hash covers its whole subtree, so every change below it makes
   * the hashes along the path to the root stale. In-memory that used to be
   * harmless, because every consumer got a freshly copied, hash-less tree --
   * but NativeTree and the sync cache persist their hashes now, and a stale one
   * makes the scanner conclude that nothing changed at all.
   */
  protected invalidateHashes(folderId: string|number|null|undefined): void {
    if (typeof folderId === 'undefined' || folderId === null) {
      return
    }
    const invalidated = this.bookmarksCache.invalidateHashUpwards(folderId)
    if (invalidated.length) {
      this.onHashesInvalidated(invalidated)
    }
  }

  /**
   * Called with the ids of the folders whose hashes were just dropped, so that
   * subclasses which store their hashes can drop them there as well.
   */
  // eslint-disable-next-line @typescript-eslint/no-empty-function,@typescript-eslint/no-unused-vars
  protected onHashesInvalidated(folderIds: (string|number)[]): void { }

  /**
   * How often the cached tree has been changed.
   *
   * Lets a consumer tell whether anything has happened since it last looked --
   * Account#progressCallback skips persisting a cache that hasn't changed, which
   * for a large account saves a multi-megabyte serialization and storage write
   * on every quiet tick.
   */
  private mutations = 0

  public getMutationCount(): number {
    return this.mutations
  }

  /**
   * Take note that the cached tree was changed. Deliberately separate from the
   * index check below: the two don't belong at the same call sites. Every path
   * that changes anything has to be counted, while the check may only run where
   * structure and index have settled -- and it rebuilds the index as it goes,
   * so adding call sites for it would change behaviour under its flag.
   */
  protected mutated(): void {
    this.mutations++
  }

  /**
   * A no-op unless FLOCCUS_VERIFY_INDEX=true, where it cross-checks the
   * incrementally maintained index against a full rebuild.
   */
  private verifyIndex(operation: string): void {
    this.bookmarksCache.assertIndexConsistent(operation)
  }

  /**
   * The end of a mutation that changed the structure of the tree: it counts as
   * a change, and this is where structure and index have to agree again.
   */
  protected endMutation(operation: string): void {
    this.mutated()
    this.verifyIndex(operation)
  }

  getLabel():string {
    const data = this.getData()
    return data.label || data.username + '@' + new URL(data.url).hostname
  }

  async getBookmarksTree(): Promise<Folder<TItemLocation>> {
    return this.bookmarksCache.copy()
  }

  acceptsBookmark(bm:Bookmark<TItemLocation>):boolean {
    if (bm.url === 'data:') {
      return false
    }
    try {
      let schemes = [
        'https:',
        'http:',
        'ftp:',
        'data:',
        'javascript:',
        'file:',
        'chrome:',
        'edge:',
      ]

      if (!isTest()) {
        schemes = schemes.concat([
          'chrome-extension:',
          'moz-extension:',
          'about:'
        ])
      }

      const protocol = new URL(bm.url).protocol
      // Custom protocol handlers, registered by web pages (web+) or by
      // extensions (ext+, e.g. Firefox Multi-Account Containers, #2428)
      return schemes.includes(protocol) || /^(web|ext)\+[a-z]+:$/.test(protocol)
    } catch (e) {
      return false
    }
  }

  async createBookmark(bm:Bookmark<TItemLocation>):Promise<string|number> {
    Logger.log('CREATE', bm)
    bm = bm.restampTree(true, this.location)
    bm.id = ++this.highestId
    const foundFolder = this.bookmarksCache.findFolder(bm.parentId)
    if (!foundFolder) {
      throw new UnknownCreateTargetError()
    }
    foundFolder.children.push(bm)
    this.bookmarksCache.updateIndex(bm)
    this.invalidateHashes(foundFolder.id)
    this.endMutation('createBookmark')
    return bm.id
  }

  async updateBookmark(newBm: Bookmark<TItemLocation>): Promise<void> {
    Logger.log('UPDATE', newBm)
    const foundBookmark = this.bookmarksCache.findBookmark(newBm.id)
    if (!foundBookmark) {
      throw new UnknownBookmarkUpdateError()
    }
    foundBookmark.url = newBm.url
    foundBookmark.title = newBm.title
    // `undefined` means the caller doesn't know about tags (e.g. it came from a
    // resource that doesn't support them) -- don't take that as "no tags".
    if (typeof newBm.tags !== 'undefined') {
      foundBookmark.tags = newBm.tags.slice()
    }
    foundBookmark.invalidateHash()
    this.invalidateHashes(foundBookmark.parentId)
    if (String(foundBookmark.parentId) === String(newBm.parentId)) {
      // The title and the url are changed above, so this is a change of the
      // tree like any other and has to be counted -- but nothing structural
      // happened, so there is no index to check
      this.mutated()
      return
    }
    const foundOldFolder = this.bookmarksCache.findFolder(
      foundBookmark.parentId
    )
    if (!foundOldFolder) {
      throw new UnknownMoveOriginError()
    }
    const foundNewFolder = this.bookmarksCache.findFolder(newBm.parentId)
    if (!foundNewFolder) {
      throw new UnknownMoveTargetError()
    }
    if (foundOldFolder.id !== foundNewFolder.id) {
      foundOldFolder.children.splice(
        foundOldFolder.children.indexOf(foundBookmark),
        1
      )
      this.bookmarksCache.removeFromIndex(foundBookmark)
      foundNewFolder.children.push(foundBookmark)
      foundBookmark.parentId = newBm.parentId
      this.bookmarksCache.updateIndex(foundBookmark)
      this.invalidateHashes(foundNewFolder.id)
    }
    this.endMutation('updateBookmark')
  }

  async removeBookmark(bookmark:Bookmark<TItemLocation>): Promise<void> {
    Logger.log('REMOVE', { bookmark })
    const id = bookmark.id
    const foundBookmark = this.bookmarksCache.findBookmark(id)
    if (!foundBookmark) {
      return
    }
    const foundOldFolder = this.bookmarksCache.findFolder(
      foundBookmark.parentId
    )
    if (!foundOldFolder) {
      return
    }
    foundOldFolder.children.splice(
      foundOldFolder.children.indexOf(foundBookmark),
      1
    )
    this.bookmarksCache.removeFromIndex(foundBookmark)
    this.invalidateHashes(foundOldFolder.id)
    this.endMutation('removeBookmark')
  }

  async createFolder(folder:Folder<TItemLocation>): Promise<string|number> {
    Logger.log('CREATEFOLDER', { folder })
    const newFolder = new Tree.Folder({ id: ++this.highestId, parentId: folder.parentId, title: folder.title, location: this.location })
    const foundParentFolder = this.bookmarksCache.findFolder(newFolder.parentId)
    if (!foundParentFolder) {
      throw new UnknownCreateTargetError()
    }
    foundParentFolder.children.push(newFolder)
    this.bookmarksCache.updateIndex(newFolder)
    this.invalidateHashes(foundParentFolder.id)
    this.endMutation('createFolder')
    return newFolder.id
  }

  async updateFolder(folder:Folder<TItemLocation>): Promise<void> {
    Logger.log('UPDATEFOLDER', { folder })
    const id = folder.id
    const oldFolder = this.bookmarksCache.findFolder(id)
    if (!oldFolder) {
      throw new UnknownFolderUpdateError()
    }

    const foundOldParentFolder = this.bookmarksCache.findFolder(oldFolder.parentId)
    if (!foundOldParentFolder) {
      throw new UnknownMoveOriginError()
    }
    const foundNewParentFolder = this.bookmarksCache.findFolder(folder.parentId)
    if (!foundNewParentFolder) {
      throw new UnknownMoveTargetError()
    }
    if (oldFolder.findFolder(foundNewParentFolder.id)) {
      throw new Error('Detected creation of folder loop: Moving ' + id + ' to ' + folder.parentId + ', but it already contains the new parent node')
    }
    oldFolder.title = folder.title
    // Start at the folder itself: its title is part of its own hash
    this.invalidateHashes(oldFolder.id)
    if (foundOldParentFolder.id !== foundNewParentFolder.id) {
      foundOldParentFolder.children.splice(
        foundOldParentFolder.children.indexOf(oldFolder),
        1
      )
      foundNewParentFolder.children.push(oldFolder)
      this.bookmarksCache.removeFromIndex(oldFolder)
      oldFolder.parentId = folder.parentId
      this.bookmarksCache.updateIndex(oldFolder)
      this.invalidateHashes(foundNewParentFolder.id)
    }
    this.endMutation('updateFolder')
  }

  async orderFolder(id:string|number, order:Ordering<TItemLocation>):Promise<boolean> {
    Logger.log('ORDERFOLDER', { id, order })

    const folder = this.bookmarksCache.findFolder(id)
    if (!folder) {
      throw new UnknownFolderOrderError()
    }
    const newChildren = applyOrdering(
      folder.children,
      order,
      (child) => String(child.parentId) === String(folder.id)
    )
    if (sameOrdering(folder.children, newChildren)) {
      // The order names the children in the order they already have, or only
      // items this folder doesn't hold. Nothing was reordered: counting this as
      // a mutation would drop hashes and persist the tree again, and the
      // reorder stage would hash the whole tree for a commit that has nothing
      // to write.
      return false
    }
    folder.children = newChildren
    this.invalidateHashes(folder.id)
    this.endMutation('orderFolder')
    return true
  }

  async removeFolder(folder:Folder<TItemLocation>):Promise<void> {
    Logger.log('REMOVEFOLDER', { folder })
    const id = folder.id
    const oldFolder = this.bookmarksCache.findFolder(id)
    if (!oldFolder) {
      return
    }
    // root folder doesn't have a parent, yo!
    const foundOldFolder = this.bookmarksCache.findFolder(oldFolder.parentId)
    if (!foundOldFolder) {
      return
    }
    foundOldFolder.children.splice(foundOldFolder.children.indexOf(oldFolder), 1)
    this.bookmarksCache.removeFromIndex(oldFolder)
    this.invalidateHashes(foundOldFolder.id)
    this.endMutation('removeFolder')
  }

  async bulkImportFolder(id:string|number, folder:Folder<TItemLocation>):Promise<Folder<TItemLocation>> {
    Logger.log('BULKIMPORT', { id, folder })
    const foundFolder = this.bookmarksCache.findFolder(id)
    if (!foundFolder) {
      throw new UnknownCreateTargetError()
    }
    // clone and adjust ids
    const imported = folder.restampTree(true, this.location)
    imported.id = id
    await imported.traverse(async(item, parentFolder) => {
      item.id = ++this.highestId
      item.parentId = parentFolder.id
    })
    // insert into tree
    const oldChildren = foundFolder.children
    foundFolder.children = imported.children
    // The replaced children have to leave the index of every folder above,
    // which still lists them, before the imported ones are added
    oldChildren.forEach((child) => this.bookmarksCache.removeFromIndex(child))
    // good as new
    foundFolder.createIndex()
    this.bookmarksCache.updateIndex(foundFolder)
    this.invalidateHashes(foundFolder.id)
    this.endMutation('bulkImportFolder')
    return imported
  }

  setData(data:any):void {
    this.server = { ...data }
  }

  getData():any {
    return { ...this.server }
  }

  // eslint-disable-next-line @typescript-eslint/no-empty-function,@typescript-eslint/no-unused-vars
  async onSyncStart(needLock = true):Promise<void|boolean> { }

  // eslint-disable-next-line @typescript-eslint/no-empty-function
  async onSyncFail():Promise<void> { }

  // eslint-disable-next-line @typescript-eslint/no-empty-function
  async onSyncComplete():Promise<void> { }

  cancel() {
    // noop
  }

  isAvailable(): Promise<boolean> {
    return Promise.resolve(true)
  }

  isAtomic(): boolean {
    return true
  }

  async getCapabilities(): Promise<ICapabilities> {
    return {
      preserveOrder: true,
      hashFn: ['xxhash3', 'murmur3', 'sha256'],
      // The file-based adapters built on top of this keep tags in their files
      // too: XBEL in floccus' own <info><metadata>, HTML in the TAGS attribute
      // (see src/lib/serializers)
      supportsTags: true,
    }
  }

  setHashSettings(hashSettings: IHashSettings): void {
    this.hashSettings = hashSettings
  }
}
