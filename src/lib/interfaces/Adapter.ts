import { Bookmark, ItemLocation, TItemLocation } from '../Tree'
import TResource from './Resource'
import { IAccountData } from './AccountStorage'

export default interface IAdapter {
  setData(data: IAccountData): void
  getData() :IAccountData
  getLabel(): string
  acceptsBookmark(bookmark:Bookmark<TItemLocation>): boolean
  onSyncStart(needLock?:boolean, forceLock?: boolean):Promise<void|boolean>
  /**
   * Make the server-side plan durable, before any local action is applied.
   *
   * Adapters that stage their changes in memory and upload a whole snapshot
   * (Git, WebDAV, S3, Google Drive, Dropbox) implement this: the strategy calls
   * it once the server plan has been executed and before the local plan runs,
   * and again if the server-side reorderings changed anything afterwards.
   * Returning a revision lets a continuation record what the server has, so a
   * resumed sync can skip work that is already there.
   *
   * Adapters that apply every action to the server as it happens (Nextcloud
   * Bookmarks, Linkwarden, Karakeep) leave this out: their changes are durable
   * by the time the action is done, so there is nothing to commit separately.
   *
   * Throwing means the server did not take the changes; the strategy then stops
   * before touching the local tree. Nothing of the run has been persisted yet
   * (see Account#canPersistProgress), so the next sync starts from the cache
   * and mappings the last successful one stored, and from the server file as
   * its onSyncStart reads it again -- the adapter need not roll back its own
   * state.
   */
  onSyncCommit?():Promise<string|null>
  /**
   * Tear down the sync: release the lock and clean up. For an adapter that
   * implements onSyncCommit this must not upload again; it commits only as a
   * fallback when the caller never called onSyncCommit (direct adapter use).
   */
  onSyncComplete(commitPending?:boolean):Promise<void>
  onSyncFail():Promise<void>
}

export type TAdapter = IAdapter & TResource<typeof ItemLocation.SERVER>
