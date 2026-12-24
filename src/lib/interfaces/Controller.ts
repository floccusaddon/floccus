import { IBackupInfo, IRestoreResult } from '../FileBackups'
import type { TSyncOutcome } from '../Account'

export interface IListBackupsResult {
  backups?: IBackupInfo[]
  error?: string
}

export default interface IController {
  setEnabled(enabled:boolean): void;
  unlock(key):Promise<void>;
  scheduleSync(accountId, wait):Promise<void>;
  scheduleAll():Promise<void>;
  cancelSync(accountId, keepEnabled):Promise<void>;
  /** How the sync ended, where the controller runs it itself (see Account#sync) */
  syncAccount(accountId, strategy, forceSync):Promise<TSyncOutcome | void>;
  /** The backups of a profile's bookmarks file, or why they couldn't be listed */
  listBackups(accountId):Promise<IListBackupsResult>;
  /** Restore a backup: a server-to-local sync; a failure also ends up in the profile's error */
  restoreBackup(accountId, backupId):Promise<IRestoreResult>;
  onStatusChange(listener):()=>void;
  getUnlocked():Promise<boolean>;
  onLoad():Promise<void>;
}

export const STATUS_ERROR = Symbol('error')
export const STATUS_SYNCING = Symbol('syncing')
export const STATUS_ALLGOOD = Symbol('allgood')
export const STATUS_DISABLED = Symbol('disabled')
export const STATUS_NEEDS_SYNC = Symbol('needs-sync')
