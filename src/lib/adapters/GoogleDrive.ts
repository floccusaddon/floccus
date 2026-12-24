import CachingAdapter from './Caching'
import Logger from '../Logger'
import XbelSerializer from '../serializers/Xbel'
import Crypto from '../Crypto'
import Credentials from '../../../google-api.credentials.json'
import {
  AuthenticationError,
  DownloadFileSizeMismatch, FileUnreadableError,
  FileSizeUnknown, UploadVerificationFileSizeMismatch,
  GoogleDriveAuthenticationError, HttpError, CancelledSyncError, MissingPermissionsError,
  NetworkError,
  GoogleOAuthTokenError, ResourceLockedError, GoogleDriveSearchError, RequestTimeoutError
} from '../../errors/Error'
import { GenericOAuth2 as OAuth2Client } from '@capacitor-community/generic-oauth2'
import { Capacitor, CapacitorHttp as Http } from '@capacitor/core'
import { Folder, TItemLocation } from '../Tree'
import { BackupResource, backupFolderName, IBackupInfo, IBackupStore, parseBackupName } from '../FileBackups'

declare const IS_BROWSER: boolean

const OAuthConfig = {
  authorizationBaseUrl: 'https://accounts.google.com/o/oauth2/auth',
  accessTokenEndpoint: 'https://oauth2.googleapis.com/token',
  scope: 'https://www.googleapis.com/auth/drive.file',
  resourceUrl: 'https://www.googleapis.com/drive/v3/about?fields=user/displayName',
  logsEnabled: true,
  android: {
    appId: Credentials.android.client_id,
    responseType: 'code', // if you configured a android app in google dev console the value must be "code"
    redirectUrl: 'org.handmadeideas.floccus:/' // package name from google dev console
  },
  ios: {
    appId: Credentials.ios.client_id,
    responseType: 'code',
    redirectUrl: 'org.handmadeideas.floccus:/'
  }
}

interface CustomResponse {
  status: number,
  json(): Promise<any>,
  text(): Promise<string>,
}

declare const chrome: any

const LOCK_INTERVAL = 2 * 60 * 1000 // Lock every two minutes while syncing
const LOCK_TIMEOUT = 15 * 60 * 1000 // Override lock 15min after last time it was set
const HTTP_TIMEOUT = 60000
export default class GoogleDriveAdapter extends CachingAdapter implements BackupResource {
  static SCOPES = ['https://www.googleapis.com/auth/drive.metadata.readonly']

  private initialTreeHash: string
  private committed = false
  private fileId: string
  private accessToken: string
  private cancelCallback: () => void = null
  private alwaysUpload = false

  // The E2EE passphrase is kept in `password` for this adapter
  passphraseOf(data: any): string | undefined {
    return data?.password
  }
  private lockingInterval: any
  private locked = false
  private lockingPromise: Promise<CustomResponse>

  constructor(server) {
    super(server)
    this.server = server
  }

  static async authorize(interactive = true) {
    if (!IS_BROWSER) {
      const result = await OAuth2Client.authenticate(OAuthConfig)
      const refresh_token = result.access_token_response.refresh_token
      const username = result.user.displayName
      return { refresh_token, username }
    } else {
      const browser = (await import('../browser-api')).default
      const origins = ['https://oauth2.googleapis.com/', 'https://www.googleapis.com/']
      const { isOrion } = await browser.storage.local.get({ 'isOrion': false })
      if (!(await browser.permissions.contains({ origins })) && !isOrion) {
        throw new MissingPermissionsError()
      }

      // see https://developers.google.com/identity/protocols/oauth2/native-app
      const challenge = Crypto.bufferToHexstr(await Crypto.getRandomBytes(128)).substr(0, 128)
      const state = Crypto.bufferToHexstr(await Crypto.getRandomBytes(128)).substr(0, 64)
      const redirectURL = chrome.identity.getRedirectURL()
      const scopes = ['https://www.googleapis.com/auth/drive.file']
      let authURL = 'https://accounts.google.com/o/oauth2/auth'
      authURL += `?client_id=${Credentials.web.client_id}`
      authURL += `&response_type=code`
      authURL += `&redirect_uri=${encodeURIComponent(redirectURL)}`
      authURL += `&scope=${encodeURIComponent(scopes.join(' '))}`
      authURL += `&approval_prompt=force&access_type=offline`
      authURL += `&code_challenge=${challenge}`
      authURL += `&state=${state}`

      const redirectResult = await browser.identity.launchWebAuthFlow({
        interactive,
        url: authURL
      })

      const m = redirectResult.match(/[#?](.*)/)
      if (!m || m.length < 1)
        return null
      const params = new URLSearchParams(m[1].split('#')[0])
      const code = params.get('code')
      const resState = params.get('state')

      if (!code) {
        throw new Error('Authorization failure')
      }
      if (resState !== state) {
        throw new Error('Authorization failure: State param does not match')
      }
      const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: `code=${code}` +
          `&client_id=${Credentials.web.client_id}` +
          `&client_secret=${Credentials.web.client_secret}` +
          `&redirect_uri=${encodeURIComponent(chrome.identity.getRedirectURL())}` +
          `&code_verifier=${challenge}` +
          '&grant_type=authorization_code'
      })

      if (response.status !== 200) {
        Logger.log('Failed to retrieve refresh token from Google API: ' + await response.text())
        throw new GoogleOAuthTokenError()
      }
      const json = await response.json()
      if (!json.access_token || !json.refresh_token) {
        // Not the response itself: it carries whichever token we did get
        Logger.log('Failed to retrieve refresh token from Google API: response has ' +
          (json.access_token ? 'an' : 'no') + ' access token and ' +
          (json.refresh_token ? 'a' : 'no') + ' refresh token' +
          (json.error ? ', error: ' + json.error : ''))
        throw new GoogleOAuthTokenError()
      }

      const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=user/displayName', {
        headers: {
          Authorization: 'Bearer ' + json.access_token
        }
      })
      const about = await res.json()

      return { refresh_token: json.refresh_token, username: about.user.displayName }
    }
  }

  async getAccessToken(refreshToken:string) {
    let response
    try {
      response = await this.request('POST', 'https://oauth2.googleapis.com/token',
        {
          refresh_token: refreshToken,
          client_id: Credentials[Capacitor.getPlatform()].client_id,
          ...(IS_BROWSER && {client_secret: Credentials.web.client_secret}),
          grant_type: 'refresh_token',
        },
        'application/x-www-form-urlencoded'
      )
    } catch (e) {
      if (e instanceof AuthenticationError) {
        // The token endpoint answers 401 unauthorized_client when the refresh token
        // wasn't issued to the client_id we're presenting -- notably for profiles
        // that were imported from a different platform. Point the user at the fix
        // instead of leaving them with the generic E018.
        throw new GoogleDriveAuthenticationError()
      }
      throw e
    }

    if (response.status !== 200) {
      Logger.log('Failed to retrieve access token from Google API: ' + await response.text())
      throw new GoogleDriveAuthenticationError()
    }

    const json = await response.json()
    if (json.access_token) {
      return json.access_token
    } else {
      throw new GoogleOAuthTokenError()
    }
  }

  getLabel():string {
    return this.server.label || 'Google Drive: ' + this.server.bookmark_file
  }

  static getDefaultValues() {
    return {
      type: 'google-drive',
      username: '',
      password: '',
      refreshToken: null,
      bookmark_file: 'bookmarks.xbel',
      // the folder of the file to sync instead of all of it: a path like '/a/b'
      bookmark_file_folder: '',
      allowNetwork: false,
    }
  }

  getUrl() :string {
    return 'https://www.googleapis.com/drive/v3'
  }

  timeout(ms) {
    return new Promise((resolve, reject) => {
      setTimeout(resolve, ms)
      this.cancelCallback = () => reject(new CancelledSyncError())
    })
  }

  async getBookmarksTree(): Promise<Folder<TItemLocation>> {
    // setHashSettings is called after onSyncStart only but before getBookmarksTree
    // thus we get the hash here again
    this.initialTreeHash = await this.bookmarksCache.hash(this.hashSettings)
    return super.getBookmarksTree()
  }

  async onSyncStart(needLock = true, forceLock = false) {
    Logger.log('onSyncStart: begin')
    this.committed = false
    this.locked = false

    if (IS_BROWSER) {
      const browser = (await import('../browser-api')).default
      const origins = ['https://oauth2.googleapis.com/', 'https://www.googleapis.com/']
      let hasPermissions, error = false
      try {
        hasPermissions = await browser.permissions.contains({ origins })
      } catch (e) {
        error = true
        console.warn(e)
      }
      const {isOrion} = await browser.storage.local.get({'isOrion': false})
      if (!error && !hasPermissions && !isOrion) {
        throw new MissingPermissionsError()
      }
    }

    this.accessToken = await this.getAccessToken(this.server.refreshToken)
    this.onFileRead(null)

    // Drive query strings escape ' and \ with a backslash
    const escapedFileName = this.server.bookmark_file.replace(/[\\']/g, '\\$&')
    const fileList = await this.listFiles(`name = '${escapedFileName}'`, 100)
    if (!fileList.files) {
      throw new GoogleDriveSearchError()
    }

    const file = fileList.files.filter(file => !file.trashed)[0]

    const filesToDelete = fileList.files.filter(file => !file.trashed).slice(1)
    for (const fileToDelete of filesToDelete) {
      try {
        await this.deleteFile(fileToDelete.id)
      } catch (e) {
        Logger.log('Failed to delete superfluous file: ' + e.message)
      }
    }

    if (file && file.id) {
      this.fileId = file.id
      let fileMetadata
      if (forceLock) {
        this.locked = await this.setLock(this.fileId)
        fileMetadata = await this.getFileMetadata(this.fileId, 'size')
      } else if (needLock) {
        fileMetadata = await this.getFileMetadata(this.fileId, 'appProperties,size')
        if (fileMetadata.appProperties && fileMetadata.appProperties.locked && (fileMetadata.appProperties.locked === true || JSON.parse(fileMetadata.appProperties.locked))) {
          const lockedDate = JSON.parse(fileMetadata.appProperties.locked)
          if (!Number.isInteger(lockedDate)) {
            throw new ResourceLockedError()
          }
          if (Date.now() - lockedDate < LOCK_TIMEOUT) {
            throw new ResourceLockedError()
          }
        }
        this.locked = await this.setLock(this.fileId)
      } else {
        fileMetadata = await this.getFileMetadata(this.fileId, 'size')
      }
      const expectedFileSize = this.getRemoteFileSize(fileMetadata.size)

      let xmlDocText = await this.downloadFile(this.fileId)
      this.ensureDownloadedFileContentMatchesSize(expectedFileSize, xmlDocText)
      this.onFileRead(xmlDocText)

      if (this.server.password) {
        xmlDocText = await this.decryptFile(xmlDocText, this.server.bookmark_file, (text) => text.includes('<?xml version="1.0" encoding="UTF-8"?>'))
      }
      if (!xmlDocText || !xmlDocText.includes('<?xml version="1.0" encoding="UTF-8"?>')) {
        throw new FileUnreadableError()
      }

      /* let's get the highestId */
      const byNL = xmlDocText.split('\n')
      for (const line of byNL) {
        if (line.indexOf('<!--- highestId :') >= 0) {
          const idxStart = line.indexOf(':') + 1
          const idxEnd = line.lastIndexOf(':')

          this.highestId = parseInt(line.substring(idxStart, idxEnd))
          break
        }
      }

      const parsed = XbelSerializer.deserializeFile(xmlDocText)
      this.loadFileTree(parsed.tree)
      if (parsed.persistIds) {
        // Store the ids derived for some of the items, see mustPersistDerivedIds
        this.alwaysUpload = true
      }
      if (this.lockingInterval) {
        clearInterval(this.lockingInterval)
      }
      if (needLock || forceLock) {
        this.lockingInterval = setInterval(() => this.setLock(this.fileId), LOCK_INTERVAL) // Set lock every minute
      }
    } else {
      this.resetCache()
      this.alwaysUpload = true
    }

    this.initialTreeHash = await this.bookmarksCache.hash(this.hashSettings)

    Logger.log('onSyncStart: completed')

    if (!this.fileId) {
      // notify sync process that we should reset cache
      return false
    }
  }

  async onSyncFail() {
    Logger.log('onSyncFail')
    if (this.fileId) {
      clearInterval(this.lockingInterval)
      if (this.locked) {
        await this.freeLock(this.fileId)
      }
    }
    this.fileId = null
  }

  async getXBELContent() {
    let xbel = createXBEL(this.getFileTree(), this.highestId)

    if (this.server.password) {
      const salt = Crypto.bufferToHexstr(Crypto.getRandomBytes(64))
      const ciphertext = await Crypto.encryptAES(this.server.password, xbel, salt)
      xbel = JSON.stringify({ciphertext, salt})
    }
    return xbel
  }

  async onSyncCommit(): Promise<string | null> {
    Logger.log('onSyncCommit')
    const alwaysUploadBefore = this.alwaysUpload
    const initialTreeHashBefore = this.initialTreeHash
    const treeBefore = this.bookmarksCache
    const fileIdBefore = this.fileId

    try {
      this.bookmarksCache = this.bookmarksCache.clone(false)
      const newTreeHash = await this.bookmarksCache.hash(this.hashSettings)

      if (!this.fileId) {
        await this.createFile(await this.getXBELContent())
        this.onFileWritten()
        // createFile sets fileId; keep it so a later commit (the reorderings)
        // uploads into the same file instead of creating a second one
        this.initialTreeHash = newTreeHash
        this.committed = true
        return newTreeHash
      }

      if (newTreeHash !== this.initialTreeHash || this.alwaysUpload || this.mustWriteFile()) {
        await this.backUpBeforeWrite()
        await this.uploadFile(this.fileId, await this.getXBELContent())
        this.alwaysUpload = false // reset flag
        this.onFileWritten()
      } else {
        Logger.log('No changes to the server version necessary')
      }
      this.initialTreeHash = newTreeHash
      this.committed = true
      return newTreeHash
    } catch (e) {
      this.alwaysUpload = alwaysUploadBefore
      this.initialTreeHash = initialTreeHashBefore
      this.bookmarksCache = treeBefore
      this.fileId = fileIdBefore
      throw e
    }
  }

  async onSyncComplete(commitPending = true) {
    Logger.log('onSyncComplete')
    clearInterval(this.lockingInterval)

    try {
      if (commitPending && !this.committed) {
        await this.onSyncCommit()
      }
    } finally {
      if (this.locked && this.fileId) {
        await this.freeLock(this.fileId)
      }
      this.fileId = null
    }
  }

  cancel() {
    this.cancelCallback && this.cancelCallback()
  }

  protected getLegacySalt(): string | null {
    return this.server.bookmark_file
  }

  async listBackups(): Promise<IBackupInfo[]> {
    // Outside a sync
    this.accessToken = await this.getAccessToken(this.server.refreshToken)
    return this.listBackupsFromStore()
  }

  restoreBackup(id: string): Promise<void> {
    return this.restoreBackupFromStore(id)
  }

  /**
   * The id of the backup folder, `<bookmark_file>.backups` at the top of the
   * Drive (the drive.file scope only lets floccus create files in folders it
   * created itself), or null if there is none and `create` is false.
   * Never named like the file: onSyncStart deletes every other file that is.
   */
  async getBackupFolderId(create: boolean): Promise<string | null> {
    const name = backupFolderName(this.server.bookmark_file)
    const escapedName = name.replace(/[\\']/g, '\\$&')
    const fileList = await this.listFiles(`name = '${escapedName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`, 10)
    const existing = (fileList.files || []).find((file) => !file.trashed)
    if (existing) {
      return existing.id
    }
    if (!create) {
      return null
    }
    const res = await this.request('POST', this.getUrl() + '/files?fields=id',
      JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder' }),
      'application/json'
    )
    if (res.status >= 400) {
      Logger.log('Google API error: ' + JSON.stringify(await res.text()))
      throw new HttpError(res.status, 'POST')
    }
    return (await res.json()).id
  }

  protected getBackupStore(): IBackupStore {
    const fileName = this.getBackupFileName()
    return {
      list: async() => {
        const folderId = await this.getBackupFolderId(false)
        if (!folderId) {
          return []
        }
        const backups: IBackupInfo[] = []
        let pageToken: string | null = null
        do {
          const query = encodeURIComponent(`'${folderId}' in parents and trashed = false`)
          const res = await this.request('GET', this.getUrl() +
            `/files?corpora=user&q=${query}&fields=nextPageToken%2Cfiles(id%2Cname%2Csize)&pageSize=100` +
            (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''))
          if (res.status >= 400) {
            Logger.log('Google API error: ' + JSON.stringify(await res.text()))
            throw new HttpError(res.status, 'GET')
          }
          const json = await res.json()
          for (const file of json.files || []) {
            const date = parseBackupName(fileName, file.name)
            if (date !== null) {
              const size = Number(file.size)
              backups.push({ id: file.id, name: file.name, date, size: Number.isFinite(size) ? size : null })
            }
          }
          pageToken = json.nextPageToken || null
        } while (pageToken)
        return backups
      },
      put: async(name, content) => {
        const folderId = await this.getBackupFolderId(true)
        const boundary = 'floccus-backup-' + Crypto.bufferToHexstr(Crypto.getRandomBytes(16))
        const body = `--${boundary}\r\n` +
          'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
          JSON.stringify({ name, parents: [folderId] }) + '\r\n' +
          `--${boundary}\r\n` +
          'Content-Type: application/octet-stream\r\n\r\n' +
          content + '\r\n' +
          `--${boundary}--`
        const res = await this.request('POST', 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
          body, 'multipart/related; boundary=' + boundary)
        if (res.status >= 400) {
          Logger.log('Google API error: ' + JSON.stringify(await res.text()))
          throw new HttpError(res.status, 'POST')
        }
      },
      get: (id) => this.downloadFile(id),
      remove: async(id) => {
        const res = await this.request('DELETE', this.getUrl() + '/files/' + id)
        if (res.status >= 400 && res.status !== 404) {
          throw new HttpError(res.status, 'DELETE')
        }
      },
    }
  }

  getContentByteLength(content: string): number {
    return new TextEncoder().encode(content).length
  }

  getRemoteFileSize(fileSize: string|number): number {
    const parsedFileSize = Number(fileSize)
    if (!Number.isFinite(parsedFileSize)) {
      throw new FileSizeUnknown()
    }
    return parsedFileSize
  }

  ensureDownloadedFileContentMatchesSize(expectedFileSize: number, content: string): void {
    const byteLength = this.getContentByteLength(content)
    if (expectedFileSize !== byteLength) {
      Logger.log('File size mismatch: ' + expectedFileSize + ' != ' + byteLength)
      throw new DownloadFileSizeMismatch()
    }
  }

  async verifyUploadedRemoteFileSize(id: string, expectedFileSize: number): Promise<void> {
    const data = await this.getFileMetadata(id, 'size')
    const actualFileSize = this.getRemoteFileSize(data.size)
    if (actualFileSize !== expectedFileSize) {
      Logger.log('File size mismatch: ' + expectedFileSize + ' != ' + actualFileSize)
      throw new UploadVerificationFileSizeMismatch()
    }
  }

  async verifyUploadedFileSize(id: string, xbel: string, retriesLeft = 2): Promise<void> {
    try {
      await this.verifyUploadedRemoteFileSize(id, this.getContentByteLength(xbel))
    } catch (e) {
      if (!(e instanceof UploadVerificationFileSizeMismatch) || retriesLeft <= 0) {
        throw e
      }
      Logger.log('Uploaded file size mismatch. Retrying upload to Google Drive.')
      await this.uploadFile(id, xbel, retriesLeft - 1)
    }
  }

  async request(method: string, url: string, body: any = null, contentType: string = null) : Promise<CustomResponse> {
    return this.requestNative(method, url, body, contentType)
  }

  async requestWeb(method: string, url: string, body: any = null, contentType: string = null) : Promise<CustomResponse> {
    let resp, timedOut = false
    try {
      resp = await Promise.race([
        fetch(url, {
          method,
          credentials: 'omit',
          headers: {
            ...(this.accessToken && {Authorization: 'Bearer ' + this.accessToken}),
            ...(contentType && {'Content-type': contentType})
          },
          ...(body && {body}),
        }),
        new Promise((resolve, reject) =>
          setTimeout(() => {
            timedOut = true
            reject(new RequestTimeoutError())
          }, HTTP_TIMEOUT)
        )
      ])
    } catch (e) {
      Logger.log('Error Caught')
      Logger.log(e)
      if (timedOut) throw e
      throw new NetworkError()
    }
    if (resp.status === 401 || resp.status === 403) {
      Logger.log('Failed to authenticate to Google API: ' + await resp.text())
      throw new AuthenticationError()
    }
    return resp
  }

  async requestNative(method: string, url: string, body: any = null, contentType: string = null) : Promise<CustomResponse> {
    let res

    Logger.log(`FETCHING ${method} ${url}`)

    if (contentType === 'application/x-www-form-urlencoded') {
      const params = new URLSearchParams()
      for (const [key, value] of Object.entries(body || {})) {
        params.set(key, value as string)
      }
      body = params.toString()
    }

    try {
      res = await Http.request({
        url,
        method,
        headers: {
          ...(this.accessToken && {Authorization: 'Bearer ' + this.accessToken}),
          ...(contentType && {'Content-type': contentType}),
        },
        responseType: 'text',
        ...(body && {data: body})
      })
    } catch (e) {
      Logger.log('Error Caught')
      Logger.log(e)
      throw new NetworkError()
    }

    Logger.log(`Receiving response for ${method} ${url}`)

    if (res.status === 401) {
      Logger.log('Failed to authenticate to Google API: ' + JSON.stringify(res.data))
      throw new AuthenticationError()
    }

    if (res.status === 403) {
      Logger.log('Google API error: ' + JSON.stringify(res.data))
      throw new HttpError(res.status, method)
    }

    if (res.status >= 500) {
      Logger.log('Google API error: ' + JSON.stringify(res.data))
      throw new HttpError(res.status, method)
    }

    return {
      status: res.status,
      json: () => Promise.resolve(res.data),
      // CapacitorHttp parses the body of a response served as application/json,
      // whatever responseType says (#2453)
      text: () => Promise.resolve(res.data !== null && typeof res.data === 'object' ? JSON.stringify(res.data) : res.data),
    }
  }

  async listFiles(query: string, limit = 1) : Promise<any> {
    const res = await this.request('GET', this.getUrl() + `/files?corpora=user&q=${encodeURIComponent(query)}&orderBy=modifiedTime%20desc&fields=files(id%2Cname%2Ctrashed)&pageSize=${limit}`)
    if (res.status >= 400) {
      Logger.log('Google API error: ' + JSON.stringify(res.text()))
      throw new HttpError(res.status, 'GET')
    }
    return res.json()
  }

  async getFileMetadata(id: string, fields?:string): Promise<any> {
    const res = await this.request('GET', this.getUrl() + '/files/' + id + (fields ? `?fields=${encodeURIComponent(fields)}` : ''))
    if (res.status >= 400) {
      Logger.log('Google API error: ' + JSON.stringify(res.text()))
      throw new HttpError(res.status, 'GET')
    }
    return res.json()
  }

  async downloadFile(id: string): Promise<string> {
    // We acknowledge abuse so that Google Drive will give us the file contents even if it thinks it's a virus.
    const res = await this.request('GET', this.getUrl() + '/files/' + id + '?alt=media' + '&acknowledgeAbuse=true')
    if (res.status >= 400) {
      Logger.log('Google API error: ' + JSON.stringify(res.text()))
      throw new HttpError(res.status, 'GET')
    }
    return res.text()
  }

  async deleteFile(id: string): Promise<void> {
    await this.request('DELETE', this.getUrl() + '/files/' + id)
  }

  async freeLock(id:string) {
    if (this.lockingPromise) {
      await this.lockingPromise
    }
    let lockFreed, i = 0
    do {
      const res = await this.request('PATCH', this.getUrl() + '/files/' + id,
        JSON.stringify({
          appProperties: {
            locked: JSON.stringify(false)
          }
        }),
        'application/json'
      )
      lockFreed = res.status === 200 || res.status === 204
      if (!lockFreed) {
        await this.timeout(1000)
      }
      i++
    } while (!lockFreed && i < 10)
    return lockFreed
  }

  async setLock(id:string) {
    this.lockingPromise = this.request('PATCH', this.getUrl() + '/files/' + id,
      JSON.stringify({
        appProperties: {
          locked: JSON.stringify(Date.now())
        }
      }),
      'application/json'
    )
    const res = await this.lockingPromise
    return res.status === 200
  }

  async createFile(xbel: string) {
    let res = await this.request('POST', 'https://www.googleapis.com/upload/drive/v3/files?uploadType=media', xbel, 'application/xml')
    if (res.status !== 200 && res.status !== 201) {
      return false
    }
    const file = await res.json()
    this.fileId = file.id

    res = await this.request('PATCH', this.getUrl() + '/files/' + this.fileId,
      JSON.stringify({name: this.server.bookmark_file}),
      'application/json'
    )
    if (res.status !== 200) {
      return false
    }
    await this.verifyUploadedFileSize(this.fileId, xbel)
    return true
  }

  async uploadFile(id:string, xbel: string, retriesLeft = 2) {
    const resp = await this.request('PATCH', 'https://www.googleapis.com/upload/drive/v3/files/' + id, xbel, 'application/xml')
    if (resp.status >= 400) {
      Logger.log('Google API error: ' + JSON.stringify(resp.text()))
      throw new HttpError(resp.status, 'GET')
    }
    await this.verifyUploadedFileSize(id, xbel, retriesLeft)
    return resp.status === 200
  }
}

function createXBEL(rootFolder, highestId) {
  let output = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xbel PUBLIC "+//IDN python.org//DTD XML Bookmark Exchange Language 1.0//EN//XML" "http://pyxml.sourceforge.net/topics/dtds/xbel.dtd">
<xbel version="1.0">
`

  output +=
    '<!--- highestId :' +
    highestId +
    `: for Floccus bookmark sync browser extension -->
`

  output += XbelSerializer.serialize(rootFolder)

  output += `
</xbel>`

  return output
}
