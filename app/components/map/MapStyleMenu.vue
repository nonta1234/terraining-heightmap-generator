<script setup lang="ts">
// The menu of the map's Style control: mounted as its own Vue app by StyleButton (composables/map/controls/style.ts),
// so the components it uses are imported here
import type { OptionItem } from '~/types/types'
import { styleList } from '~/utils/const'
import SelectMenu from '~/components/elements/SelectMenu.vue'

const props = defineProps<{ modelValue: string | number }>()
const emit = defineEmits<{ 'update:modelValue': [value: string | number] }>()

const selectedValue = ref(props.modelValue)
watch(() => props.modelValue, (v) => {
  selectedValue.value = v
})
// Not immediate: only a choice in the menu sets a style (the first one comes with the map)
watch(selectedValue, (v) => {
  emit('update:modelValue', v)
})

const options: OptionItem[] = Object.values(styleList).map(({ value, label }) => ({ value, label }))
options.unshift({ type: 'header', label: '--Select Style--' })

const handleUpdate = (value: string | number | undefined) => {
  if (value !== undefined) selectedValue.value = value
}
</script>

<template>
  <SelectMenu menu-position="left" :gap="4" :options="options" :model-value="selectedValue" @update:model-value="handleUpdate">
    <template #icon>
      <svg xmlns="http://www.w3.org/2000/svg" height="19px" viewBox="0 0 576 512" fill="#F1F3F4"><path d="M264.5 5.2c14.9-6.9 32.1-6.9 47 0l218.6 101c8.5 3.9 13.9 12.4 13.9 21.8s-5.4 17.9-13.9 21.8l-218.6 101c-14.9 6.9-32.1 6.9-47 0L45.9 149.8C37.4 145.8 32 137.3 32 128s5.4-17.9 13.9-21.8L264.5 5.2zM476.9 209.6l53.2 24.6c8.5 3.9 13.9 12.4 13.9 21.8s-5.4 17.9-13.9 21.8l-218.6 101c-14.9 6.9-32.1 6.9-47 0L45.9 277.8C37.4 273.8 32 265.3 32 256s5.4-17.9 13.9-21.8l53.2-24.6 152 70.2c23.4 10.8 50.4 10.8 73.8 0l152-70.2zm-152 198.2l152-70.2 53.2 24.6c8.5 3.9 13.9 12.4 13.9 21.8s-5.4 17.9-13.9 21.8l-218.6 101c-14.9 6.9-32.1 6.9-47 0L45.9 405.8C37.4 401.8 32 393.3 32 384s5.4-17.9 13.9-21.8l53.2-24.6 152 70.2c23.4 10.8 50.4 10.8 73.8 0z" /></svg>
    </template>
  </SelectMenu>
</template>
