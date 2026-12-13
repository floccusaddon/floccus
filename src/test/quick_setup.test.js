import { expect } from './utils'
import {
  getQuickServerLocation,
  getQuickServices,
  getQuickSyncBehavior,
  getQuickUseCases,
  guessDeviceName,
} from '../lib/QuickSetup'

describe('QuickSetup', function() {
  it('offers the tab use cases only in the browser', function() {
    expect(getQuickUseCases(true)).to.include.members(['tabs', 'tabsBackup', 'tabsByHand'])
    expect(getQuickUseCases(false)).to.deep.equal(['bookmarks', 'tabsViewer'])
  })

  it('leaves karakeep out for tabs', function() {
    expect(getQuickServices('bookmarks')).to.include('karakeep')
    for (const useCase of ['tabs', 'tabsBackup', 'tabsByHand', 'tabsViewer']) {
      expect(getQuickServices(useCase)).not.to.include('karakeep')
      expect(getQuickServices(useCase)).to.include.members(['nextcloud-bookmarks', 'linkwarden', 'webdav', 's3', 'google-drive', 'dropbox'])
    }
  })

  it('offers git for bookmarks only', function() {
    expect(getQuickServices('bookmarks')).to.include.members(['s3', 'git'])
    for (const useCase of ['tabs', 'tabsBackup', 'tabsByHand', 'tabsViewer']) {
      expect(getQuickServices(useCase)).not.to.include('git')
    }
    expect(getQuickServerLocation('bookmarks', 'git')).to.deep.equal({ bookmark_file: 'bookmarks.xbel', bookmark_file_folder: '' })
    expect(getQuickServerLocation('tabsBackup', 's3', 'Work laptop'))
      .to.deep.equal({ bookmark_file: 'device-tabs.xbel', bookmark_file_folder: '/Work laptop' })
  })

  it('points the tab viewer at the device backups, apart from the shared tabs', function() {
    for (const service of ['nextcloud-bookmarks', 'linkwarden', 'webdav', 'google-drive']) {
      expect(getQuickServerLocation('tabsByHand', service)).to.deep.equal(getQuickServerLocation('tabs', service))
      expect(getQuickServerLocation('tabsViewer', service)).not.to.deep.equal(getQuickServerLocation('tabs', service))
    }
    expect(getQuickServerLocation('tabsViewer', 'nextcloud-bookmarks')).to.deep.equal({ serverRoot: '/Device tabs' })
    expect(getQuickServerLocation('tabsBackup', 'nextcloud-bookmarks', 'Firefox/Linux'))
      .to.deep.equal({ serverRoot: '/Device tabs/Firefox-Linux' })
    expect(getQuickServerLocation('tabsBackup', 'linkwarden', 'Work laptop'))
      .to.deep.equal({ serverFolder: 'Floccus Device Tabs/Work laptop' })
    // the file services keep all devices in one file, each in its own folder
    expect(getQuickServerLocation('tabsBackup', 'dropbox', 'Work laptop'))
      .to.deep.equal({ bookmark_file: 'device-tabs.xbel', bookmark_file_folder: '/Work laptop' })
    expect(getQuickServerLocation('tabsViewer', 'dropbox'))
      .to.deep.equal({ bookmark_file: 'device-tabs.xbel', bookmark_file_folder: '' })
  })

  it('keeps bookmarks where the advanced setup puts them by default', function() {
    expect(getQuickServerLocation('bookmarks', 'nextcloud-bookmarks')).to.deep.equal({ serverRoot: '' })
    expect(getQuickServerLocation('bookmarks', 'karakeep')).to.deep.equal({ serverFolder: 'Floccus' })
    expect(getQuickServerLocation('bookmarks', 'dropbox')).to.deep.equal({ bookmark_file: 'bookmarks.xbel', bookmark_file_folder: '' })
  })

  it('follows the tabs guide for sync behavior', function() {
    expect(getQuickSyncBehavior('tabsBackup', true)).to.include({ strategy: 'overwrite', enabled: false, syncIntervalEnabled: true })
    expect(getQuickSyncBehavior('tabsByHand', true)).to.include({ enabled: false, syncIntervalEnabled: false, syncOnStartupEnabled: false })
    expect(getQuickSyncBehavior('tabsViewer', true)).to.include({ strategy: 'slave', nestedSync: false })
    expect(getQuickSyncBehavior('bookmarks', true)).to.include({ nestedSync: true })
    expect(getQuickSyncBehavior('bookmarks', false)).to.include({ strategy: 'default', syncIntervalEnabled: false })
  })

  it('guesses a device name from the user agent', function() {
    expect(guessDeviceName('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).to.equal('Firefox on Linux')
    expect(guessDeviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0')).to.equal('Edge on Windows')
    expect(guessDeviceName('something')).to.equal('Browser')
  })
})
