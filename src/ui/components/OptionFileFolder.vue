<template>
  <v-text-field
    :value="value"
    :placeholder="'/'"
    append-icon="mdi-folder"
    class="mt-2 mb-2"
    :rules="[validate]"
    :label="t('LabelFileFolder')"
    :hint="t('DescriptionFileFolder')"
    :persistent-hint="true"
    @input="$emit('input', $event)" />
</template>

<script>
export default {
  name: 'OptionFileFolder',
  props: {
    value: { type: String, default: '' },
  },
  methods: {
    // the same syntax as Nextcloud's server folder
    validate(path) {
      return (
        !path ||
        path === '/' ||
        (path[0] === '/' && path[path.length - 1] !== '/')
      )
    },
  },
}
</script>
