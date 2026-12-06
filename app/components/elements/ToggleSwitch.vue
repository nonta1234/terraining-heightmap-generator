<script setup lang="ts">
interface Props {
  /** Id of the hidden checkbox, for an outer `<label for>`. The switch itself does not rely on it */
  name: string
  modelValue?: boolean
  value?: boolean
  disabled?: boolean
  /** Accessible name when no outer label names the switch */
  label?: string
}

interface Emits {
  (e: 'update:modelValue' | 'change', value: boolean): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const _value = computed(() => props.modelValue === undefined ? props.value : props.modelValue)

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
  <div class="toggle-switch">
    <!-- An outer <label for="name"> toggles through this checkbox -->
    <input :id="props.name" class="input" type="checkbox" :checked="_value" tabindex="-1" :disabled="props.disabled" @change="toggle">
    <!-- Clicks are handled here, not through the id, so a repeated name cannot toggle another switch -->
    <span
      class="label"
      role="switch"
      :aria-checked="!!_value"
      :aria-disabled="props.disabled || undefined"
      :aria-label="props.label"
      :tabindex="props.disabled ? -1 : 0"
      @click="toggle"
      @keydown="onKeydown"
    ></span>
  </div>
</template>

<style lang="scss" scoped>
.toggle-switch {
  display: table;
}

.input {
  display: none;

  &:checked + .label {
    background-color: rgba(255, 255, 255, .2);

    &:focus {
      outline: solid 1px #DFE5E8;
    }

    &::before {
      left: calc(100% - 1.3125rem);
      background-color: #DFE5E8;
    }
  }

  &:disabled + .label {
    background-color: $inputBg;

    &::before {
      background-color: transparent;
    }
  }
}

.label {
  display: block;
  position: relative;
  width: 3rem;
  height: 1.5rem;
  border-radius: .75rem;
  background-color: $inputBg;
  cursor: pointer;
  outline: none;

  &:focus {
    outline: solid 1px $borderColor;
    background-color: $inputBgF;
  }

  &::before {
    position: absolute;
    top: .1875rem;
    left: .1875rem;
    width: 1.125rem;
    height: 1.125rem;
    border-radius: .5625rem;
    background-color: $borderColor;
    transition: .3s;
    content: "";
  }
}
</style>
