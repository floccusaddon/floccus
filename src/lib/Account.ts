import AdapterFactory from './AdapterFactory'
import Logger from './Logger'
import { Folder, ItemLocation, TItemLocation } from './Tree'
import UnidirectionalSyncProcess from './strategies/Unidirectional'
import MergeSyncProcess from './strategies/Merge'
import DefaultSyncProcess, { ISerializedSyncProcess } from './strategies/Default'
import IAccountStorage, { IAccountData, IPendingChanges, TAccountStrategy } from './interfaces/AccountStorage'
import { TAdapter } from './interfaces/Adapter'
import { OrderFolderResource, TLocalTree } from './interfaces/Resource'
import IAccount from './interfaces/Account'
import Mappings from './Mappings'
import { isTest } from './isTest'
import AsyncLock from 'async-lock'
import CachingTreeWrapper from './CachingTreeWrapper'
import { filterUnacceptedBookmarks } from './CacheTree'
import { matchRestoredTabs, rekeyCache, rekeyMappings } from './TabRematch'
import { isOAuthAccount } from './AccountAuthorization'
import { BackupResource, IBackupInfo, IRestoreResult } from './FileBackups'
import {
  ClientsideAdditionFailsafeError,
  ClientsideDeletionFailsafeError,
  FileUnreadableError,
  FloccusError,
  GitPushError,
  InterruptedSyncError,
  LocalFolderNotFoundError,
  NetworkError,
  RemoteFileChangedError,
  ResourceLockedError,
  ServersideAdditionFailsafeError,
  ServersideDeletionFailsafeError,
  TransientError,
  UnexpectedFolderPathError,
  XbelParseError,
} from '../errors/Error'

declare const IS_BROWSER: boolean

/**
 * How a call to Account#sync ended: it ran to the end, it failed (the error is
 * in the account data then), or it never started (another sync was running,
 * the server was unavailable or locked) and changed nothing
 */
export type TSyncOutcome = 'done' | 'failed' | 'skipped'

// register Adapters
AdapterFactory.register('linkwarden', async() => (await import('./adapters/Linkwarden')).default)
AdapterFactory.register('karakeep', async() => (await import('./adapters/Karakeep')).default)
AdapterFactory.register('nextcloud-folders', async() => (await import('./adapters/NextcloudBookmarks')).default)
AdapterFactory.register('nextcloud-bookmarks', async() => (await import('./adapters/NextcloudBookmarks')).default)
AdapterFactory.register('webdav', async() => (await import('./adapters/WebDav')).default)
AdapterFactory.register('git', async() => (await import('./adapters/Git')).default)
AdapterFactory.register('google-drive', async() => (await import('./adapters/GoogleDrive')).default)
AdapterFactory.register('dropbox', async() => (await import('./adapters/Dropbox')).default)
AdapterFactory.register('s3', async() => (await import('./adapters/S3')).default)
AdapterFactory.register('fake', async() => (await import('./adapters/Fake')).default)
AdapterFactory.register(
  'fake-nc-bookmarks',
  async() => (await import('./adapters/FakeNcBookmarks')).default
)
AdapterFactory.register(
  'fake-file-snapshot',
  async() => (await import('./adapters/FakeFileSnapshot')).default
)

// 2h
const LOCK_TIMEOUT = 1000 * 60 * 60 * 2

// Failures worth retrying that don't derive from TransientError: a locked or
// rejected upload (E037, E044) and a remote file that couldn't be read or
// parsed (E034, E047).
const RETRYABLE_ERROR_CODES = [
  new ResourceLockedError().code,
  new GitPushError('').code,
  new FileUnreadableError().code,
  new XbelParseError().code,
]

const dataLock = new AsyncLock()
const continuationLock = new AsyncLock()
const accountLock = new AsyncLock()

/**
 * The bookkeeping of one running installation: where the last sync got to, and
 * how it went. None of it means anything in a different profile, and carrying it
 * over breaks the imported profile in ways that are hard to see -- a stale
 * `error` keeps the scheduler from ever picking the profile up, a `syncing` flag
 * left over from an export taken mid-sync makes sync() bail out every time, and
 * an old `lastSync` immediately flags the profile as out of date.
 */
const VOLATILE_ACCOUNT_DATA = ['syncing', 'scheduled', 'error', 'isTransientError', 'errorCount', 'lastSync', 'lastAttempt', 'pendingChanges', 'lastCheck', 'checkScheduled', 'ignoredBookmarks', 'rematchTabs', 'lastBackupAt', 'backupError'] as const

function stripVolatileData(data: IAccountData): IAccountData {
  const cleanData = {...data}
  for (const key of VOLATILE_ACCOUNT_DATA) {
    delete cleanData[key]
  }
  return cleanData
}

export default class Account {
  static cache = {}
  static singleton : IAccount

  static async getAccountClass(): Promise<IAccount> {
    if (this.singleton) {
      return this.singleton
    }
    if (IS_BROWSER) {
      this.singleton = (await import('./browser/BrowserAccount')).default
    } else {
      this.singleton = (await import('./native/NativeAccount')).default
    }
    return this.singleton
  }

  static async get(id:string):Promise<Account> {
    return accountLock.acquire(id, async() => {
      if (this.cache[id]) {
        await this.cache[id].updateFromStorage()
        return this.cache[id]
      }
      const account = await (await this.getAccountClass()).get(id)
      this.cache[id] = account
      return account
    })
  }

  static async create(data: IAccountData):Promise<Account> {
    return (await this.getAccountClass()).create(data)
  }

  static async import(accounts:IAccountData[]):Promise<string[]> {
    const ids = []
    for (const accountData of accounts) {
      const account = await this.create({
        ...stripVolatileData(accountData),
        // OAuth refresh tokens are bound to the client_id that issued them, which
        // differs between the browser extension and the mobile app, so an imported
        // token would only ever yield E018. Make the user log in again instead.
        ...(isOAuthAccount(accountData) && {refreshToken: null}),
      })
      ids.push(account.id)
    }
    return ids
  }

  static async export(accountIds:string[]):Promise<IAccountData[]> {
    return (await Promise.all(
      accountIds.map(id => Account.get(id))
    )).map(a => stripVolatileData(a.getData()))
      // Don't write OAuth refresh tokens into a file that people hand around and
      // attach to bug reports: they are live credentials and importing them is a
      // no-op anyway, since they're only valid for the platform that issued them.
      .map(data => isOAuthAccount(data) ? {...data, refreshToken: null} : data)
  }

  public id: string
  public syncing: boolean
  // Test-only hook: invoked with each freshly created sync process so benchmark
  // tests can configure a deterministic, count-based interrupt.
  public onSyncProcessCreated: ((syncProcess: DefaultSyncProcess) => void) | null = null
  protected syncProcess: DefaultSyncProcess
  protected storage: IAccountStorage
  protected server: TAdapter
  protected localTree: TLocalTree
  protected localTabs: TLocalTree
  protected lockTimeout: number

  private localCachingResource: CachingTreeWrapper
  // The check for pending changes that is running, if any (see detectChanges)
  private checkPromise: Promise<IPendingChanges|null|undefined> | null = null

  constructor(id:string, storageAdapter:IAccountStorage, serverAdapter: TAdapter, treeAdapter:TLocalTree) {
    this.server = serverAdapter
    this.id = id
    this.storage = storageAdapter
    this.localTree = treeAdapter
    this.lockTimeout = LOCK_TIMEOUT
    this.localCachingResource = null
  }

  async delete():Promise<void> {
    await this.storage.deleteAccountData()
  }

  /**
   * Throw away everything the account synced so far: cache, mappings and the
   * continuation a failed sync left behind. Only an explicit reset does this
   * (see the failure path in sync()); the next sync starts from scratch.
   */
  async reset():Promise<void> {
    await this.storage.initCache()
    await this.storage.initMappings()
    await this.clearContinuation()
  }

  getLabel():string {
    return this.server.getLabel()
  }

  getData():IAccountData {
    const data = {
      enabled: false,
      localRoot: null,
      strategy: 'default' as TAccountStrategy,
      syncInterval: 15,
      syncOnStartupEnabled: false,
      nestedSync: false,
      failsafe: true,
      allowNetwork: false,
      label: '',
      errorCount: 0,
      clickCountEnabled: false,
      // Must be present for the options UI: `v-bind.sync` assigns the
      // account data's properties directly, and Vue 2 doesn't notice a
      // property that wasn't there when the object was made reactive
      notifyOnly: false,
      notificationsEnabled: false,
      // Off for profiles from before the option existed: turning it on drops
      // the pinned tabs from the server (see LocalTabs#ignorePinnedTabs).
      // New tab profiles get it on (NewAccount.vue)
      ignorePinnedTabs: false,
      backups: false,
      ...this.server.getData()
    }
    if (!('syncIntervalEnabled' in data) && 'enabled' in data) {
      data.syncIntervalEnabled = data.enabled
    }
    if (!IS_BROWSER) {
      data.syncIntervalEnabled = false
    }
    if ('type' in data && data.type === 'nextcloud-folders') {
      data.type = 'nextcloud-bookmarks'
    }
    return data
  }

  async getResource():Promise<OrderFolderResource<typeof ItemLocation.LOCAL>> {
    return this.localTree
  }

  async getServer():Promise<TAdapter> {
    return this.server
  }

  async setData(data:Partial<IAccountData>):Promise<void> {
    await dataLock.acquire(this.id, async() => {
      const current = this.server.getData()
      const d = {...current, ...data}
      // A new passphrase may migrate the file to E2EE again; see
      // CachingAdapter#decryptFile. Ask the adapter where it keeps the
      // passphrase: `password` is the E2EE passphrase on Dropbox and Google
      // Drive, but the login on WebDAV and S3, whose change must not disarm this
      if ('passphraseOf' in this.server) {
        const passphraseOf = (data:Partial<IAccountData>) => (this.server as any).passphraseOf(data) || ''
        if (passphraseOf(d) !== passphraseOf(current)) {
          d.e2eeFile = null
        }
      }
      await this.storage.setAccountData(d, null)
      this.server.setData(d)
    })
  }

  /**
   * Remember that this profile has seen its bookmarks file encrypted, so that
   * the adapter refuses it in plaintext from now on (CachingAdapter#decryptFile)
   */
  private async persistEncryptedFile():Promise<void> {
    if (!('getConfirmedEncryptedFile' in this.server)) return
    const file = (this.server as any).getConfirmedEncryptedFile()
    if (file && file !== this.getData().e2eeFile) {
      await this.setData({ e2eeFile: file })
    }
  }

  /**
   * Remember what the last commit did about backups: when the newest backup
   * was made (so the next syncs of the day needn't look), or why it failed
   */
  private async persistBackupStatus():Promise<void> {
    if (!('getBackupStatus' in this.server)) return
    const status = (this.server as unknown as BackupResource).getBackupStatus()
    if (!status) return
    const data: Partial<IAccountData> = {
      backupError: status.error ? await Account.stringifyError(status.error) : null,
    }
    if (typeof status.lastBackupAt === 'number' && Number.isFinite(status.lastBackupAt)) {
      data.lastBackupAt = status.lastBackupAt
    }
    await this.setData(data)
  }

  async updateFromStorage():Promise<void> {
    throw new Error('Not implemented')
  }

  async tracksBookmark(localId:string):Promise<boolean> {
    if (!(await this.isInitialized())) return false
    const mappings = await this.storage.getMappings()
    const snapshot = mappings.getSnapshot()
    const foundBookmark = Object.keys(snapshot.LocalToServer.bookmark).some(
      (id) => String(localId) === String(id)
    )
    const foundFolder = Object.keys(snapshot.LocalToServer.folder).some(
      (id) => String(localId) === String(id)
    )
    return foundBookmark || foundFolder
  }

  async init():Promise<void> {
    throw new Error('Not implemented')
  }

  async isInitialized():Promise<boolean> {
    throw new Error('Not implemented')
  }

  /**
   * The backups of this profile's bookmarks file, newest first (file-based
   * adapters only, see FileBackups)
   */
  async listBackups(): Promise<IBackupInfo[]> {
    if (!('listBackups' in this.server)) {
      return []
    }
    return (this.server as unknown as BackupResource).listBackups()
  }

  /**
   * Make a backup the profile's bookmarks again, on the server and here: a
   * server-to-local sync whose server side is the backup. The file it
   * replaces is backed up first. Like any sync, it reports failure in the
   * account's `error`.
   */
  async restoreBackup(backupId: string): Promise<IRestoreResult> {
    return this.toRestoreResult(await this.sync('slave', false, { restoreBackup: backupId }))
  }

  /** What the outcome of a restore's sync tells the user */
  toRestoreResult(outcome: TSyncOutcome): IRestoreResult {
    if (outcome === 'done') return { restored: true }
    if (outcome === 'failed') return { restored: false, error: this.getData().error || undefined }
    return { restored: false }
  }

  /**
   * @param options.restoreBackup - restore this backup (see restoreBackup)
   */
  async sync(strategy?:TAccountStrategy, forceSync = false, options: { restoreBackup?: string } = {}):Promise<TSyncOutcome> {
    let mappings: Mappings
    let outcome: TSyncOutcome = 'done'
    try {
      if (this.getData().syncing || this.syncing) return 'skipped'
      // Claim the sync before the first await. Account.get() hands out one
      // shared instance per profile, and a second sync() slipping in while this
      // one is still checking availability would share localCachingResource with
      // it: whichever finishes first nulls it below, and the other then builds
      // its sync process on null ("localTree is not initialized"), failing
      // with an error that re-init()s the account -- wiping the cache and
      // mappings the first one just stored. Tab sync, which schedules a sync for
      // every burst of tab events, ran into this all the time.
      this.syncing = true

      if (this.checkPromise) {
        // A check for pending changes is running: it shares the adapter with
        // us, so let it finish first. The user's sync must not be dropped over
        // it, and a check never starts while we are claimed.
        Logger.log('Waiting for the running check for changes to finish')
        await this.checkPromise.catch(() => { /* reported by the check */ })
      }

      if (!(await this.server.isAvailable()) || !(await (await this.getResource()).isAvailable())) {
        this.syncing = false
        return 'skipped'
      }

      this.localCachingResource = new CachingTreeWrapper(await this.getResource(), this.storage.getCacheStore())

      Logger.log('Starting sync process for account ' + this.getLabel())
      await this.setData({ syncing: 0.05, scheduled: false, error: null, lastAttempt: Date.now() })

      if (!(await this.isInitialized())) {
        await this.init()
      }

      if (IS_BROWSER) {
        const newPath = await (await import('./browser/BrowserTree')).default.getPathFromLocalId(this.getData().localRoot)
        const oldPath = this.getData().rootPath
        if (oldPath && newPath !== oldPath) {
          throw new UnexpectedFolderPathError(oldPath, newPath)
        }
      }

      if (this.server.onSyncStart) {
        // A restore writes the server file, unlike any other slave sync
        const needLock = (strategy || this.getData().strategy) !== 'slave' || Boolean(options.restoreBackup)
        let status
        try {
          Logger.log('Calling onSyncStart')
          status = await this.server.onSyncStart(needLock, forceSync)
        } catch (e) {
          // Resource locked
          if (e.code === 37) {
            // We got a resource locked error
            if (this.getData().lastSync < Date.now() - this.lockTimeout || forceSync) {
              // but if we've been waiting for the lock for more than 2h
              // start again without locking the resource
              Logger.log('Calling onSyncStart, forcing sync')
              status = await this.server.onSyncStart(false, true)
            } else if (options.restoreBackup) {
              // A restore is not tried again later like a sync: the retry
              // would be a plain server-to-local sync, replacing the local
              // bookmarks with the current file instead of the backup. Fail it
              // instead, for the user to try again.
              throw e
            } else {
              await this.setData({
                error: null,
                syncing: false,
                scheduled: strategy || this.getData().strategy
              })
              this.syncing = false
              Logger.log(
                'Resource is locked, trying again soon'
              )
              await Logger.persist()
              return 'skipped'
            }
          } else {
            throw e
          }
        }
        await this.persistEncryptedFile()
        if (status === false) {
          // The server lost what it had. A continuation from the old server
          // state may be younger than the file reset and must not be resumed
          // after its cache and mappings are initialized again.
          await this.clearContinuation()
          await this.init()
        }
      }

      if (options.restoreBackup) {
        if (!('restoreBackup' in this.server)) {
          throw new Error('This profile keeps no backups')
        }
        // A continuation left over from an earlier run must not be resumed in
        // place of the restore
        await this.clearContinuation()
        await (this.server as unknown as BackupResource).restoreBackup(options.restoreBackup)
      }

      // main sync steps:

      Logger.log('Fetching mappings')
      mappings = await this.storage.getMappings()
      Logger.log('Fetched mappings')

      Logger.log('Fetching cache')
      let cacheTree = await this.storage.getCache()
      // The bookmarks the server would refuse were never on it, so they must be
      // no part of the tree the scanner diffs against the local one -- which
      // prepareSync filters the same way. The cache used to be filtered as it
      // was written; it is rows now and holds the tree as it is, so this is
      // where it happens.
      filterUnacceptedBookmarks(cacheTree, (bm) => this.server.acceptsBookmark(bm))
      Logger.log('Fetched cache')

      if (this.getData().rematchTabs) {
        ({ cacheTree, mappings } = await this.rematchRestoredTabs(cacheTree, mappings, true))
      }

      Logger.log('Fetching pending continuation')
      let continuation = null
      try {
        continuation = await this.storage.getCurrentContinuation()
        Logger.log('Fetched pending continuation')
      } catch (e) {
        // A continuation we can't read -- a corrupt row, IndexedDB gone away
        // under us -- is as good as none, just like one that fails to load
        // below. Letting this through would fail the sync with an error that
        // re-initializes the account, wiping its cache and mappings over it.
        // Whatever is left in storage is superseded by the next persist, or
        // cleared when this sync completes.
        Logger.log('Failed to fetch pending continuation. Continuing with normal sync', e)
      }

      if (typeof continuation !== 'undefined' && continuation !== null) {
        try {
          Logger.log('Attempting to load pending continuation')

          if (!this.localCachingResource) {
            throw new Error('localCachingResource not initialized')
          }
          if (!this.server) {
            throw new Error('server not initialized')
          }

          this.syncProcess = await DefaultSyncProcess.fromJSON(
            mappings,
            this.localCachingResource,
            this.server,
            async(progress, actionDone) => {
              await this.progressCallback(progress, actionDone)
            },
            continuation
          )
          Logger.log('Loaded pending continuation')
        } catch (e) {
          continuation = null
          if (e.message) Logger.log(e.message)
          Logger.log('Failed to load pending continuation. Continuing with normal sync')
        }
      }

      if (typeof continuation === 'undefined' || continuation === null || !continuationMatchesStrategy(continuation, strategy) || Date.now() - continuation.createdAt > 1000 * 60 * 30) {
        // If there is no pending continuation, we just sync normally
        // Same if the pending continuation was overridden by a different strategy
        // same if the continuation is older than half an hour. We don't want old zombie continuations

        const { strategyClass, direction } = Account.chooseStrategy(strategy || this.getData().strategy, cacheTree)

        Logger.log('Creating new sync process')
        this.syncProcess = new strategyClass(
          mappings,
          this.localCachingResource,
          this.server,
          async(progress, actionsDone?) => {
            await this.progressCallback(progress, actionsDone)
          }
        )
        this.syncProcess.setCacheTree(cacheTree)
        if (direction) {
          this.syncProcess.setDirection(direction)
        }
        if (options.restoreBackup) {
          this.syncProcess.setSkipFailsafe()
        }
      } else {
        // if there is a pending continuation, we resume it (see construction above)
        Logger.log('Found existing persisted pending continuation. Resuming last sync')
        // When resuming a continuation, the CachingTreeWrapper is usually not initialized yet, because the localTree is
        // set from the persisted continuation
        Logger.log('Fetching local bookmarks tree')
        this.syncProcess.setCacheTree(cacheTree)
        // Allow Caching of the local tree
        await this.localCachingResource.getBookmarksTree()
      }

      if (this.onSyncProcessCreated) {
        this.onSyncProcessCreated(this.syncProcess)
      }

      Logger.log('Starting sync process')
      await this.syncProcess.sync()
      Logger.log('Ended sync process')

      await this.setData({ scheduled: false, syncing: 1 })

      // The sync committed the server plan before its local plan (see
      // SyncProcess#commitServer), so for a staged backend (WebDAV, Google
      // Drive, ...) the server already has the changes and onSyncComplete only
      // releases the lock. Should a strategy ever finish without committing,
      // it commits as a fallback rather than drop what the adapter still has
      // to write (derived ids, an encryption migration).
      if (this.server.onSyncComplete) {
        Logger.log('Calling onSyncComplete')
        await this.server.onSyncComplete(!this.syncProcess.hasCommittedServer())
      }
      await this.persistEncryptedFile()
      await this.persistBackupStatus()

      // update cache
      Logger.log('Storing cache')
      // Read before storing: a change landing during the write has to leave the
      // cache dirty
      const cacheRevision = this.localCachingResource.getCacheRevision()
      await this.localCachingResource.saveCache((bm) => this.server.acceptsBookmark(bm))
      this.localCachingResource.markCachePersisted(cacheRevision)

      // A copy of our own for Mappings#gc below, which indexes and walks it as
      // a tree. This runs once per sync, so the extra copy doesn't matter here.
      const cache = await this.localCachingResource.getCacheTree()
      this.syncProcess.filterOutUnacceptedBookmarks(cache)

      if (mappings) {
        // Remove superfluous items from mappings
        // as we don't remove items immediately for anymore (for Atomic adapters), due to possible interrupts
        Logger.log('Removing superfluous mappings')
        // For atomic adapters the in-memory cache is a complete, post-sync server tree, so we
        // can also drop mappings whose remote counterpart no longer exists. Non-atomic adapters
        // return a sparse tree from getBookmarksTree(); using it for GC would erroneously drop
        // mappings for unloaded items, so we skip the remote-side check there.
        let serverTree
        if (this.server.isAtomic()) {
          try {
            serverTree = await this.server.getBookmarksTree()
          } catch (e) {
            Logger.log('Could not fetch server tree for mapping GC, skipping remote-side cleanup', e)
          }
        }
        await mappings.gc(cache, serverTree)
        // store mappings
        Logger.log('Storing mappings')
        await mappings.persist()
      }

      this.syncing = false

      // A resumed run didn't read the local tree, so it can't tell; the count
      // of the run it resumed stays
      const ignoredBookmarks = this.syncProcess.getIgnoredBookmarksCount()
      await this.setData({
        error: null,
        errorCount: 0,
        syncing: false,
        scheduled: false,
        lastSync: Date.now(),
        // Whatever a check found has been synced now
        pendingChanges: null,
        checkScheduled: false,
        ...(typeof ignoredBookmarks === 'number' ? { ignoredBookmarks } : {}),
      })

      await this.clearContinuation()

      Logger.log(
        'Successfully ended sync process for account ' + this.getLabel()
      )
    } catch (e) {
      console.log(e)
      const message = await Account.stringifyError(e)

      // Catch MappingFailureError and gracefully resume with reset cache
      if (matchAllErrors(e, e => e.code === 48)) {
        Logger.log('Caught MappingFailureError: Gracefully resuming with reset cache and forceSync:true')
        // Clear the syncing flag first: init() can fail (e.g. when the local
        // folder went away mid-sync) and a profile that is stuck on syncing:true
        // never syncs again.
        this.syncProcess = null
        this.localCachingResource = null
        await this.setData({ syncing: false })
        this.syncing = false
        await this.init()
        await this.clearContinuation()
        return this.sync(strategy, true, options)
      }
      outcome = 'failed'

      console.error('Syncing failed with', message)
      Logger.log('Syncing failed with', message)

      if (this.server.onSyncFail) {
        try {
          await this.server.onSyncFail()
        } catch (e) {
          console.log(e)
          Logger.log('onSyncFail failed with ', e)
        }
      }
      // The commit may have backed up the file before the sync failed
      try {
        await this.persistBackupStatus()
      } catch (e) {
        Logger.log('Failed to store the backup status', e)
      }

      // A failure only keeps the cache, mappings and continuation when it is
      // worth retrying from where it stopped: re-initializing empties them,
      // and the next sync then takes every item for a new one -- resurrecting
      // deletions and duplicating items. Anything else is cleared and re-init()ed.
      const keepsContinuation = !matchAllErrors(e, e => ![
        new InterruptedSyncError().code,
        new NetworkError().code,
        // Don't throw away cache and mappings over a folder that may well come
        // back -- and init() would only throw this same error again anyway.
        new LocalFolderNotFoundError().code,
        new ServersideAdditionFailsafeError(0).code,
        new ServersideDeletionFailsafeError(0).code,
        new ClientsideAdditionFailsafeError(0).code,
        new ClientsideDeletionFailsafeError(0).code,
        // Truly transient file-backend errors: a locked or rejected upload, a
        // file that couldn't be read or parsed, or one another client changed
        // under us. Resuming from the persisted continuation recovers.
        new GitPushError('').code,
        new FileUnreadableError().code,
        new XbelParseError().code,
        new ResourceLockedError().code,
        new RemoteFileChangedError().code,
      ].includes(e.code) && (!isTest() || e.code !== 26))

      if (keepsContinuation) {
        await this.persistFinalProgress()
      }

      this.syncing = false

      const isTransient = matchAllErrors(e, isTransientFailure)

      await this.setData({
        error: message,
        isTransientError: isTransient,
        errorCount: this.getData().errorCount + 1,
        syncing: false,
        scheduled: false,
      })
      // A restore that failed before its commit -- a backup that can't be
      // read, decrypted or backed up first, a backup another device has pruned
      // -- has written nothing: nothing is persisted before the commit (see
      // canPersistProgress), so the cache and mappings are still those of the
      // last sync. Re-initializing would throw them away for nothing, and the
      // next sync would then merge, resurrecting items removed elsewhere.
      const restoreAborted = Boolean(options.restoreBackup) && !this.syncProcess?.hasCommittedServer()
      if (!keepsContinuation && !restoreAborted) {
        await this.clearContinuation()
        await this.init()
      }
    }

    this.syncProcess = null
    this.localCachingResource = null
    await Logger.persist()
    return outcome
  }

  private static chooseStrategy(strategy: TAccountStrategy, cacheTree: Folder<typeof ItemLocation.LOCAL>): {
    strategyClass: typeof DefaultSyncProcess|typeof MergeSyncProcess|typeof UnidirectionalSyncProcess,
    direction?: TItemLocation
  } {
    switch (strategy) {
      case 'slave':
        Logger.log('Using "merge slave" strategy (no cache available)')
        return { strategyClass: UnidirectionalSyncProcess, direction: ItemLocation.LOCAL }
      case 'overwrite':
        Logger.log('Using "merge overwrite" strategy (no cache available)')
        return { strategyClass: UnidirectionalSyncProcess, direction: ItemLocation.SERVER }
      default:
        if (!cacheTree.children?.length) {
          Logger.log('Using "merge default" strategy (no cache available)')
          return { strategyClass: MergeSyncProcess }
        }
        Logger.log('Using "default" strategy')
        return { strategyClass: DefaultSyncProcess }
    }
  }

  /**
   * Finds out what the next sync would do, without doing any of it (#2403):
   * plans a sync with the profile's strategy, stops before executing the plan
   * and stores how many changes it found as `pendingChanges`.
   *
   * Nothing may be persisted here but the account data: the mappings the
   * planning touched, the cache, the continuation all stay as the last sync
   * left them. The server isn't locked -- a check doesn't write to it, and a
   * lock would keep other devices from syncing for as long as the check takes
   * -- and onSyncComplete isn't called: nothing was committed, and for a
   * staged adapter it would upload whatever it had staged.
   * A profile that never synced isn't planned at all: without a cache every
   * single item would count as a change.
   *
   * @returns the pending changes (null if there are none), or undefined if
   *   the check didn't run or failed
   */
  async detectChanges(): Promise<IPendingChanges|null|undefined> {
    if (this.getData().syncing || this.syncing || this.checkPromise) return undefined
    const check = this.runCheck()
    this.checkPromise = check
    try {
      return await check
    } finally {
      this.checkPromise = null
    }
  }

  private async runCheck(): Promise<IPendingChanges|null|undefined> {
    let serverStarted = false
    try {
      if (!(await this.server.isAvailable()) || !(await (await this.getResource()).isAvailable())) {
        return undefined
      }

      Logger.log('Checking account ' + this.getLabel() + ' for pending changes')
      await this.setData({ checkScheduled: false, lastAttempt: Date.now() })

      const strategy = this.getData().strategy
      let pendingChanges: IPendingChanges|null

      if (!(await this.isInitialized())) {
        pendingChanges = { local: 0, server: 0, initial: true }
      } else {
        if (IS_BROWSER) {
          const newPath = await (await import('./browser/BrowserTree')).default.getPathFromLocalId(this.getData().localRoot)
          const oldPath = this.getData().rootPath
          if (oldPath && newPath !== oldPath) {
            throw new UnexpectedFolderPathError(oldPath, newPath)
          }
        }

        let cacheTree = await this.storage.getCache()
        filterUnacceptedBookmarks(cacheTree, (bm) => this.server.acceptsBookmark(bm))
        let mappings = await this.storage.getMappings()
        if (this.getData().rematchTabs) {
          // In memory only: a check persists nothing (the sync does this again)
          ({ cacheTree, mappings } = await this.rematchRestoredTabs(cacheTree, mappings, false))
        }

        let serverReset = false
        if (this.server.onSyncStart) {
          serverStarted = true
          serverReset = (await this.server.onSyncStart(false, false)) === false
        }

        const { strategyClass, direction } = Account.chooseStrategy(strategy, cacheTree)
        if (serverReset || strategyClass === MergeSyncProcess) {
          // The server lost what it had (a sync would init() the account) or
          // the profile never synced: a sync starts from scratch either way
          pendingChanges = { local: 0, server: 0, initial: true }
        } else {
          // Not storage.getCacheStore(): nothing of this may reach the stored cache
          const localTree = new CachingTreeWrapper(await this.getResource())
          const syncProcess = new strategyClass(mappings, localTree, this.server, async() => { /* persists nothing */ })
          syncProcess.setCacheTree(cacheTree)
          if (direction) {
            syncProcess.setDirection(direction)
          }
          syncProcess.setPlanOnly()
          await syncProcess.sync()
          const { local, server } = syncProcess.getPendingChanges()
          pendingChanges = local || server ? { local, server } : null
        }
      }

      Logger.log('Pending changes for account ' + this.getLabel() + ': ' + JSON.stringify(pendingChanges))
      await this.setData({
        pendingChanges,
        lastCheck: Date.now(),
        error: null,
        errorCount: 0,
      })
      return pendingChanges
    } catch (e) {
      console.log(e)
      const message = await Account.stringifyError(e)
      Logger.log('Checking for changes failed with', message)
      const isTransient = matchAllErrors(e, isTransientFailure)
      await this.setData({
        error: message,
        isTransientError: isTransient,
        errorCount: this.getData().errorCount + 1,
      })
      return undefined
    } finally {
      if (serverStarted && this.server.onSyncFail) {
        // Not onSyncComplete: a check commits nothing (and for a staged
        // adapter it would upload whatever it had staged). This only stops the
        // lock refresh and cleans up; the lock we didn't take is left alone,
        // every adapter only frees one it holds itself.
        try {
          await this.server.onSyncFail()
        } catch (e) {
          Logger.log('Cleaning up after checking for changes failed with', e)
        }
      }
      await Logger.persist()
    }
  }

  static async stringifyError(er:any):Promise<string> {
    return (await this.getAccountClass()).stringifyError(er)
  }

  async cancelSync():Promise<void> {
    if (!this.syncing) return
    if (self.constructor.name !== 'ServiceWorkerGlobalScope' && window.location.toString().includes('background.html')) {
      // If we're running in a static background page
      // reload
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-ignore
      window.location = window.location.toString()
    }
    this.server.cancel()
    this.getResource().then(resource => resource.cancel())
    if (this.syncProcess) {
      await this.syncProcess.cancel()
    }
  }

  /**
   * Drop the stored continuation, under the same lock the persists in
   * progressCallback take.
   *
   * The throttled progress callback is fire-and-forget, and it checks `syncing`
   * before it writes rather than after, so one of its writes can still be in
   * flight by the time we get here. Were the clear to go unlocked, that write
   * could land after it and leave a finished sync's continuation behind, for
   * the next sync to resume and execute its actions a second time.
   */
  /**
   * The browser was restarted (see BrowserController#onStartup): carry the
   * tab profile's cache and mappings over to the ids of the restored session
   * (see TabRematch). Runs at the first sync after the start rather than at
   * the start itself, when the browser is still busy restoring the session.
   *
   * @param persist whether to store the result; a check for changes mustn't
   */
  private async rematchRestoredTabs(
    cacheTree: Folder<typeof ItemLocation.LOCAL>,
    mappings: Mappings,
    persist: boolean
  ): Promise<{ cacheTree: Folder<typeof ItemLocation.LOCAL>, mappings: Mappings }> {
    const resource = await this.getResource()
    if (!(await resource.isUsingBrowserTabs?.())) {
      if (persist) await this.setData({ rematchTabs: false })
      return { cacheTree, mappings }
    }
    const restored = await resource.getBookmarksTree()
    const match = matchRestoredTabs(cacheTree, restored)
    const newCacheTree = rekeyCache(cacheTree, match)
    const newMappings = new Mappings(this.storage, rekeyMappings(mappings.getSnapshot(), match))
    Logger.log(
      'Browser was restarted: found ' + (match.folders.size - 1) + ' windows and groups and ' +
      match.bookmarks.size + ' tabs of ' + cacheTree.count() + ' cached items in the restored session'
    )
    if (persist) {
      // A continuation names the ids of the old session
      await this.clearContinuation()
      const cacheStore = this.storage.getCacheStore()
      await cacheStore.setTree(newCacheTree)
      await cacheStore.save(newCacheTree, (bm) => this.server.acceptsBookmark(bm))
      await newMappings.persist()
      await this.setData({ rematchTabs: false })
    }
    return { cacheTree: newCacheTree, mappings: newMappings }
  }

  private async clearContinuation(): Promise<void> {
    await continuationLock.acquire(this.id, async() => {
      await this.storage.setCurrentContinuation(null)
    })
  }

  private async progressCallback(progress: number, actionsDone: number) {
    if (!this.syncing) {
      return
    }
    await this.setData({ syncing: progress })
    if (!this.syncProcess) {
      return
    }
    if (actionsDone) {
      await this.persistProgress()
    }
  }

  /**
   * Persist where a failed sync got to, for the next one to resume from.
   *
   * The ticks that persist the progress otherwise are throttled (up to 10s
   * apart, see progressInterval) and the last one is dropped with the failure,
   * yet the sync goes on executing actions in between -- and the executors
   * even wait for a mutation that was in flight when it failed (see
   * SyncProcess#raceWithCancellation). Unless the continuation catches up with
   * those, the resumed sync finds them still in its plan and executes them a
   * second time, which on a non-atomic server means duplicates.
   *
   * Whether this is allowed at all is canPersistProgress's call: nothing is
   * written before a staged backend's commit (and nothing at all while server
   * reorders are executed but not committed), and after it the cache, mappings
   * and continuation describe state the server has.
   */
  private async persistFinalProgress(): Promise<void> {
    if (!this.syncProcess || !this.server || !this.canPersistProgress()) {
      return
    }
    if (!this.syncProcess.getActionsDone()) {
      // Nothing executed since the sync started (or resumed): the stored
      // continuation, if any, is still accurate
      return
    }
    try {
      Logger.log('Persisting the progress of the failed sync')
      await this.persistProgress()
    } catch (e) {
      // Don't let this mask the error the sync failed with
      Logger.log('Could not persist the progress of the failed sync', e)
    }
  }

  /**
   * Whether the state this run has produced so far may be written down.
   *
   * For a server that stages its changes until onSyncCommit, nothing may be
   * persisted before that commit: the mappings, the continuation and the cache
   * would all claim changes the server never accepted. Once it has been
   * committed, persisting is not just safe but necessary: a sync that fails in
   * the local plan then resumes from the last local action instead of trying
   * the committed server work again.
   *
   * The server reorders are a window of their own for a staged backend: they
   * leave their diff as they are executed, but only the commit that follows
   * the drain makes them durable. A continuation written in between would have
   * dropped them, and a resume would never order the server again. A server
   * that applies every action immediately has them already, so recording them
   * there is fine.
   *
   * A server that applies every action immediately is persisted throughout.
   * An atomic one without a commit hook (the fake server, and any adapter that
   * predates onSyncCommit) keeps the old behaviour and writes only on success.
   */
  private canPersistProgress(): boolean {
    if (!this.syncProcess) {
      return false
    }
    const stagesServerChanges = typeof this.server.onSyncCommit === 'function'
    if (stagesServerChanges && this.syncProcess.hasPendingServerReorders()) {
      return false
    }
    if (stagesServerChanges) {
      return this.syncProcess.hasCommittedServer()
    }
    return !this.server.isAtomic()
  }

  /** Persist cache, continuation and mappings as they are now */
  private async persistProgress(): Promise<void> {
    const mappings = this.syncProcess.getMappingsInstance()
    if (!this.localCachingResource) {
      return
    }
    if (!this.canPersistProgress()) {
      // An atomic server takes none of this run's changes before its commit,
      // and a sync that fails or is killed before then leaves it as it was. The
      // cache and mappings are the common ancestor of both sides, so persisting
      // them now would record local changes as synced that the server never
      // got: the next sync would see a new local bookmark missing from the
      // server and remove it locally, and restore a locally removed one from
      // the server (#2362). Left as they were, the changes this run did make
      // locally merely show up as changes on both sides next time.
      //
      // For a staged file backend the same holds until onSyncCommit; after it,
      // the cache and the mappings describe state the server has, and the
      // continuation has to record how far the local plan got.
      return
    }
    // A non-atomic server keeps every action as it is executed, so the cache
    // has to advance with the mappings and the continuation. Written only on
    // successful sync completion (see sync()), a long run of interrupted syncs
    // left the stored cache stale, so the next fresh sync re-saw already-synced
    // items as new creations and re-created them on the server -- accumulating
    // duplicate folders whose mappings then collided (MappingFailureError ->
    // reset+forceSync -> divergence).
    // Nothing has touched the cache since we last wrote it, so there is
    // nothing to hand to the store. Plenty of a sync (loading, diffing,
    // reconciling, and every action that only concerns the server) changes no
    // local item at all.
    if (this.localCachingResource.isCacheDirty()) {
      Logger.log('persistProgress: Persisting cache')
      // Read before storing: a change landing while the write is in flight
      // has to leave the cache dirty for the next tick
      const revision = this.localCachingResource.getCacheRevision()
      // What this costs is what the sync has changed since the last tick --
      // the cache used to be serialized and written whole here, which for a
      // large account was megabytes of JSON several times a minute (see
      // ICacheStore).
      await this.localCachingResource.saveCache((bm) => this.server.acceptsBookmark(bm))
      this.localCachingResource.markCachePersisted(revision)
    } else {
      Logger.log('persistProgress: Cache unchanged since the last tick, not persisting')
    }
    if (!this.server.isAtomic() || typeof this.server.onSyncCommit === 'function') {
      // An update only carries what has changed since the last persist, so
      // two of them must not be built and written in parallel -- the sync
      // interrupt persists un-throttled while a throttled persist may still
      // be in flight, and an older update landing last would put the actions
      // executed in between back into their plan, to be executed twice by the
      // sync that resumes from it.
      await continuationLock.acquire(this.id, async() => {
        Logger.log('persistProgress: Serializing continuation')
        // Only what has changed since the last persist -- during execution that
        // is the handful of actions that have moved from their plan to the done
        // plan, rather than the whole sync plan, which is most of this account's
        // bookmarks and used to be serialized here on every single tick.
        const incremental = await this.storage.canPersistContinuationIncrementally()
        const update = await this.syncProcess.toContinuationUpdateAsync({ full: !incremental })
        if (!this.syncing) {
          return
        }
        if (!this.syncProcess) {
          return
        }
        // Asked again: canPersistProgress held when this tick started, but a
        // tick waits here for the lock and the update yields while it is
        // built. If the server reorders started meanwhile, they may already
        // be drained from their diff without being committed, and an update
        // built from it would drop them for good should the commit fail.
        if (!this.canPersistProgress()) {
          Logger.log('persistProgress: Persistence was suspended meanwhile, not persisting the continuation')
          return
        }
        Logger.log('persistProgress: Persisting continuation')
        try {
          await this.storage.updateCurrentContinuation(update)
          // Only now that the write has gone through: anything that isn't
          // acknowledged here is simply written again with the next update
          this.syncProcess.markContinuationPersisted(update)
        } catch (e) {
          // Letting this through takes the rest of the tick with it -- the
          // mappings below included, which would then fall out of step with
          // the cache that was just persisted, the very divergence that
          // persisting the cache here exists to prevent. The update isn't
          // acknowledged, so the next tick offers it again -- by which time
          // the storage has had its chance to fall back to one that works.
          Logger.log('persistProgress: Could not persist continuation', e)
        }
      })
    }
    Logger.log('persistProgress: Persisting mappings')
    await mappings.persist()
  }

  static async getAllAccounts():Promise<Account[]> {
    return (await this.getAccountClass()).getAllAccounts()
  }

  static async getAccountsContainingLocalId(localId:string, ancestors:string[], allAccounts:Account[]):Promise<Account[]> {
    return (await this.getAccountClass()).getAccountsContainingLocalId(localId, ancestors, allAccounts)
  }
}

/**
 * Whether a pending continuation is the sync that was asked for.
 *
 * The two don't use the same names: a sync is asked for by the account
 * strategy (TAccountStrategy), while a continuation records the sync process
 * that ran -- 'merge' is how the default strategy syncs with an empty cache,
 * and 'slave' and 'overwrite' are both 'unidirectional', told apart by the
 * direction they persist. Comparing the two directly never matched for
 * 'slave' and 'overwrite', so an interrupted overwrite couldn't be resumed by
 * asking for it again (as the retry scheduled after a locked server does).
 *
 * No strategy -- undefined, or null, which is what a forced sync passes --
 * resumes whatever was interrupted.
 */
function continuationMatchesStrategy(continuation: ISerializedSyncProcess, strategy?: TAccountStrategy | null): boolean {
  switch (strategy) {
    case undefined:
    case null:
      return true
    case 'slave':
      return continuation.strategy === 'unidirectional' && continuation.direction === ItemLocation.LOCAL
    case 'overwrite':
      return continuation.strategy === 'unidirectional' && continuation.direction === ItemLocation.SERVER
    default:
      return continuation.strategy === 'default' || continuation.strategy === 'merge'
  }
}

function matchAllErrors(e, fn:(e)=>boolean) {
  return fn(e) && (e.list ? e.list.every(e => matchAllErrors(e, fn)) : true)
}

/**
 * Whether a failure is worth retrying with backoff.
 *
 * Cancellation is not: it is the user's doing, or a scheduled run making way.
 * An interrupted sync (E027) is, and so is everything that didn't come from
 * floccus itself (a fetch throwing, for instance) and the errors in
 * RETRYABLE_ERROR_CODES, which are reported as permanent otherwise.
 */
function isTransientFailure(e): boolean {
  return e.list || !(e instanceof FloccusError) || e instanceof TransientError ||
    RETRYABLE_ERROR_CODES.includes(e.code)
}
