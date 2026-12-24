<template>
  <v-container>
    <v-card
      v-if="setupMode === null"
      class="options mt-3 mb-9 pa-6">
      <div
        class="headline"
        role="heading"
        aria-level="2">
        {{ t('LabelNewProfile') }}
      </div>
      <v-card
        outlined
        class="mb-4"
        @click="startSetup('quick')">
        <v-card-title>
          <v-icon
            left
            color="primary"
            aria-hidden="true">
            mdi-flash
          </v-icon>
          {{ t('LabelQuickSetup') }}
        </v-card-title>
        <v-card-text>{{ t('DescriptionQuickSetup') }}</v-card-text>
      </v-card>
      <v-card
        outlined
        class="mb-4"
        @click="startSetup('advanced')">
        <v-card-title>
          <v-icon
            left
            color="primary"
            aria-hidden="true">
            mdi-tune
          </v-icon>
          {{ t('LabelAdvancedSetup') }}
        </v-card-title>
        <v-card-text>{{ t('DescriptionAdvancedSetup') }}</v-card-text>
      </v-card>
      <v-card
        outlined
        class="mb-0"
        :to="{ name: 'IMPORTEXPORT' }">
        <v-card-title>
          <v-icon
            left
            color="primary"
            aria-hidden="true">
            mdi-import
          </v-icon>
          {{ t('LabelSetupImport') }}
        </v-card-title>
        <v-card-text>{{ t('DescriptionSetupImport') }}</v-card-text>
      </v-card>
    </v-card>
    <v-stepper
      v-else
      v-model="currentStep"
      class="options mt-3 mb-9">
      <v-stepper-header>
        <template v-for="(key, index) in headerSteps">
          <v-divider
            v-if="index > 0"
            :key="'divider-' + key" />
          <v-stepper-step
            :key="key"
            :complete="currentStep > index"
            :step="index" />
        </template>
      </v-stepper-header>

      <v-stepper-items>
        <v-stepper-content
          v-if="hasStep('useCase')"
          :step="stepOf('useCase')">
          <div
            class="headline"
            role="heading"
            aria-level="2">
            {{ t('LabelQuickUseCase') }}
          </div>
          <div class="px-6">
            <v-card
              v-for="u in quickUseCases"
              :key="u.type"
              outlined
              class="mb-3"
              @click="onChooseUseCase(u.type)">
              <v-card-title class="text-subtitle-1">
                <v-icon
                  left
                  color="primary"
                  aria-hidden="true">
                  {{ u.icon }}
                </v-icon>
                {{ u.label }}
              </v-card-title>
              <v-card-text>{{ u.description }}</v-card-text>
            </v-card>
          </div>
          <div class="form-buttons">
            <v-btn @click="onBack">
              {{ t('LabelBack') }}
            </v-btn>
          </div>
        </v-stepper-content>

        <v-stepper-content
          v-if="hasStep('adapter')"
          :step="stepOf('adapter')">
          <div
            class="headline"
            role="heading"
            aria-level="2">
            {{ t('LabelChooseadapter') }}
          </div>
          <v-form>
            <v-radio-group v-model="adapter">
              <div
                v-for="a in availableAdapters"
                :key="a.type">
                <v-radio
                  :value="a.type">
                  <template #label>
                    <div class="heading">
                      {{ a.label }}
                    </div>
                  </template>
                </v-radio>
                <div
                  v-if="a.type === 'webdav'"
                  class="caption ps-8 mb-2">
                  {{ t('DescriptionAdapterwedavexamples') }}
                </div>
                <div
                  v-if="a.type === 's3'"
                  class="caption ps-8 mb-2">
                  {{ t('DescriptionAdapters3examples') }}
                </div>
                <div class="caption ps-8 mb-5">
                  {{ a.description }}
                </div>
              </div>
            </v-radio-group>
          </v-form>
          <div class="form-buttons">
            <v-btn @click="onBack">
              {{ t('LabelBack') }}
            </v-btn>
            <v-btn
              class="primary"
              @click="currentStep++">
              {{ t('LabelContinue') }}
            </v-btn>
          </div>
        </v-stepper-content>

        <v-stepper-content
          v-if="hasStep('label')"
          :step="stepOf('label')">
          <div
            class="headline"
            role="heading"
            aria-level="2">
            {{ t('LabelAccountlabel') }}
          </div>
          <v-form>
            <v-text-field
              v-model="label"
              append-icon="mdi-label"
              class="mt-2 mb-4"
              :label="t('LabelAccountlabel')"
              :hint="t('DescriptionAccountlabel')"
              :persistent-hint="true"
              @keydown.enter.prevent="currentStep++" />
          </v-form>
          <div class="form-buttons">
            <v-btn @click="currentStep--">
              {{ t('LabelBack') }}
            </v-btn>
            <v-btn
              class="primary"
              @click="currentStep++">
              {{ t('LabelContinue') }}
            </v-btn>
          </div>
        </v-stepper-content>

        <v-stepper-content
          v-if="hasStep('login')"
          :step="stepOf('login')">
          <template v-if="adapter === 'nextcloud-bookmarks'">
            <div
              class="headline"
              role="heading"
              aria-level="2">
              {{ t('LabelServersetup') }}
            </div>
            <v-form>
              <v-text-field
                v-model="server"
                :rules="[validateUrl]"
                :label="t('LabelNextcloudurl')"
                :loading="isServerTestRunning || isLoginFlowRunning"
                :error-messages="
                  serverisNotHttps || serverTestError || loginFlowError
                "
                @keydown.enter="testNextcloudServer">
                <template slot="append-outer">
                  <v-icon
                    v-if="serverTestSuccessful"
                    color="green"
                    role="img"
                    :aria-label="t('LabelServerconnectionsuccessful')">
                    mdi-check
                  </v-icon>
                </template>
              </v-text-field>
            </v-form>
            <div class="form-buttons">
              <v-btn @click="currentStep--">
                {{ t('LabelBack') }}
              </v-btn>
              <v-btn
                v-if="!serverTestSuccessful"
                class="primary"
                @click="testNextcloudServer">
                {{ t('LabelConnect') }}
              </v-btn>
              <template v-if="serverTestSuccessful">
                <v-btn
                  v-if="!isLoginFlowRunning"
                  class="primary"
                  @click="onFlowStart">
                  {{ t('LabelLoginFlowStart') }}
                </v-btn>
                <v-btn
                  v-if="isLoginFlowRunning"
                  @click="onFlowStop">
                  {{ t('LabelLoginFlowStop') }}
                </v-btn>
              </template>
            </div>
          </template>

          <template v-else-if="adapter === 'linkwarden'">
            <div
              class="headline"
              role="heading"
              aria-level="2">
              {{ t('LabelServersetup') }}
            </div>
            <v-form>
              <v-text-field
                v-model="server"
                :rules="[validateUrl]"
                :label="t('LabelLinkwardenurl')"
                :loading="isServerTestRunning"
                :error-messages="serverTestError || serverisNotHttps" />
              <v-text-field
                v-model="username"
                :label="t('LabelUsername')" />
              <v-text-field
                v-model="password"
                :label="t('LabelAccesstoken')"
                :type="showPassword ? 'text' : 'password'">
                <template #append>
                  <v-icon
                    role="button"
                    tabindex="0"
                    :aria-label="
                      showPassword
                        ? t('LabelHidepassword')
                        : t('LabelShowpassword')
                    "
                    @click="showPassword = !showPassword"
                    @keydown.enter="showPassword = !showPassword"
                    @keydown.space.prevent="showPassword = !showPassword">
                    {{ showPassword ? 'mdi-eye' : 'mdi-eye-off' }}
                  </v-icon>
                </template>
              </v-text-field>
            </v-form>
            <div class="form-buttons">
              <v-btn @click="currentStep--">
                {{ t('LabelBack') }}
              </v-btn>
              <v-btn
                class="primary"
                @click="testLinkwardenServer">
                {{ t('LabelContinue') }}
              </v-btn>
            </div>
          </template>

          <template v-else-if="adapter === 'karakeep'">
            <div
              class="headline"
              role="heading"
              aria-level="2">
              {{ t('LabelServersetup') }}
            </div>
            <v-form>
              <v-text-field
                v-model="server"
                :rules="[validateUrl]"
                :label="t('LabelKarakeepurl')"
                :loading="isServerTestRunning"
                :error-messages="serverTestError || serverisNotHttps" />
              <v-text-field
                v-model="password"
                :label="t('LabelApiKey')"
                :hint="t('DescriptionApiKeyKarakeep')"
                :persistent-hint="true"
                :type="showPassword ? 'text' : 'password'">
                <template #append>
                  <v-icon
                    role="button"
                    tabindex="0"
                    :aria-label="
                      showPassword
                        ? t('LabelHidepassword')
                        : t('LabelShowpassword')
                    "
                    @click="showPassword = !showPassword"
                    @keydown.enter="showPassword = !showPassword"
                    @keydown.space.prevent="showPassword = !showPassword">
                    {{ showPassword ? 'mdi-eye' : 'mdi-eye-off' }}
                  </v-icon>
                </template>
              </v-text-field>
            </v-form>
            <div class="form-buttons">
              <v-btn @click="currentStep--">
                {{ t('LabelBack') }}
              </v-btn>
              <v-btn
                class="primary"
                @click="testKarakeepServer">
                {{ t('LabelContinue') }}
              </v-btn>
            </div>
          </template>

          <template v-else-if="adapter === 'webdav'">
            <div
              class="headline"
              role="heading"
              aria-level="2">
              {{ t('LabelServersetup') }}
            </div>
            <v-form>
              <v-select
                :items="Object.keys(predefinedWebdavUrls)"
                :label="t('LabelPredefinedwebdavurls')"
                :placeholder="t('DescriptionPredefinedwebdavurls')"
                persistent-placeholder
                @change="server = predefinedWebdavUrls[$event]" />
              <v-text-field
                v-model="server"
                :rules="[validateUrl]"
                :label="t('LabelWebdavurl')"
                :loading="isServerTestRunning"
                :error-messages="serverTestError || serverisNotHttps" />
              <v-text-field
                v-model="username"
                :label="t('LabelUsername')" />
              <v-text-field
                v-model="password"
                :label="t('LabelPassword')"
                :type="showPassword ? 'text' : 'password'">
                <template #append>
                  <v-icon
                    role="button"
                    tabindex="0"
                    :aria-label="
                      showPassword
                        ? t('LabelHidepassword')
                        : t('LabelShowpassword')
                    "
                    @click="showPassword = !showPassword"
                    @keydown.enter="showPassword = !showPassword"
                    @keydown.space.prevent="showPassword = !showPassword">
                    {{ showPassword ? 'mdi-eye' : 'mdi-eye-off' }}
                  </v-icon>
                </template>
              </v-text-field>
              <template v-if="setupMode === 'advanced'">
                <v-text-field
                  v-model="passphrase"
                  class="mt-2"
                  :label="t('LabelPassphrase')"
                  :hint="t('DescriptionPassphrase')"
                  :persistent-hint="true"
                  :type="showPassphrase ? 'text' : 'password'">
                  <template #append>
                    <v-icon
                      role="button"
                      tabindex="0"
                      :aria-label="
                        showPassphrase
                          ? t('LabelHidepassword')
                          : t('LabelShowpassword')
                      "
                      @click="showPassphrase = !showPassphrase"
                      @keydown.enter="showPassphrase = !showPassphrase"
                      @keydown.space.prevent="showPassphrase = !showPassphrase">
                      {{ showPassphrase ? 'mdi-eye' : 'mdi-eye-off' }}
                    </v-icon>
                  </template>
                </v-text-field>
                <OptionClientCert
                  v-model="includeCredentials"
                  class="mt-2" />
              </template>
            </v-form>
            <div class="form-buttons">
              <v-btn @click="currentStep--">
                {{ t('LabelBack') }}
              </v-btn>
              <v-btn
                class="primary"
                @click="testWebdavServer">
                {{ t('LabelContinue') }}
              </v-btn>
            </div>
          </template>

          <template v-else-if="adapter === 's3'">
            <div
              class="headline"
              role="heading"
              aria-level="2">
              {{ t('LabelServersetup') }}
            </div>
            <v-form>
              <v-text-field
                v-model="server"
                :rules="[validateUrl]"
                :label="t('LabelS3endpoint')"
                :hint="t('DescriptionS3endpoint')"
                :persistent-hint="true"
                :loading="isServerTestRunning"
                :error-messages="serverTestError || serverisNotHttps" />
              <v-text-field
                v-model="region"
                class="mt-2"
                :label="t('LabelS3region')"
                :hint="t('DescriptionS3region')"
                :persistent-hint="true" />
              <v-text-field
                v-model="bucket"
                class="mt-2"
                :rules="[validateBucket]"
                :label="t('LabelS3bucket')" />
              <v-switch
                v-model="pathStyle"
                :label="t('LabelS3pathstyle')"
                :hint="t('DescriptionS3pathstyle')"
                :persistent-hint="true"
                dense
                class="mt-0 pt-0 mb-4" />
              <v-text-field
                v-model="username"
                :label="t('LabelS3accesskey')" />
              <v-text-field
                v-model="password"
                :label="t('LabelS3secretkey')"
                :type="showPassword ? 'text' : 'password'">
                <template #append>
                  <v-icon
                    role="button"
                    tabindex="0"
                    :aria-label="
                      showPassword
                        ? t('LabelHidepassword')
                        : t('LabelShowpassword')
                    "
                    @click="showPassword = !showPassword"
                    @keydown.enter="showPassword = !showPassword"
                    @keydown.space.prevent="showPassword = !showPassword">
                    {{ showPassword ? 'mdi-eye' : 'mdi-eye-off' }}
                  </v-icon>
                </template>
              </v-text-field>
              <template v-if="setupMode === 'advanced'">
                <v-text-field
                  v-model="passphrase"
                  class="mt-2"
                  :label="t('LabelPassphrase')"
                  :hint="t('DescriptionPassphrase')"
                  :persistent-hint="true"
                  :type="showPassphrase ? 'text' : 'password'">
                  <template #append>
                    <v-icon
                      role="button"
                      tabindex="0"
                      :aria-label="
                        showPassphrase
                          ? t('LabelHidepassword')
                          : t('LabelShowpassword')
                      "
                      @click="showPassphrase = !showPassphrase"
                      @keydown.enter="showPassphrase = !showPassphrase"
                      @keydown.space.prevent="showPassphrase = !showPassphrase">
                      {{ showPassphrase ? 'mdi-eye' : 'mdi-eye-off' }}
                    </v-icon>
                  </template>
                </v-text-field>
              </template>
            </v-form>
            <div class="form-buttons">
              <v-btn @click="currentStep--">
                {{ t('LabelBack') }}
              </v-btn>
              <v-btn
                class="primary"
                @click="testS3Server">
                {{ t('LabelContinue') }}
              </v-btn>
            </div>
          </template>

          <template v-else-if="adapter === 'git'">
            <div
              class="headline"
              role="heading"
              aria-level="2">
              {{ t('LabelServersetup') }}
            </div>
            <v-form>
              <v-text-field
                v-model="server"
                :rules="[validateUrl]"
                :label="t('LabelGiturl')" />
              <v-text-field
                v-model="username"
                :label="t('LabelUsername')" />
              <v-text-field
                v-model="password"
                :label="t('LabelPassword')"
                :type="showPassword ? 'text' : 'password'">
                <template #append>
                  <v-icon
                    role="button"
                    tabindex="0"
                    :aria-label="
                      showPassword
                        ? t('LabelHidepassword')
                        : t('LabelShowpassword')
                    "
                    @click="showPassword = !showPassword"
                    @keydown.enter="showPassword = !showPassword"
                    @keydown.space.prevent="showPassword = !showPassword">
                    {{ showPassword ? 'mdi-eye' : 'mdi-eye-off' }}
                  </v-icon>
                </template>
              </v-text-field>
            </v-form>
            <div class="form-buttons">
              <v-btn @click="currentStep--">
                {{ t('LabelBack') }}
              </v-btn>
              <v-btn
                class="primary"
                @click="currentStep++">
                {{ t('LabelContinue') }}
              </v-btn>
            </div>
          </template>

          <template v-else-if="adapter === 'google-drive'">
            <div
              class="headline"
              role="heading"
              aria-level="2">
              {{ t('LabelGoogledrivesetup') }}
            </div>
            <v-form class="mt-2">
              <v-alert
                v-if="loginFlowError"
                dense
                color="error">
                {{ loginFlowError }}
              </v-alert>
              <v-btn
                color="primary"
                @click="loginGoogleDrive">
                {{ t('LabelLogingoogle') }}
              </v-btn>
              <p class="mt-2">
                {{ t('DescriptionLogingoogle') }}
              </p>
            </v-form>
            <div class="form-buttons">
              <v-btn @click="currentStep--">
                {{ t('LabelBack') }}
              </v-btn>
            </div>
          </template>

          <template v-else-if="adapter === 'dropbox'">
            <div
              class="headline"
              role="heading"
              aria-level="2">
              {{ t('LabelDropboxsetup') }}
            </div>
            <v-form class="mt-2">
              <v-alert
                v-if="loginFlowError"
                dense
                color="error">
                {{ loginFlowError }}
              </v-alert>
              <v-btn
                color="primary"
                @click="loginDropbox">
                {{ t('LabelLogindropbox') }}
              </v-btn>
              <p class="mt-2">
                {{ t('DescriptionLogindropbox') }}
              </p>
            </v-form>
            <div class="form-buttons">
              <v-btn @click="currentStep--">
                {{ t('LabelBack') }}
              </v-btn>
            </div>
          </template>
        </v-stepper-content>

        <v-stepper-content
          v-if="hasStep('folders')"
          :step="stepOf('folders')">
          <div
            class="headline"
            role="heading"
            aria-level="2">
            {{ t('LabelSyncfoldersetup') }}
          </div>
          <v-form>
            <template v-if="adapter === 'nextcloud-bookmarks'">
              <div
                class="text-h6"
                role="heading"
                aria-level="3">
                {{ t('LabelServerfolder') }}
              </div>
              <div class="caption">
                {{ t('DescriptionServerfolder') }}
              </div>
              <v-text-field
                v-model="serverRoot"
                :placeholder="'/'"
                :rules="[validateServerRoot]"
                :label="t('LabelServerfolder')" />
            </template>

            <template v-if="adapter === 'linkwarden'">
              <div
                class="text-h6"
                role="heading"
                aria-level="3">
                {{ t('LabelServerfolder') }}
              </div>
              <div class="caption">
                {{ t('DescriptionServerfolderlinkwarden') }}
              </div>
              <v-text-field
                v-model="serverFolder"
                :label="t('LabelServerfolder')" />
            </template>

            <template v-if="adapter === 'karakeep'">
              <div
                class="text-h6"
                role="heading"
                aria-level="3">
                {{ t('LabelServerfolder') }}
              </div>
              <div class="caption">
                {{ t('DescriptionServerfolderkarakeep') }}
              </div>
              <v-text-field
                v-model="serverFolder"
                :label="t('LabelServerfolder')" />
            </template>

            <template v-if="adapter === 'webdav'">
              <div
                class="text-h6"
                role="heading"
                aria-level="3">
                {{ t('LabelBookmarksfile') }}
              </div>
              <v-text-field
                v-model="bookmark_file"
                class="mb-2"
                append-icon="mdi-file-document"
                :rules="[validateBookmarksFile]"
                :label="t('LabelBookmarksfile')"
                :hint="t('DescriptionBookmarksfile')"
                :persistent-hint="true" />
              <OptionFileFolder v-model="bookmark_file_folder" />
              <OptionFileType v-model="bookmark_file_type" />
              <OptionBackups
                v-model="backups"
                :manage="false" />
            </template>

            <template v-if="adapter === 's3'">
              <div
                class="text-h6"
                role="heading"
                aria-level="3">
                {{ t('LabelBookmarksfile') }}
              </div>
              <v-text-field
                v-model="bookmark_file"
                class="mb-2"
                append-icon="mdi-file-document"
                :rules="[validateBookmarksFile]"
                :label="t('LabelBookmarksfile')"
                :hint="t('DescriptionBookmarksfiles3')"
                :persistent-hint="true" />
              <OptionFileFolder v-model="bookmark_file_folder" />
              <OptionFileType v-model="bookmark_file_type" />
              <OptionBackups
                v-model="backups"
                :manage="false" />
            </template>

            <template v-if="adapter === 'git'">
              <div
                class="text-h6"
                role="heading"
                aria-level="3">
                {{ t('LabelBookmarksfile') }}
              </div>
              <v-text-field
                v-model="bookmark_file"
                class="mb-2"
                append-icon="mdi-file-document"
                :rules="[validateBookmarksFile]"
                :label="t('LabelBookmarksfile')"
                :hint="t('DescriptionBookmarksfilegit')"
                :persistent-hint="true" />
              <OptionFileFolder v-model="bookmark_file_folder" />
              <OptionFileType v-model="bookmark_file_type" />
              <v-text-field
                v-model="branch"
                class="mb-2"
                :label="t('LabelGitbranch')" />
            </template>

            <template v-if="adapter === 'google-drive'">
              <div
                class="text-h6"
                role="heading"
                aria-level="3">
                {{ t('LabelBookmarksfile') }}
              </div>
              <v-text-field
                v-model="bookmark_file"
                append-icon="mdi-file-document"
                :rules="[validateBookmarksFileGoogle]"
                :label="t('LabelBookmarksfile')"
                :hint="t('DescriptionBookmarksfilegoogle')"
                :persistent-hint="true" />
              <OptionFileFolder v-model="bookmark_file_folder" />
              <v-text-field
                v-model="passphrase"
                :type="showPassphrase ? 'text' : 'password'"
                class="mt-2"
                :label="t('LabelPassphrase')"
                :hint="t('DescriptionPassphrase')"
                :persistent-hint="true">
                <template #append>
                  <v-icon
                    role="button"
                    tabindex="0"
                    :aria-label="
                      showPassphrase
                        ? t('LabelHidepassword')
                        : t('LabelShowpassword')
                    "
                    @click="showPassphrase = !showPassphrase"
                    @keydown.enter="showPassphrase = !showPassphrase"
                    @keydown.space.prevent="showPassphrase = !showPassphrase">
                    {{ showPassphrase ? 'mdi-eye' : 'mdi-eye-off' }}
                  </v-icon>
                </template>
              </v-text-field>
              <OptionBackups
                v-model="backups"
                :manage="false" />
            </template>

            <template v-if="adapter === 'dropbox'">
              <div
                class="text-h6"
                role="heading"
                aria-level="3">
                {{ t('LabelBookmarksfile') }}
              </div>
              <v-text-field
                v-model="bookmark_file"
                append-icon="mdi-file-document"
                :rules="[validateBookmarksFileDropbox]"
                :label="t('LabelBookmarksfile')"
                :hint="t('DescriptionBookmarksfiledropbox')"
                :persistent-hint="true" />
              <OptionFileFolder v-model="bookmark_file_folder" />
              <v-text-field
                v-model="passphrase"
                :type="showPassphrase ? 'text' : 'password'"
                class="mt-2"
                :label="t('LabelPassphrase')"
                :hint="t('DescriptionPassphrase')"
                :persistent-hint="true">
                <template #append>
                  <v-icon
                    role="button"
                    tabindex="0"
                    :aria-label="
                      showPassphrase
                        ? t('LabelHidepassword')
                        : t('LabelShowpassword')
                    "
                    @click="showPassphrase = !showPassphrase"
                    @keydown.enter="showPassphrase = !showPassphrase"
                    @keydown.space.prevent="showPassphrase = !showPassphrase">
                    {{ showPassphrase ? 'mdi-eye' : 'mdi-eye-off' }}
                  </v-icon>
                </template>
              </v-text-field>
              <OptionBackups
                v-model="backups"
                :manage="false" />
            </template>
            <OptionSyncFolder
              v-if="isBrowser"
              v-model="localRoot"
              :warn-if-browser-synced="true"
              :ignore-pinned-tabs.sync="ignorePinnedTabs" />
          </v-form>

          <div class="form-buttons pt-4">
            <v-btn @click="currentStep--">
              {{ t('LabelBack') }}
            </v-btn>
            <v-btn
              :disabled="isBrowser ? !localRoot : false"
              color="primary"
              @click="currentStep++">
              {{ t('LabelContinue') }}
            </v-btn>
          </div>
        </v-stepper-content>

        <v-stepper-content
          v-if="hasStep('behavior')"
          :step="stepOf('behavior')">
          <div
            class="headline"
            role="heading"
            aria-level="2">
            {{ t('LabelSyncbehaviorsetup') }}
          </div>
          <v-form>
            <OptionAutoSync v-model="enabled" />
            <OptionSyncOnStartup v-model="syncOnStartupEnabled" />
            <template v-if="isBrowser">
              <OptionSyncIntervalEnabled v-model="syncIntervalEnabled" />
              <OptionSyncInterval
                v-if="syncIntervalEnabled"
                v-model="syncInterval" />
              <OptionNotifyOnly
                :notify-only.sync="notifyOnly"
                :notifications-enabled.sync="notificationsEnabled" />
            </template>
            <OptionSyncStrategy v-model="strategy" />
            <OptionNestedSync
              v-if="isBrowser"
              v-model="nestedSync" />
            <v-switch
              v-if="adapter === 'nextcloud-bookmarks'"
              v-model="clickCountEnabled"
              :aria-label="t('LabelClickcount')"
              :label="t('LabelClickcount')"
              :hint="t('DescriptionClickcount')"
              :persistent-hint="true"
              dense
              class="mt-0 pt-0 mb-4" />
          </v-form>
          <div class="form-buttons">
            <v-btn @click="currentStep--">
              {{ t('LabelBack') }}
            </v-btn>
            <v-btn
              color="primary"
              @click="onCreate()">
              {{ t('LabelContinue') }}
            </v-btn>
          </div>
        </v-stepper-content>

        <v-stepper-content
          v-if="hasStep('target')"
          :step="stepOf('target')">
          <div
            class="headline"
            role="heading"
            aria-level="2">
            {{ targetHeadline }}
          </div>
          <v-form>
            <v-text-field
              v-if="useCase === 'tabsBackup'"
              v-model="deviceName"
              append-icon="mdi-devices"
              class="mt-2 mb-4"
              :rules="[validateDeviceName]"
              :label="t('LabelDeviceName')"
              :hint="t('DescriptionDeviceName')"
              :persistent-hint="true" />
            <OptionSyncFolder
              v-if="needsLocalFolder"
              v-model="localRoot"
              :allow-tabs="false"
              :warn-if-browser-synced="true"
              :warn-if-not-empty="useCase === 'tabsViewer'"
              :new-folder-title="useCase === 'tabsViewer' ? t('LabelTabsViewerFolder') : ''" />
            <template v-if="canEncrypt">
              <v-switch
                v-model="encrypt"
                :aria-label="t('LabelEncrypt')"
                :label="t('LabelEncrypt')"
                :hint="t('DescriptionEncrypt')"
                :persistent-hint="true"
                dense
                class="mt-2 mb-2" />
              <v-text-field
                v-if="encrypt"
                v-model="passphrase"
                class="mt-2"
                :label="t('LabelPassphrase')"
                :hint="t('DescriptionPassphrase')"
                :persistent-hint="true"
                :type="showPassphrase ? 'text' : 'password'">
                <template #append>
                  <v-icon
                    role="button"
                    tabindex="0"
                    :aria-label="
                      showPassphrase
                        ? t('LabelHidepassword')
                        : t('LabelShowpassword')
                    "
                    @click="showPassphrase = !showPassphrase"
                    @keydown.enter="showPassphrase = !showPassphrase"
                    @keydown.space.prevent="showPassphrase = !showPassphrase">
                    {{ showPassphrase ? 'mdi-eye' : 'mdi-eye-off' }}
                  </v-icon>
                </template>
              </v-text-field>
            </template>
          </v-form>
          <div class="form-buttons pt-4">
            <v-btn @click="currentStep--">
              {{ t('LabelBack') }}
            </v-btn>
            <v-btn
              :disabled="!isTargetComplete"
              color="primary"
              @click="currentStep++">
              {{ t('LabelContinue') }}
            </v-btn>
          </div>
        </v-stepper-content>

        <v-stepper-content
          v-if="hasStep('summary')"
          :step="stepOf('summary')">
          <div
            class="headline"
            role="heading"
            aria-level="2">
            {{ t('LabelQuickSummary') }}
          </div>
          <v-form>
            <v-text-field
              v-model="label"
              append-icon="mdi-label"
              class="mt-2"
              :label="t('LabelAccountlabel')" />
            <v-list
              dense
              class="pa-0">
              <v-list-item
                v-for="item in summary"
                :key="item.label"
                class="px-0">
                <v-list-item-content>
                  <v-list-item-subtitle>{{ item.label }}</v-list-item-subtitle>
                  <v-list-item-title class="text-wrap">
                    {{ item.value }}
                  </v-list-item-title>
                </v-list-item-content>
              </v-list-item>
            </v-list>
            <div class="caption">
              {{ t('DescriptionQuickSummary') }}
            </div>
          </v-form>
          <div class="form-buttons">
            <v-btn @click="currentStep--">
              {{ t('LabelBack') }}
            </v-btn>
            <div>
              <v-btn
                class="me-2"
                @click="onCustomize">
                {{ t('LabelCustomize') }}
              </v-btn>
              <v-btn
                color="primary"
                @click="onCreate()">
                {{ t('LabelCreate') }}
              </v-btn>
            </div>
          </div>
        </v-stepper-content>

        <v-stepper-content :step="stepOf('done')">
          <div
            class="headline"
            role="heading"
            aria-level="2">
            {{ t('LabelAccountcreated') }}
            <v-icon aria-hidden="true">
              mdi-check
            </v-icon>
          </div>
          <v-form>
            <div v-if="isBrowser">
              {{ t('DescriptionAccountcreated') }}
            </div>
          </v-form>
        </v-stepper-content>
      </v-stepper-items>
    </v-stepper>
  </v-container>
</template>

<script>
/* globals IS_BROWSER */
import { actions } from '../store/definitions'
import OptionSyncFolder from '../components/OptionSyncFolder'
import OptionSyncInterval from '../components/OptionSyncInterval'
import OptionSyncStrategy from '../components/OptionSyncStrategy'
import OptionNestedSync from '../components/OptionNestedSync'
import OptionFileType from '../components/OptionFileType'
import OptionSyncIntervalEnabled from '../components/OptionSyncIntervalEnabled.vue'
import OptionAutoSync from '../components/OptionAutoSync.vue'
import OptionClientCert from '../components/OptionClientCert.vue'
import OptionSyncOnStartup from '../components/OptionSyncOnStartup.vue'
import OptionNotifyOnly from '../components/OptionNotifyOnly.vue'
import OptionFileFolder from '../components/OptionFileFolder.vue'
import OptionBackups from '../components/OptionBackups.vue'
import {
  ENCRYPTABLE_SERVICES,
  TAB_USE_CASES,
  getQuickServerLocation,
  getQuickServices,
  getQuickSyncBehavior,
  getQuickUseCases,
  guessDeviceName,
  sanitizeDeviceName,
} from '../../lib/QuickSetup'

const ADVANCED_STEPS = ['adapter', 'label', 'login', 'folders', 'behavior', 'done']

const USE_CASE_ICONS = {
  bookmarks: 'mdi-bookmark-multiple',
  tabs: 'mdi-tab',
  tabsBackup: 'mdi-backup-restore',
  tabsByHand: 'mdi-hand-back-right',
  tabsViewer: 'mdi-eye',
}

export default {
  name: 'NewAccount',
  components: {
    OptionBackups,
    OptionFileFolder,
    OptionSyncOnStartup,
    OptionNotifyOnly,
    OptionClientCert,
    OptionAutoSync,
    OptionSyncIntervalEnabled,
    OptionFileType,
    OptionNestedSync,
    OptionSyncStrategy,
    OptionSyncInterval,
    OptionSyncFolder,
  },
  data() {
    return {
      // null: the choice between quick and advanced setup
      setupMode: null,
      useCase: 'bookmarks',
      deviceName: typeof navigator !== 'undefined' ? guessDeviceName(navigator.userAgent) : '',
      encrypt: false,
      localFolderPath: '',
      currentStep: 0,
      isServerTestRunning: false,
      serverTestError: '',
      serverTestSuccessful: false,
      loginFlowError: '',
      server: 'https://',
      branch: 'main',
      region: 'us-east-1',
      bucket: '',
      pathStyle: true,
      username: '',
      password: '',
      passphrase: '',
      refreshToken: '',
      bookmark_file: 'bookmarks.xbel',
      bookmark_file_type: 'xbel',
      bookmark_file_folder: '',
      // FileBackups, for the file-based adapters but Git (see onCreate)
      backups: true,
      serverFolder: 'Floccus',
      serverRoot: '',
      localRoot: null,
      syncInterval: 15,
      strategy: 'default',
      enabled: true,
      syncIntervalEnabled: IS_BROWSER,
      syncOnStartupEnabled: false,
      notifyOnly: false,
      notificationsEnabled: false,
      nestedSync: true,
      ignorePinnedTabs: true,
      showPassword: false,
      showPassphrase: false,
      clickCountEnabled: false,
      includeCredentials: false,
      label: '',
      adapter: 'nextcloud-bookmarks',
      predefinedWebdavUrls: {
        'Custom Server URL': 'https://',
        '1&1 Online-Speicher (DSL)': 'https://sd2dav.1und1.de/',
        '1&1 Online-Speicher (Webhosting)': 'https://webdav.office.1und1.de/',
        blaucloud: 'https://{username}.blaucloud.de/remote.php/webdav/',
        Disroot: 'https://cloud.disroot.org/remote.php/webdav/',
        freenetcloud: 'https://webmail.freenet.de/webdav/',
        'GMX MediaCenter': 'https://webdav.mc.gmx.net/',
        'HiDrive IONOS': 'https://webdav.hidrive.ionos.com/',
        'HiDrive Strato': 'https://webdav.hidrive.strato.com/',
        IceDrive: 'https://webdav.icedrive.io/',
        kDrive: 'https://connect.drive.infomaniak.com/',
        Koofr: 'https://app.koofr.net/dav/Koofr/',
        MagentaCLOUD: 'https://magentacloud.de/remote.php/webdav/',
        'Mailbox.org': 'https://dav.mailbox.org/servlet/webdav.infostore/',
        'pCloud (EU)': 'https://ewebdav.pcloud.com/',
        'pCloud (US)': 'https://webdav.pcloud.com/',
        'WEB.DE Online-Speicher': 'https://webdav.smartdrive.web.de/',
      },
      adapters: [
        {
          type: 'nextcloud-bookmarks',
          label: this.t('LabelAdapternextcloudfolders'),
          description: this.t('DescriptionAdapternextcloudfolders'),
        },
        {
          type: 'linkwarden',
          label: this.t('LabelAdapterlinkwarden'),
          description: this.t('DescriptionAdapterlinkwarden'),
        },
        {
          type: 'karakeep',
          label: this.t('LabelAdapterKarakeep'),
          description: this.t('DescriptionAdapterKarakeep'),
        },
        {
          type: 'webdav',
          label: this.t('LabelAdapterwebdav'),
          description: this.t('DescriptionAdapterwebdav'),
        },
        {
          type: 's3',
          label: this.t('LabelAdapters3'),
          description: this.t('DescriptionAdapters3'),
        },
        {
          type: 'git',
          label: this.t('LabelAdaptergit'),
          description: this.t('DescriptionAdaptergit'),
        },
        {
          type: 'google-drive',
          label: this.t('LabelAdaptergoogledrive'),
          description: this.t('DescriptionAdaptergoogledrive'),
        },
        {
          type: 'dropbox',
          label: this.t('LabelAdapterdropbox'),
          description: this.t('DescriptionAdapterdropbox'),
        },
      ],
    }
  },
  computed: {
    steps() {
      if (this.setupMode !== 'quick') {
        return ADVANCED_STEPS
      }
      return [
        'useCase',
        'adapter',
        'login',
        ...(this.hasTargetStep ? ['target'] : []),
        'summary',
        'done',
      ]
    },
    headerSteps() {
      return this.steps.filter(key => key !== 'done')
    },
    quickUseCases() {
      return getQuickUseCases(this.isBrowser).map(type => ({
        type,
        icon: USE_CASE_ICONS[type],
        label: this.t('LabelQuickUseCase' + type),
        description: this.t('DescriptionQuickUseCase' + type),
      }))
    },
    availableAdapters() {
      if (this.setupMode !== 'quick') {
        return this.adapters
      }
      const services = getQuickServices(this.useCase)
      return this.adapters.filter(a => services.includes(a.type))
    },
    canEncrypt() {
      return ENCRYPTABLE_SERVICES.includes(this.adapter)
    },
    needsLocalFolder() {
      return this.isBrowser && !TAB_USE_CASES.includes(this.useCase)
    },
    hasTargetStep() {
      return this.useCase === 'tabsBackup' || this.needsLocalFolder || this.canEncrypt
    },
    targetHeadline() {
      if (this.needsLocalFolder) {
        return this.t('LabelQuickTargetFolder')
      }
      if (this.useCase === 'tabsBackup') {
        return this.t('LabelQuickTargetDevice')
      }
      return this.t('LabelQuickTargetEncryption')
    },
    isTargetComplete() {
      if (this.useCase === 'tabsBackup' && this.validateDeviceName(this.deviceName) !== true) {
        return false
      }
      if (this.needsLocalFolder && !this.localRoot) {
        return false
      }
      return !(this.canEncrypt && this.encrypt && !this.passphrase)
    },
    summary() {
      const adapter = this.adapters.find(a => a.type === this.adapter)
      const items = [
        { label: this.t('LabelQuickSummaryService'), value: adapter ? adapter.label : this.adapter },
      ]
      const account = this.adapter === 'google-drive' || this.adapter === 'dropbox'
        ? this.username
        : [this.username, this.server].filter(Boolean).join(' @ ')
      if (account) {
        items.push({ label: this.t('LabelQuickSummaryAccount'), value: account })
      }
      if (this.adapter === 's3') {
        items.push({ label: this.t('LabelS3bucket'), value: this.bucket })
      }
      if (this.adapter === 'git') {
        items.push({ label: this.t('LabelGitbranch'), value: this.branch })
      }
      if (this.adapter === 'nextcloud-bookmarks') {
        items.push({ label: this.t('LabelServerfolder'), value: this.serverRoot || '/' })
      } else if (this.adapter === 'linkwarden' || this.adapter === 'karakeep') {
        items.push({ label: this.t('LabelServerfolder'), value: this.serverFolder })
      } else {
        items.push({ label: this.t('LabelBookmarksfile'), value: this.bookmark_file })
        if (this.bookmark_file_folder) {
          items.push({ label: this.t('LabelFileFolder'), value: this.bookmark_file_folder })
        }
      }
      if (this.isBrowser) {
        items.push({
          label: this.t('LabelLocaltarget'),
          value: this.localRoot === 'tabs' ? this.t('LabelSyncTabs') : this.localFolderPath,
        })
      }
      items.push({
        label: this.t('LabelStrategy'),
        value: this.t({
          default: 'LabelStrategydefault',
          slave: 'LabelStrategyslave',
          overwrite: 'LabelStrategyoverwrite',
        }[this.strategy]),
      })
      const triggers = [
        this.enabled && this.t('LabelAutosync'),
        this.syncIntervalEnabled && this.isBrowser && this.t('LabelSyncintervalenabled'),
        this.syncOnStartupEnabled && this.t('LabelSynconstartup'),
      ].filter(Boolean)
      items.push({
        label: this.t('LabelQuickSummaryTriggers'),
        value: triggers.length ? triggers.join(', ') : this.t('LabelQuickSummaryManual'),
      })
      if (this.canEncrypt) {
        items.push({
          label: this.t('LabelEncrypt'),
          value: this.encrypt ? this.t('LabelYes') : this.t('LabelNo'),
        })
      }
      return items
    },
    isLoginFlowRunning() {
      return this.$store.state.loginFlow.isRunning
    },
    serverisNotHttps() {
      return !this.server.startsWith('https')
        ? this.t('DescriptionNonhttps')
        : ''
    },
  },
  watch: {
    currentStep() {
      if (this.setupMode !== 'quick') {
        return
      }
      const key = this.steps[this.currentStep]
      if (key === 'target') {
        this.prepareTarget()
      }
      if (key === 'summary') {
        this.applyQuickDefaults()
      }
    },
    useCase() {
      // A folder picked for one use case may be the wrong one for another
      // (the viewer replaces its contents)
      this.localRoot = null
      if (!this.availableAdapters.some(a => a.type === this.adapter)) {
        this.adapter = this.availableAdapters[0].type
      }
    },
    encrypt() {
      if (!this.encrypt) {
        this.passphrase = ''
      }
    },
    clickCountEnabled() {
      if (this.clickCountEnabled) {
        this.requestHistoryPermissions()
      }
    },
  },
  async mounted() {
    if (this.isBrowser) {
      return
    }
    // The app may have been killed while the user logged in (#2393)
    const pendingLoginFlow = await this.$store.dispatch(
      actions.GET_PENDING_LOGIN_FLOW
    )
    if (!pendingLoginFlow) {
      return
    }
    // Back into the setup the login was started from; a flow from before the
    // quick setup existed has no context
    const context = pendingLoginFlow.context || {}
    const isQuick = context.setupMode === 'quick' &&
      getQuickUseCases(this.isBrowser).includes(context.useCase)
    this.setupMode = isQuick ? 'quick' : 'advanced'
    if (isQuick) {
      this.useCase = context.useCase
    }
    this.adapter = 'nextcloud-bookmarks'
    this.server = pendingLoginFlow.server
    this.serverTestSuccessful = true
    this.currentStep = this.stepOf('login')
    await this.runLoginFlow(actions.RESUME_LOGIN_FLOW)
  },
  backButton() {
    if (this.setupMode !== null) {
      this.onBack()
      return true
    }
    this.$router.push({ name: 'HOME' })
  },
  methods: {
    hasStep(key) {
      return this.steps.includes(key)
    },
    stepOf(key) {
      return this.steps.indexOf(key)
    },
    startSetup(mode) {
      // Coming back from the other setup must not carry its choices over
      Object.assign(this.$data, this.$options.data.call(this))
      this.setupMode = mode
      this.currentStep = 0
    },
    onBack() {
      if (this.currentStep > 0) {
        this.currentStep--
        return
      }
      this.setupMode = null
    },
    onChooseUseCase(useCase) {
      this.useCase = useCase
      this.currentStep++
    },
    async prepareTarget() {
      if (!this.isBrowser || this.useCase !== 'bookmarks' || this.localRoot) {
        return
      }
      // Most people want their bookmarks bar synced, unless another profile
      // already syncs it
      const BrowserTree = (await import('../../lib/browser/BrowserTree')).default
      try {
        const toolbarId = await BrowserTree.getToolbarFolderId()
        const taken = Object.values(this.$store.state.accounts)
          .some(account => account.data && String(account.data.localRoot) === String(toolbarId))
        if (toolbarId && !taken && !this.localRoot) {
          this.localRoot = toolbarId
        }
      } catch (e) {
        console.warn(e)
      }
    },
    async applyQuickDefaults() {
      Object.assign(this, getQuickServerLocation(this.useCase, this.adapter, this.deviceName))
      Object.assign(this, getQuickSyncBehavior(this.useCase, this.isBrowser))
      this.bookmark_file_type = 'xbel'
      this.backups = true
      this.syncInterval = 15
      this.notifyOnly = false
      this.notificationsEnabled = false
      this.clickCountEnabled = false
      this.includeCredentials = false
      if (!this.encrypt) {
        this.passphrase = ''
      }
      if (TAB_USE_CASES.includes(this.useCase)) {
        this.localRoot = this.isBrowser ? 'tabs' : null
        this.ignorePinnedTabs = true
      }
      this.label = this.useCase === 'tabsBackup'
        ? this.t('LabelQuickProfiletabsBackup', [sanitizeDeviceName(this.deviceName)])
        : this.t('LabelQuickProfile' + this.useCase)
      this.localFolderPath = ''
      if (this.isBrowser && this.localRoot && this.localRoot !== 'tabs') {
        const BrowserTree = (await import('../../lib/browser/BrowserTree')).default
        this.localFolderPath = decodeURIComponent(
          await BrowserTree.getPathFromLocalId(this.localRoot)
        ) + '/'
      }
    },
    onCustomize() {
      // Everything is filled in already; the advanced setup continues where
      // its login step would have left off
      this.setupMode = 'advanced'
      this.currentStep = this.stepOf('folders')
    },
    validateDeviceName(name) {
      return Boolean(sanitizeDeviceName(name || ''))
    },
    async onCreate() {
      const accountId = await this.$store.dispatch('CREATE_ACCOUNT', {
        type: this.adapter,
        url: this.server,
        username: this.username,
        password: this.password,
        enabled: this.enabled,
        syncIntervalEnabled: this.syncIntervalEnabled,
        syncOnStartupEnabled: this.syncOnStartupEnabled,
        notifyOnly: this.notifyOnly,
        notificationsEnabled: this.notificationsEnabled,
        label: this.label,
        ...(this.adapter === 'nextcloud-bookmarks' && {
          serverRoot: this.serverRoot,
          clickCountEnabled: this.clickCountEnabled,
        }),
        ...(this.adapter === 'linkwarden' && {
          serverFolder: this.serverFolder,
          // Existing profiles default to false, see LinkwardenConfig#syncOrder
          syncOrder: true,
        }),
        ...(this.adapter === 'karakeep' && { serverFolder: this.serverFolder }),
        ...(this.adapter === 'git' && { branch: this.branch }),
        ...(this.adapter === 's3' && {
          region: this.region,
          bucket: this.bucket,
          pathStyle: this.pathStyle,
        }),
        ...((this.adapter === 'webdav' ||
          this.adapter === 's3' ||
          this.adapter === 'google-drive' ||
          this.adapter === 'dropbox' ||
          this.adapter === 'git') && { bookmark_file: this.bookmark_file }),
        ...((this.adapter === 'webdav' ||
          this.adapter === 's3' ||
          this.adapter === 'google-drive' ||
          this.adapter === 'dropbox' ||
          this.adapter === 'git') && {
          bookmark_file_type: this.bookmark_file_type,
          bookmark_file_folder: this.bookmark_file_folder,
        }),
        // Backups of the file (FileBackups) -- not Git, which has its history.
        // On by default for new profiles (a switch in the advanced setup);
        // existing profiles default to off, see IAccountData#backups
        ...((this.adapter === 'webdav' ||
          this.adapter === 's3' ||
          this.adapter === 'google-drive' ||
          this.adapter === 'dropbox') && { backups: this.backups }),
        ...(this.adapter === 'google-drive' && {
          refreshToken: this.refreshToken,
        }),
        ...(this.adapter === 'dropbox' && { refreshToken: this.refreshToken }),
        ...(this.passphrase && { passphrase: this.passphrase }),
        ...(this.adapter === 'google-drive' &&
          this.passphrase && { password: this.passphrase }),
        ...(this.adapter === 'dropbox' &&
          this.passphrase && { password: this.passphrase }),
        ...(this.adapter === 'webdav' && {
          includeCredentials: this.includeCredentials,
        }),
        ...(this.isBrowser && { localRoot: this.localRoot }),
        syncInterval: this.syncInterval,
        strategy: this.strategy,
        ...(this.isBrowser && { nestedSync: this.nestedSync }),
        ...(this.isBrowser && this.localRoot === 'tabs' && {
          ignorePinnedTabs: this.ignorePinnedTabs,
        }),
      })
      this.currentStep++
      if (!this.isBrowser) {
        setTimeout(() => {
          this.$router.push({ name: 'TREE', params: { accountId } })
          this.$store.dispatch(actions.TRIGGER_SYNC, accountId)
        }, 2000)
      }
    },
    async testNextcloudServer() {
      this.isServerTestRunning = true
      this.serverTestError = ''
      try {
        await this.$store.dispatch(actions.TEST_NEXTCLOUD_SERVER, this.server)
        this.serverTestSuccessful = true
      } catch (e) {
        this.serverTestError = e.message
      }
      this.isServerTestRunning = false
    },
    async testLinkwardenServer() {
      this.isServerTestRunning = true
      this.serverTestError = ''
      try {
        await this.$store.dispatch(actions.TEST_LINKWARDEN_SERVER, {
          rootUrl: this.server,
          username: this.username,
          token: this.password,
        })
        this.serverTestSuccessful = true
        this.currentStep++
      } catch (e) {
        this.serverTestError = e.message
      }
      this.isServerTestRunning = false
    },
    async testKarakeepServer() {
      this.isServerTestRunning = true
      this.serverTestError = ''
      try {
        await this.$store.dispatch(actions.TEST_KARAKEEP_SERVER, {
          rootUrl: this.server,
          username: this.username,
          token: this.password,
        })
        this.serverTestSuccessful = true
        this.currentStep++
      } catch (e) {
        this.serverTestError = e.message
      }
      this.isServerTestRunning = false
    },
    async testWebdavServer() {
      this.isServerTestRunning = true
      this.serverTestError = ''
      try {
        await this.$store.dispatch(actions.TEST_WEBDAV_SERVER, {
          rootUrl: this.server,
          username: this.username,
          password: this.password,
          includeCredentials: this.includeCredentials,
        })
        this.serverTestSuccessful = true
        this.currentStep++
      } catch (e) {
        this.serverTestError = e.message
      }
      this.isServerTestRunning = false
    },
    async testS3Server() {
      this.isServerTestRunning = true
      this.serverTestError = ''
      try {
        await this.$store.dispatch(actions.TEST_S3_SERVER, {
          url: this.server,
          region: this.region,
          bucket: this.bucket,
          pathStyle: this.pathStyle,
          username: this.username,
          password: this.password,
        })
        this.serverTestSuccessful = true
        this.currentStep++
      } catch (e) {
        this.serverTestError = e.message
      }
      this.isServerTestRunning = false
    },
    async loginGoogleDrive() {
      if (this.isBrowser) {
        await this.$store.dispatch(actions.REQUEST_NETWORK_PERMISSIONS)
      }
      const GoogleDriveAdapter = (
        await import('../../lib/adapters/GoogleDrive')
      ).default
      try {
        const { refresh_token, username } = await GoogleDriveAdapter.authorize()
        if (refresh_token) {
          this.authorized = true
          this.refreshToken = refresh_token
          this.username = username
          this.currentStep++
        }
      } catch (e) {
        this.loginFlowError = e.message
      }
    },
    async loginDropbox() {
      if (this.isBrowser) {
        await this.$store.dispatch(actions.REQUEST_NETWORK_PERMISSIONS)
      }
      const DropboxAdapter = (await import('../../lib/adapters/Dropbox'))
        .default
      try {
        const { refresh_token, username } = await DropboxAdapter.authorize()
        if (refresh_token) {
          this.authorized = true
          this.refreshToken = refresh_token
          this.username = username
          this.currentStep++
        }
      } catch (e) {
        this.loginFlowError = e.message
      }
    },
    onFlowStart() {
      return this.runLoginFlow(actions.START_LOGIN_FLOW)
    },
    async runLoginFlow(action) {
      this.loginFlowError = null
      try {
        const credentials = await this.$store.dispatch(action, {
          server: this.server,
          context: { setupMode: this.setupMode, useCase: this.useCase },
        })
        this.username = credentials.username
        this.password = credentials.password
        this.currentStep++
      } catch (e) {
        this.loginFlowError = e.message
      }
    },
    async onFlowStop() {
      await this.$store.dispatch('STOP_LOGIN_FLOW')
    },
    validateServerRoot(path) {
      return (
        !path ||
        path === '/' ||
        (path[0] === '/' && path[path.length - 1] !== '/')
      )
    },
    validateUrl(str) {
      try {
        const u = new URL(str)
        return Boolean(u) && u.protocol.startsWith('http')
      } catch (e) {
        return false
      }
    },
    validateBookmarksFile(path) {
      return path[0] !== '/' && path[path.length - 1] !== '/'
    },
    validateBucket(name) {
      return Boolean(name) && !name.includes('/')
    },
    validateBookmarksFileGoogle(path) {
      return !path.includes('/')
    },
    validateBookmarksFileDropbox(path) {
      return !path.includes('/')
    },
    requestHistoryPermissions() {
      this.$store.dispatch(actions.REQUEST_HISTORY_PERMISSIONS)
    },
  },
}
</script>

<style scoped>
.options {
  max-width: 600px;
  margin: 0 auto;
}

.form-buttons {
  display: flex;
  flex-direction: row;
  justify-content: space-between;
  padding-top: 8px;
  padding-bottom: 8px;
}

.v-stepper__content {
  margin-left: 0;
  margin-right: 0;
  padding-left: 0;
  padding-right: 0;
}

.v-stepper__content .v-form,
.v-stepper__content .headline,
.v-stepper__content .form-buttons {
  padding-left: 24px;
  padding-right: 24px;
}

.headline {
  margin-bottom: 16px;
}
</style>
