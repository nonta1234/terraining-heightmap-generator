<script lang="ts">
export default defineComponent({
  inheritAttrs: false,
})
</script>

<script setup lang="ts">
interface Props {
  value?: number
  modelValue?: number
  /** Precision: values snap to multiples of it, and it sets the decimals shown */
  step?: number
  /** Arrow key amount; defaults to step. Keep it a multiple of step, or the snap undoes the move */
  increment?: number
  max?: number
  min?: number
  disabled?: boolean
  inputId?: string
  inputClass?: string
  textHidden?: boolean
  unit?: string
}

interface Emits {
  (e: 'input'): void
  (e: 'update:modelValue' | 'change', value: number): void
}

const nInput = ref<HTMLInputElement>()

const props = withDefaults(defineProps<Props>(), {
  value: undefined,
  modelValue: undefined,
  step: 1,
  increment: undefined,
  max: 9999,
  min: 0,
  disabled: false,
  inputId: undefined,
  inputClass: undefined,
  textHidden: false,
  unit: '',
})

const emit = defineEmits<Emits>()

let isComposing = false

function omit<T extends Record<string, any>, K extends keyof T>(
  object: T,
  keysToOmit: K[] | any[],
): Pick<T, Exclude<keyof T, K>> {
  const result = { ...object }

  for (const key of keysToOmit) {
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete result[key]
  }

  return result
}

const $attrs = useAttrs()
const attrs = computed(() => omit($attrs, ['class']))

/** Number of decimals of a step, also for exponent notation such as 1e-7 */
const countDecimals = (n: number) => {
  const [mantissa = '', exponent] = n.toString().split('e')
  const digits = mantissa.split('.')[1]?.length ?? 0
  return Math.max(digits - (exponent ? parseInt(exponent) : 0), 0)
}

const decimalDigits = countDecimals(props.step)
const scale = 10 ** decimalDigits

const committedValue = () => (props.modelValue ?? props.value) || 0

const displayText = computed(() => props.textHidden ? '' : committedValue().toFixed(decimalDigits))
const inputValue = ref(committedValue())
/** True while the text has been edited and not committed yet */
let isDirty = false

// Follow values set from outside (reset, load) so the arrow keys count from the current value. The field then shows
// the new value in place of any typed text, so that text is no longer pending
watch(committedValue, (v) => {
  inputValue.value = v
  if (isDirty) {
    isDirty = false
    nInput.value?.removeAttribute('input')
  }
})

const arrowAmount = computed(() => props.increment ?? props.step)

/** The value as read out, with its unit (e.g. "30 m") */
const valueText = computed(() => props.unit ? `${displayText.value} ${props.unit}` : displayText.value)

// The iOS decimal keypad has no minus sign
const inputMode = computed(() => props.min < 0 ? 'text' : 'decimal')

const filter = (src: string) => {
  return src
    .replace(/[０-９．]/g, (s) => {
      return String.fromCharCode(s.charCodeAt(0) - 65248)
    })
    .replace(/[‐－―ー−]/g, '-')
    .replace(/[^\-\d.]/g, '')
    .replace(/(?!^-)[^\d.]/g, '')
}

const onInput = () => {
  if (!isComposing) {
    inputValue.value = parseFloat(filter(nInput.value!.value))
  }
  isDirty = true
  nInput.value?.setAttribute('input', '')
  emit('input')
}

const onCompositionStart = () => {
  isComposing = true
}

const onCompositionEnd = async () => {
  await new Promise(resolve => setTimeout(() => {
    resolve(inputValue.value = parseFloat(filter(nInput.value!.value)))
  }, 0))
  isComposing = false
}

/** Snap to a multiple of step (decimals cleaned of float error), then clamp: the limits win over the step */
const normalize = (value: number) => {
  const snapped = Math.round(Math.round(value / props.step) * props.step * scale) / scale
  return Math.min(Math.max(snapped, props.min), props.max)
}

const handleChange = (value: number) => {
  const prevValue = committedValue()
  inputValue.value = isNaN(value) ? prevValue : normalize(value)
  isDirty = false
  nInput.value!.value = inputValue.value.toFixed(decimalDigits)
  nInput.value?.removeAttribute('input')
  // Emit only a real change: a blur or a repeated Enter must not trigger the work behind the input again
  if (inputValue.value !== prevValue) {
    emit('update:modelValue', inputValue.value)
    emit('change', inputValue.value)
  }
}

const onChange = () => {
  // Untouched text is only the rounded display of the value: committing it would change the value
  if (!isComposing && nInput.value && isDirty) {
    handleChange(parseFloat(filter(nInput.value.value)))
  }
}

const onKeydown = (e: KeyboardEvent) => {
  if (!isComposing) {
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      inputValue.value += arrowAmount.value
      handleChange(inputValue.value)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      inputValue.value -= arrowAmount.value
      handleChange(inputValue.value)
    } else if (e.key === 'Escape' && isDirty) {
      // Discard the typed text: back to the committed value, nothing emitted, focus kept.
      // An Escape on untouched text goes on to the page (a panel may use it)
      e.preventDefault()
      e.stopPropagation()
      revert()
    }
  }
}

const revert = () => {
  inputValue.value = committedValue()
  isDirty = false
  nInput.value!.value = props.textHidden ? '' : inputValue.value.toFixed(decimalDigits)
  nInput.value?.removeAttribute('input')
}
</script>

<template>
  <div :class="['input-wrapper', $attrs['class']]">
    <input
      :id="props.inputId"
      ref="nInput"
      :value="displayText"
      type="text"
      :inputmode="inputMode"
      enterkeyhint="done"
      autocomplete="off"
      class="input"
      :class="props.inputClass"
      :disabled="props.disabled"
      v-bind="attrs"
      role="spinbutton"
      :aria-valuenow="props.textHidden ? undefined : committedValue()"
      :aria-valuetext="props.textHidden ? undefined : valueText"
      :aria-valuemin="props.min"
      :aria-valuemax="props.max"
      @input="onInput"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
      @keydown="onKeydown"
      @keydown.enter="onChange"
      @blur="onChange"
    />
    <span v-if="unit !== '' && !props.textHidden" class="unit">{{ unit }}</span>
    <slot />
  </div>
</template>

<style lang="scss" scoped>
.input-wrapper {
  display: flex;
}
.input {
  -webkit-appearance: none;
  -moz-appearance: none;
  appearance: none;
  border: none;
  outline: none;
  overflow: hidden;
  text-overflow: clip;
  font-feature-settings: "tnum";
  flex: 1 1 100%;
  background-color: transparent;
  width: 100%;
}
.unit {
  flex: 0 0 fit-content;
  background-color: transparent;
}
</style>
