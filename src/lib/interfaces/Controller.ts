import { IBackupInfo } from '../FileBackups'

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
  syncAccount(accountId, strategy, forceSync):Promise<void>;
  /** The backups of a profile's bookmarks file, or why they couldn't be listed */
  listBackups(accountId):Promise<IListBackupsResult>;
  /** Restore a backup: a server-to-local sync; a failure ends up in the profile's error */
  restoreBackup(accountId, backupId):Promise<void>;
  onStatusChange(listener):()=>void;
  getUnlocked():Promise<boolean>;
  onLoad():Promise<void>;
}

export const STATUS_ERROR = Symbol('error')
export const STATUS_SYNCING = Symbol('syncing')
export const STATUS_ALLGOOD = Symbol('allgood')
export const STATUS_DISABLED = Symbol('disabled')
export const STATUS_NEEDS_SYNC = Symbol('needs-sync')
