import { expect } from './utils'
import I18n from '../lib/native/I18n'

describe('I18n', function() {
  it('falls back from Traditional Chinese locales to zh-TW instead of zh', async function() {
    for (const locale of ['zh-HK', 'zh-MO', 'zh-Hant']) {
      const i18n = new I18n('en')
      i18n.setLocales([locale])
      await i18n.load()
      expect(i18n.getLocale()).to.equal('zh-TW')
      expect(i18n.getMessage('Error001')).to.include('資料夾')
    }
  })

  it('keeps existing fallback for Simplified Chinese locales', async function() {
    const i18n = new I18n('en')
    i18n.setLocales(['zh-SG'])
    await i18n.load()
    expect(i18n.getLocale()).to.equal('zh')
    expect(i18n.getMessage('Error001')).to.include('文件夹')
  })
})
