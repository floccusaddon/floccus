<template>
  <div>
    <div v-if="!allowTabs">
      <div
        class="text-h6"
        role="heading"
        aria-level="3">
        {{ t('LabelLocalfolder') }}
      </div>
      <v-text-field
        v-model="path"
        readonly
        :disabled="bookmarksUnavailable"
        :aria-label="t('LabelLocalfolder')"
        @click="onTriggerFinder">
        <template #append>
          <v-icon
            color="blue darken-1"
            aria-hidden="true"
            @click="onTriggerFinder">
            mdi-folder
          </v-icon>
        </template>
      </v-text-field>
      <div
        v-if="bookmarksUnavailable"
        class="caption error--text mb-6">
        {{ t('DescriptionBookmarksUnavailable') }}
      </div>
      <div
        v-else
        class="caption mb-6">
        {{ t('DescriptionLocalfolder') }}
      </div>
      <v-alert
        v-if="warnIfNotEmpty && folderNotEmpty"
        type="warning"
        dense
        text
        class="mb-6">
        {{ t('DescriptionLocalfolderNotEmpty') }}
      </v-alert>
      <v-alert
        v-if="warnIfBrowserSynced && syncedByBrowser"
        type="warning"
        dense
        text
        class="mb-6">
        {{ t('DescriptionLocalfolderBrowserSync') }}
      </v-alert>
    </div>
    <div v-else>
      <div
        class="text-h6"
        role="heading"
        aria-level="3">
        {{ t('LabelLocaltarget') }}
      </div>
      <div class="caption">
        {{ t('DescriptionLocaltarget') }}
      </div>
      <v-radio-group
        v-model="mode"
        column>
        <v-radio
          value="folder"
          :disabled="bookmarksUnavailable">
          <template #label>
            {{ t('LabelLocalfolder') }}
            <v-text-field
              v-model="path"
              class="ms-2"
              readonly
              :disabled="bookmarksUnavailable"
              :aria-label="t('LabelLocalfolder')"
              @click="onTriggerFinder">
              <template #append>
                <v-icon
                  color="blue darken-1"
                  aria-hidden="true"
                  @click="onTriggerFinder">
                  mdi-folder
                </v-icon>
              </template>
            </v-text-field>
          </template>
        </v-radio>
        <div
          v-if="bookmarksUnavailable"
          class="caption error--text ms-8 mb-6">
          {{ t('DescriptionBookmarksUnavailable') }}
        </div>
        <div
          v-else
          class="caption ms-8 mb-6">
          {{ t('DescriptionLocalfolder') }}
        </div>
        <v-alert
          v-if="warnIfBrowserSynced && syncedByBrowser && mode === 'folder'"
          type="warning"
          dense
          text
          class="ms-8 mb-6">
          {{ t('DescriptionLocalfolderBrowserSync') }}
        </v-alert>
        <v-radio
          :label="t('LabelSyncTabs')"
          value="tabs" />
        <div class="caption ms-8 mb-2">
          {{ t('DescriptionSyncTabs') }}
        </div>
        <v-switch
          v-if="mode === 'tabs'"
          :input-value="ignorePinnedTabs"
          :aria-label="t('LabelIgnorePinnedTabs')"
          :label="t('LabelIgnorePinnedTabs')"
          :hint="t('DescriptionIgnorePinnedTabs')"
          :persistent-hint="true"
          dense
          class="ms-8 mt-0 mb-2"
          @change="$emit('update:ignorePinnedTabs', Boolean($event))" />
      </v-radio-group>
    </div>
    <v-dialog
      v-model="finder"
      max-width="600"
      :style="{height: '500px'}">
      <v-card>
        <v-row no-gutters>
          <v-col class="flex-grow-1">
            <v-card-title class="headline">
              {{ t('LabelLocalfolder') }}
            </v-card-title>
          </v-col>
          <v-col class="flex-grow-0">
            <v-btn
              class="primary ma-2"
              @click="onSave">
              {{ t('LabelSave') }}
            </v-btn>
          </v-col>
        </v-row>
        <div
          v-if="folders.length"
          class="px-4">
          <v-btn
            v-if="!creatingFolder"
            text
            small
            color="primary"
            :disabled="!selectedLocalRoot"
            @click="creatingFolder = true">
            <v-icon
              left
              aria-hidden="true">
              mdi-folder-plus
            </v-icon>
            {{ t('LabelNewFolder') }}
          </v-btn>
          <div
            v-else
            class="d-flex align-center">
            <v-text-field
              v-model="newFolderName"
              autofocus
              dense
              :label="t('LabelNewFolderName')"
              :hint="t('DescriptionNewFolder')"
              :persistent-hint="true"
              :error-messages="createFolderError"
              @keydown.enter.prevent="onCreateFolder" />
            <v-btn
              class="ms-2"
              small
              color="primary"
              :disabled="!newFolderName"
              @click="onCreateFolder">
              {{ t('LabelCreate') }}
            </v-btn>
            <v-btn
              class="ms-2"
              small
              text
              @click="creatingFolder = false">
              {{ t('LabelCancel') }}
            </v-btn>
          </div>
        </div>
        <v-treeview
          v-if="folders.length"
          class="pa-4"
          activatable
          :item-text="'title'"
          :item-key="'id'"
          :active="[selectedLocalRoot]"
          :open.sync="openFolders"
          :items="folders"
          dense
          @update:active="onUpdateSelection">
          <template #prepend="{ open }">
            <v-icon aria-hidden="true">
              {{ open ? 'mdi-folder-open' : 'mdi-folder' }}
            </v-icon>
          </template>
          <template #label="{item}">
            {{ item.title || t('LabelUntitledfolder') }}
          </template>
        </v-treeview>
        <v-progress-circular
          v-else
          color="primary"
          indeterminate
          class="ma-8" />
      </v-card>
    </v-dialog>
  </div>
</template>

<script>
import { isVivaldi } from '../../lib/browser/BrowserDetection'

export default {
  name: 'OptionSyncFolder',
  props: {
    value: { type: String, default: undefined },
    ignorePinnedTabs: { type: Boolean, default: false },
    allowTabs: { type: Boolean, default: true },
    // for profiles that replace the folder's contents (e.g. "Pull")
    warnIfNotEmpty: { type: Boolean, default: false },
    // warn when the browser's own bookmark sync covers the chosen folder too
    warnIfBrowserSynced: { type: Boolean, default: false },
    newFolderTitle: { type: String, default: '' },
  },
  data() {
    return {
      selectedLocalRoot: this.value,
      path: '',
      mode: 'folder',
      finder: false,
      folders: [],
      bookmarksUnavailable: false,
      folderNotEmpty: false,
      syncedByBrowser: false,
      openFolders: [],
      creatingFolder: false,
      newFolderName: this.newFolderTitle,
      createFolderError: '',
    }
  },
  watch: {
    value(localRoot) {
      this.selectedLocalRoot = this.value
      this.updatePath()
    },
    mode() {
      if (this.mode === 'tabs') {
        this.$emit('input', 'tabs')
      }
      if (this.mode === 'folder' && this.value === 'tabs') {
        this.$emit('input', '')
      }
    }
  },
  created() {
    this.updatePath()
    this.checkBookmarksAvailable()
  },
  methods: {
    async updatePath() {
      if (this.mode === 'tabs' || this.value === 'tabs') {
        this.mode = 'tabs'
        return
      }
      const BrowserTree = (await import('../../lib/browser/BrowserTree')).default
      if (this.value) {
        this.path = decodeURIComponent(
          await BrowserTree.getPathFromLocalId(this.value)
        ) + '/'
        if (this.warnIfNotEmpty) {
          this.folderNotEmpty = await this.hasChildren(this.value)
        }
        if (this.warnIfBrowserSynced) {
          this.syncedByBrowser = await BrowserTree.isSyncedByBrowser(this.value)
        }
      } else {
        this.path = this.t('LabelSelectfolder')
        this.syncedByBrowser = false
      }
    },
    /**
     * Some browsers don't give extensions their bookmarks at all (no
     * `bookmarks` API, e.g. Firefox for Android) or only a root without any
     * folders below it (e.g. Xiaomi MI Browser, #2440). There is nothing to
     * sync to in either case, so this rejects rather than return a tree with
     * nothing to pick from.
     */
    async loadFolders() {
      const browser = (await import('../../lib/browser-api')).default
      if (typeof browser.bookmarks === 'undefined') {
        throw new Error('This browser has no bookmarks API')
      }
      const vivaldi = await isVivaldi()
      const folders = this.filterOutBookmarks(vivaldi ? await browser.bookmarks.getSubTree('1') : await browser.bookmarks.getTree())
      // getTree() returns the invisible root, which can't be synced itself;
      // Vivaldi's getSubTree('1') returns the bookmarks bar, which can.
      const usable = vivaldi
        ? folders.length > 0
        : folders.some(root => root.children && root.children.length > 0)
      if (!usable) {
        throw new Error('This browser exposes no bookmark folders')
      }
      return folders
    },
    async checkBookmarksAvailable() {
      try {
        await this.loadFolders()
      } catch (e) {
        console.warn(e)
        this.onBookmarksUnavailable()
      }
    },
    onBookmarksUnavailable() {
      this.bookmarksUnavailable = true
      this.finder = false
      // A new profile can only sync tabs here. An existing one keeps its
      // setting, rather than being switched to tabs behind the user's back.
      if (!this.value && this.allowTabs) {
        this.mode = 'tabs'
      }
    },
    async onTriggerFinder() {
      if (this.bookmarksUnavailable) {
        return
      }
      this.selectedLocalRoot = this.value
      this.creatingFolder = false
      this.finder = true
      try {
        this.folders = await this.loadFolders()
        this.openFolders = [this.folders[0].id]
      } catch (e) {
        console.warn(e)
        this.onBookmarksUnavailable()
      }
    },
    filterOutBookmarks(children) {
      return children.filter(item => {
        if (item.children) {
          item.children = this.filterOutBookmarks(item.children)
        }
        return !item.url
      })
    },
    onUpdateSelection(active) {
      this.selectedLocalRoot = active[0]
    },
    async hasChildren(id) {
      const browser = (await import('../../lib/browser-api')).default
      try {
        const children = await browser.bookmarks.getChildren(id)
        return children.length > 0
      } catch (e) {
        return false
      }
    },
    async onCreateFolder() {
      if (!this.newFolderName || !this.selectedLocalRoot) {
        return
      }
      this.createFolderError = ''
      const browser = (await import('../../lib/browser-api')).default
      try {
        const folder = await browser.bookmarks.create({
          parentId: this.selectedLocalRoot,
          title: this.newFolderName,
        })
        this.folders = await this.loadFolders()
        this.openFolders = [...new Set([...this.openFolders, this.selectedLocalRoot])]
        this.selectedLocalRoot = folder.id
        this.creatingFolder = false
      } catch (e) {
        // e.g. the invisible root, which can't hold folders
        console.warn(e)
        this.createFolderError = this.t('DescriptionNewFolderError')
      }
    },
    onSave() {
      this.finder = false
      this.$emit('input', this.selectedLocalRoot)
    }
  }
}
</script>

<style scoped>

</style>
