<script setup lang="ts">
interface Props {
  /** Id of the hidden checkbox, for an outer `<label for>`. The button itself does not rely on it */
  name: string
  modelValue?: boolean
  value?: boolean
  icon: string[]
  checkedIcon?: string[]
  iconClass?: string
  checkedIconClass?: string
  disabled?: boolean
  noShadow?: boolean
  /** Accessible name (the icon alone has none) */
  label?: string
}

interface Emits {
  (e: 'update:modelValue' | 'change', newValue: boolean): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const _value = computed(() => typeof props.modelValue === 'undefined' ? props.value : props.modelValue)

const toggle = () => {
  if (props.disabled) return
  emit('update:modelValue', !_value.value)
  emit('change', !_value.value)
}

const onKeydown = (e: KeyboardEvent) => {
  if (e.key !== 'Enter' && e.key !== ' ') return
  // No page scroll on Space, and one toggle per press (no auto-repeat)
  e.preventDefault()
  if (!e.repeat) toggle()
}
</script>

<template>
  <div class="toggle-icon">
    <!-- Bound, not watched: a toggle that starts disabled must be disabled from the start -->
    <input :id="name" class="input" type="checkbox" :checked="_value" tabindex="-1" :disabled="disabled" @change="toggle">
    <!-- Clicks are handled here, not through the id, so a repeated name cannot toggle another button -->
    <span
      :class="['label', { shadow: !noShadow }]"
      role="button"
      :aria-pressed="!!_value"
      :aria-label="label"
      :tabindex="disabled ? -1 : 0"
      @click="toggle"
      @keydown="onKeydown"
    >
      <template v-if="checkedIcon">
        <font-awesome-icon v-show="!_value" :icon="icon" :class="iconClass" />
        <font-awesome-icon v-show="_value" :icon="checkedIcon" :class="checkedIconClass" />
      </template>
      <template v-else>
        <font-awesome-icon :icon="icon" :class="iconClass" />
      </template>
    </span>
  </div>
</template>

<style lang="scss" scoped>
.input {
  display: none;
}

.input:checked+.label {
  color: $textColor;
}

.input:disabled+.label {
  display: none;
}

.label {
  display: block;
  color: $textDisabled;
  cursor: pointer;
  outline: none;
}

.shadow {
  &:focus {
    svg {
      filter: drop-shadow(0px 0px 3px rgba(0, 206, 209, .9));
    }
  }
}
</style>
