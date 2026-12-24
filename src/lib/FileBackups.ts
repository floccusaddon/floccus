/**
 * Backups of the bookmarks file of the file-based adapters (WebDAV, S3,
 * Dropbox, Google Drive): before a sync overwrites the file, at most once a
 * (UTC) day, the file as it was downloaded is uploaded as a copy of its own
 * into a folder beside it, `<bookmark_file>.backups`. Encrypted files stay
 * encrypted. Old copies are pruned by fixed tiers: the newest of each of the
 * last 7 days, 4 weeks and 12 months that have one.
 *
 * Everything here works on the backup names alone, so every device sees the
 * same backups, prunes them the same way, and shares one backup per day.
 */

export interface IBackupInfo {
  /** What the store addresses the backup by (a URL, a key, a file id) */
  id: string
  name: string
  /** When the backup was made, from its name (ms since the epoch) */
  date: number
  /** In bytes, if the store tells */
  size: number | null
}

/**
 * Where an adapter keeps its backups. `list()` only returns names that
 * `parseBackupName` accepts, so pruning never touches a file floccus didn't
 * write there.
 */
export interface IBackupStore {
  list(): Promise<IBackupInfo[]>
  put(name: string, content: string): Promise<void>
  get(id: string): Promise<string>
  remove(id: string): Promise<void>
}

/**
 * What restoring a backup came to: restored, failed with this error, or (with
 * neither) not started at all -- another sync was running, the server was
 * unavailable -- leaving everything as it was
 */
export interface IRestoreResult {
  restored: boolean
  error?: string
}

/** A resource that keeps backups of its file (see CachingAdapter) */
export interface BackupResource {
  listBackups(): Promise<IBackupInfo[]>
  /**
   * Make the backup the server side of this sync: called right after
   * onSyncStart, it replaces the tree read from the server and makes the next
   * commit write it (backing up the file it replaces first).
   */
  restoreBackup(id: string): Promise<void>
  /** What the last commit did about backups, for the account data; null if nothing */
  getBackupStatus(): IBackupStatus | null
}

export interface IBackupStatus {
  lastBackupAt?: number | null
  /** Why the last backup failed; null if it didn't */
  error: Error | null
}

export const BACKUP_TIERS = { daily: 7, weekly: 4, monthly: 12 }

function baseName(bookmarkFile: string): string {
  const parts = String(bookmarkFile || '').split('/')
  return parts[parts.length - 1] || 'bookmarks'
}

function splitExtension(name: string): { stem: string, ext: string } {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) {
    return { stem: name, ext: '' }
  }
  return { stem: name.substring(0, dot), ext: name.substring(dot) }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The folder the backups of a file go into: beside the file, named after it.
 * Never the file's own name: Google Drive finds the bookmarks file by its name
 * and deletes every other file that has it.
 */
export function backupFolderName(bookmarkFile: string): string {
  return baseName(bookmarkFile) + '.backups'
}

/**
 * `bookmarks.xbel` backed up at 2026-12-23 10:15:00 UTC is
 * `bookmarks-20261223T101500Z.xbel` (no colons: Dropbox and Windows refuse them)
 */
export function backupName(bookmarkFile: string, date: number): string {
  const { stem, ext } = splitExtension(baseName(bookmarkFile))
  const timestamp = new Date(date).toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/[-:]/g, '')
  return `${stem}-${timestamp}${ext}`
}

/** When the backup of that name was made, or null if it isn't one of ours */
export function parseBackupName(bookmarkFile: string, name: string): number | null {
  const { stem, ext } = splitExtension(baseName(bookmarkFile))
  const match = String(name).match(new RegExp(
    '^' + escapeRegExp(stem) + '-(\\d{4})(\\d{2})(\\d{2})T(\\d{2})(\\d{2})(\\d{2})Z' + escapeRegExp(ext) + '$'
  ))
  if (!match) {
    return null
  }
  const [, year, month, day, hours, minutes, seconds] = match.map(Number)
  const date = Date.UTC(year, month - 1, day, hours, minutes, seconds)
  return Number.isFinite(date) ? date : null
}

export function utcDay(date: number): string {
  return new Date(date).toISOString().substring(0, 10)
}

export function utcMonth(date: number): string {
  return new Date(date).toISOString().substring(0, 7)
}

/** The ISO 8601 week (Monday to Sunday, week 1 holds the first Thursday), in UTC */
export function isoWeek(date: number): string {
  const d = new Date(date)
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const weekday = day.getUTCDay() || 7
  // The Thursday of this week decides the year the week belongs to
  day.setUTCDate(day.getUTCDate() + 4 - weekday)
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1)
  const week = Math.ceil(((day.getTime() - yearStart) / 86400000 + 1) / 7)
  return day.getUTCFullYear() + '-W' + String(week).padStart(2, '0')
}

/** Whether a backup is due: there is none yet from the current UTC day */
export function isBackupDue(latest: number | null | undefined, now: number): boolean {
  return typeof latest !== 'number' || !Number.isFinite(latest) || utcDay(latest) !== utcDay(now)
}

/**
 * The backups to keep: for every tier, the newest backup of each of its most
 * recent periods that have one (like restic's --keep-daily/weekly/monthly);
 * the newest backup always.
 */
export function selectBackupsToKeep<T extends { date: number }>(
  backups: T[],
  tiers = BACKUP_TIERS
): Set<T> {
  const newestFirst = [...backups].sort((a, b) => b.date - a.date)
  const keep = new Set<T>()
  if (newestFirst.length) {
    keep.add(newestFirst[0])
  }
  const policies: [(date: number) => string, number][] = [
    [utcDay, tiers.daily],
    [isoWeek, tiers.weekly],
    [utcMonth, tiers.monthly],
  ]
  for (const [bucketOf, count] of policies) {
    let left = count
    let lastBucket: string | null = null
    for (const backup of newestFirst) {
      if (left <= 0) break
      const bucket = bucketOf(backup.date)
      if (bucket === lastBucket) continue
      lastBucket = bucket
      keep.add(backup)
      left--
    }
  }
  return keep
}

export interface IBackupRunOptions {
  now: number
  /** Back up even if there is a backup from today already (a restore) */
  force?: boolean
  /** When this device last saw the newest backup; spares the listing on most syncs */
  lastBackupAt?: number | null
  log?: (message: string) => void
}

export interface IBackupRunResult {
  created: boolean
  /** The newest backup there is now, if any */
  latest: number | null
}

/**
 * Back up `content` into the store if a backup is due (or forced), then prune.
 * Listing and uploading errors are thrown; a backup that can't be pruned is
 * only logged and tried again next time.
 */
export async function runBackup(
  store: IBackupStore,
  bookmarkFile: string,
  content: string,
  { now, force = false, lastBackupAt = null, log = () => undefined }: IBackupRunOptions
): Promise<IBackupRunResult> {
  if (!force && !isBackupDue(lastBackupAt, now)) {
    // This device saw today's backup already
    return { created: false, latest: lastBackupAt }
  }
  const backups = await store.list()
  const latest = backups.reduce((newest, backup) => Math.max(newest, backup.date), -Infinity)
  if (!force && !isBackupDue(latest, now)) {
    return { created: false, latest }
  }
  // A name is to the second: a restore right after a backup must not reuse it
  let date = now
  while (backups.some((backup) => backup.name === backupName(bookmarkFile, date))) {
    date += 1000
  }
  const name = backupName(bookmarkFile, date)
  log('Backing up the bookmarks file as ' + name)
  await store.put(name, content)
  backups.push({ id: '', name, date: parseBackupName(bookmarkFile, name), size: null })
  const created = parseBackupName(bookmarkFile, name)
  if (force) {
    // Not now: a restore's backup is the second of its day, and pruning would
    // drop the first -- maybe the very backup being restored. The next
    // backup prunes them.
    return { created: true, latest: Math.max(latest, created) }
  }
  const keep = selectBackupsToKeep(backups)
  for (const backup of backups) {
    if (keep.has(backup) || !backup.id) continue
    try {
      log('Removing old backup ' + backup.name)
      await store.remove(backup.id)
    } catch (e) {
      log('Failed to remove old backup ' + backup.name + ': ' + (e && e.message))
    }
  }
  return { created: true, latest: Math.max(latest, created) }
}

/** The plaintext of a bookmarks file in one of the formats floccus writes */
export function isBookmarksFileText(text: string): boolean {
  return Boolean(text) && (
    text.includes('<?xml version="1.0" encoding="UTF-8"?>') ||
    text.includes('<!DOCTYPE NETSCAPE-Bookmark-file-1>')
  )
}

/** The `<!--- highestId :N:` comment floccus writes into its files, or 0 */
export function readHighestIdComment(text: string): number {
  for (const line of text.split('\n')) {
    if (line.indexOf('<!--- highestId :') >= 0) {
      const id = parseInt(line.substring(line.indexOf(':') + 1, line.lastIndexOf(':')))
      return Number.isFinite(id) ? id : 0
    }
  }
  return 0
}
