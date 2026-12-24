<template>
  <div>
    <div
      class="text-h6"
      role="heading"
      aria-level="3">
      {{ t('LabelBackups') }}
    </div>
    <div class="caption">
      {{ t('DescriptionBackups') }}
    </div>
    <v-switch
      :input-value="value"
      :aria-label="t('LabelBackupsenabled')"
      :label="t('LabelBackupsenabled')"
      dense
      class="mt-0 pt-0"
      @change="$emit('input', $event)" />
    <template v-if="manage">
      <v-alert
        v-if="backupError"
        dense
        outlined
        type="warning"
        class="mt-1">
        {{ t('LabelBackupfailed', [backupError]) }}
      </v-alert>
      <v-btn
        small
        class="mt-1 mb-5"
        :disabled="syncing"
        @click="onShow">
        {{ t('LabelShowbackups') }}
      </v-btn>

      <v-dialog
        v-model="listOpen"
        :max-width="600">
        <v-card>
          <v-card-title>{{ t('LabelBackups') }}</v-card-title>
          <v-card-text>
            <v-progress-linear
              v-if="loading"
              indeterminate />
            <v-alert
              v-else-if="listError"
              dense
              outlined
              type="error">
              {{ listError }}
            </v-alert>
            <div v-else-if="!backups.length">
              {{ t('DescriptionNobackups') }}
            </div>
            <v-list
              v-else
              dense>
              <v-list-item
                v-for="backup in backups"
                :key="backup.id">
                <v-list-item-content>
                  <v-list-item-title>{{ formatDate(backup.date) }}</v-list-item-title>
                  <v-list-item-subtitle v-if="typeof backup.size === 'number'">
                    {{ formatSize(backup.size) }}
                  </v-list-item-subtitle>
                </v-list-item-content>
                <v-list-item-action>
                  <v-btn
                    small
                    :disabled="syncing || restoring"
                    @click="selected = backup">
                    {{ t('LabelRestorebackup') }}
                  </v-btn>
                </v-list-item-action>
              </v-list-item>
            </v-list>
          </v-card-text>
          <v-card-actions>
            <v-spacer />
            <v-btn
              text
              @click="listOpen = false">
              {{ t('LabelCancel') }}
            </v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>

      <v-dialog
        :value="Boolean(selected)"
        :max-width="500"
        @input="selected = $event ? selected : null">
        <v-card v-if="selected">
          <v-card-title>{{ t('LabelRestorebackupconfirm') }}</v-card-title>
          <v-card-text>
            <p>{{ t('DescriptionRestorebackup', [formatDate(selected.date)]) }}</p>
            <p v-if="folder && folder !== '/'">
              {{ t('DescriptionRestorebackupfolder', [folder]) }}
            </p>
            <p>{{ t('DescriptionRestorebackupotherdevices') }}</p>
          </v-card-text>
          <v-card-actions>
            <v-spacer />
            <v-btn
              text
              @click="selected = null">
              {{ t('LabelCancel') }}
            </v-btn>
            <v-btn
              color="error"
              text
              @click="onRestore">
              {{ t('LabelRestorebackup') }}
            </v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>

      <v-snackbar
        v-model="restoreDone"
        :timeout="6000">
        {{ restoreMessage }}
      </v-snackbar>
    </template>
  </div>
</template>

<script>
import { actions } from '../store/definitions'

/**
 * Backups of the bookmarks file (file-based adapters, see FileBackups): the
 * setting, and (unless `manage` is false) the last backup error and the list
 * of backups with a restore for each.
 */
export default {
  name: 'OptionBackups',
  props: {
    value: {
      type: Boolean,
      default: false,
    },
    // bookmark_file_folder: a restore only puts back this folder of the file
    folder: {
      type: String,
      default: '',
    },
    // false: only the setting, for a profile that doesn't exist yet
    // (NewAccount), which has no backups to list and no status to show
    manage: {
      type: Boolean,
      default: true,
    },
  },
  data() {
    return {
      listOpen: false,
      loading: false,
      listError: null,
      backups: [],
      selected: null,
      restoring: false,
      restoreDone: false,
      restoreMessage: '',
    }
  },
  computed: {
    id() {
      return this.$route.params.accountId
    },
    // The profile as it is stored, not the form's copy: it changes as syncs run
    accountData() {
      const account = this.$store.state.accounts[this.id]
      return (account && account.data) || {}
    },
    syncing() {
      return Boolean(this.accountData.syncing)
    },
    backupError() {
      return this.accountData.backupError
    },
  },
  methods: {
    async onShow() {
      this.listOpen = true
      this.loading = true
      this.listError = null
      this.backups = []
      try {
        const result = await this.$store.dispatch(actions.LIST_BACKUPS, this.id)
        if (result && result.error) {
          this.listError = result.error
        } else {
          this.backups = (result && result.backups) || []
        }
      } catch (e) {
        this.listError = e.message
      } finally {
        this.loading = false
      }
    },
    async onRestore() {
      const backup = this.selected
      this.selected = null
      this.listOpen = false
      this.restoring = true
      try {
        const result = await this.$store.dispatch(actions.RESTORE_BACKUP, { accountId: this.id, backupId: backup.id })
        await this.$store.dispatch(actions.LOAD_ACCOUNTS)
        if (result && result.restored) {
          this.restoreMessage = this.t('LabelRestorebackupdone', [this.formatDate(backup.date)])
        } else if (result && result.error) {
          this.restoreMessage = this.t('LabelRestorebackupfailed', [result.error])
        } else {
          // It never started: another sync was running, the server unavailable
          this.restoreMessage = this.t('LabelRestorebackupskipped')
        }
      } catch (e) {
        this.restoreMessage = this.t('LabelRestorebackupfailed', [e.message])
      } finally {
        this.restoring = false
        this.restoreDone = true
      }
    },
    formatDate(date) {
      return new Date(date).toLocaleString()
    },
    formatSize(size) {
      if (size < 1024) return size + ' B'
      if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB'
      return (size / 1024 / 1024).toFixed(1) + ' MB'
    },
  },
}
</script>

<style scoped>

</style>
