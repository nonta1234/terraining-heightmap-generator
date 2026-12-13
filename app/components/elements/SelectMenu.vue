<script setup lang="ts">
import type { OptionItem } from '~/types/types'

type DisplayedOption = OptionItem & {
  index?: number
}

type T = string | number | OptionItem

interface DropdownStyle {
  [prop: string]: string
}

interface Props {
  id?: string
  menuPosition?: 'normal' | 'right' | 'left'
  menuWidth?: number
  gap?: number
  placeholder?: string
  alwaysReset?: boolean
  options?: Array<T>
  /** Unit after every value label (px): drawn as a separate span so that it can be dimmed like the field units */
  unit?: string
}

const model = defineModel<string | number>()
const emit = defineEmits(['update:modelValue', 'change'])

const props = withDefaults(defineProps<Props>(), {
  id: '',
  menuPosition: 'normal',
  menuWidth: undefined,
  gap: 2,
  placeholder: '',
  alwaysReset: false,
  options: () => [] as Array<T>,
  unit: '',

})

const { isMobile } = useDevice()
const slots = useSlots()
/** Base of the listbox and option ids; menus without an id still get unique ones */
const fallbackId = useId()
const listboxId = computed(() => `${props.id || `select-menu-${fallbackId}`}-listbox`)
const optionId = (index: number | undefined) => `${listboxId.value}-option-${index}`
const isOpen = ref(false)
const selectedIndex = ref(-1)
const selectedLabel = ref('')
const activeIndex = ref(-1)
const selectMenuContainer = ref<HTMLDivElement>()
const dropdownRef = ref<HTMLDivElement>()
const iconBoxRef = ref<HTMLDivElement | HTMLSpanElement>()
const isPlaceholder = ref(false)

const displayedOptions = computed<DisplayedOption[]>(() => {
  let index = 0
  return props.options.map((option) => {
    if (typeof option === 'object') {
      if (option.type === 'header' || option.type === 'divide') {
        return option
      } else {
        return { ...option, index: index++ }
      }
    } else {
      return { value: option, label: option.toString(), index: index++ }
    }
  })
})

const dataList = computed(() => {
  return displayedOptions.value.filter(option => !option.type)
    .map((option) => { return { value: option.value, label: option.label, disabled: !!option.disabled } })
})

const showPlaceholder = computed(() => selectedLabel.value === props.placeholder)

watch(model, (newValue) => {
  if (isMobile) {
    isPlaceholder.value = newValue === ''
  } else {
    update(newValue)
  }
})

// The options can change while the value stays (e.g. the style list of another source): refresh the label
// Compared by content: an inline options array is a new array on every render of the parent
watch(() => JSON.stringify(dataList.value), () => {
  if (!isMobile) update(model.value)
})

const setIndex = (index: number) => {
  // A disabled option is never picked
  if (index > -1 && dataList.value[index]!.disabled) return
  const value = index > -1 ? dataList.value[index]!.value : ''
  // Emit only a real change, so the work behind the menu does not run again. An action menu (alwaysReset)
  // runs on every pick, also of the same item
  if (value === model.value && !props.alwaysReset) return
  emit('update:modelValue', value)
  emit('change', value)
}

const update = (value: string | number | undefined) => {
  let index = dataList.value.length - 1
  for (let i = dataList.value.length - 1; i > -1; i--) {
    if (dataList.value[i]!.value === value) break
    else index--
  }
  selectedIndex.value = index
  activeIndex.value = index
  selectedLabel.value = index > -1 ? (dataList.value[index]!.label ?? '') : props.placeholder
}

const setActiveIndex = (index: number | undefined) => {
  if (index !== undefined && !dataList.value[index]?.disabled) {
    activeIndex.value = index
  }
}

const addListeners = () => {
  // Capture: scrolling inside any container (the side panel) moves the button away from the menu
  document.addEventListener('scroll', onScroll, true)
  document.addEventListener('wheel', onWheelOutside, { passive: false })
  window.addEventListener('resize', onResize)
}

const removeListeners = () => {
  document.removeEventListener('scroll', onScroll, true)
  document.removeEventListener('wheel', onWheelOutside)
  window.removeEventListener('resize', onResize)
}

const toggleDropdown = (open?: boolean) => {
  const _open = open !== undefined ? open : !isOpen.value
  isOpen.value = _open
  if (isOpen.value) {
    setActiveIndex(selectedIndex.value)
    nextTick(() => {
      updateDropdownStyle()
      scrollActiveIntoView()
      addListeners()
    })
  } else {
    removeListeners()
  }
}

/**
 * Scroll the menu, and only the menu, so that the active option shows. Not scrollIntoView: on the first open the
 * menu is still at the end of the page when this runs (its position applies on the next render), so scrollIntoView
 * scrolled the page, and the page scroll closed the menu that the click had just opened
 */
const scrollActiveIntoView = () => {
  const menu = dropdownRef.value
  const item = activeIndex.value < 0 ? null : document.getElementById(optionId(activeIndex.value))
  if (!menu || !item) return
  if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop
  else if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight
}

/** The next selectable index from `from` in the direction of `delta`; `from` itself when there is none */
const nextEnabled = (from: number, delta: 1 | -1) => {
  for (let i = from + delta; i >= 0 && i < dataList.value.length; i += delta) {
    if (!dataList.value[i]!.disabled) return i
  }
  return from
}

/** Open: move the highlight only (Enter, Space or a click commits). Closed: change the value at once */
const moveBy = (delta: 1 | -1) => {
  if (isOpen.value) {
    activeIndex.value = nextEnabled(activeIndex.value, delta)
    nextTick(scrollActiveIntoView)
  } else {
    const next = nextEnabled(selectedIndex.value, delta)
    if (next === selectedIndex.value) return
    selectedIndex.value = next
    setIndex(next)
  }
}

const commitOrToggle = () => {
  if (isOpen.value) {
    if (activeIndex.value > -1) setIndex(activeIndex.value)
    toggleDropdown(false)
  } else {
    toggleDropdown(true)
  }
}

const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    moveBy(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    moveBy(-1)
  } else if (e.key === 'Enter' || e.key === ' ') {
    // Handled here, not by the button's click (Space would click on keyup)
    e.preventDefault()
    if (!e.repeat) commitOrToggle()
  } else if (e.key === 'Escape' && isOpen.value) {
    e.preventDefault()
    toggleDropdown(false)
  }
}

const onKeyup = (e: KeyboardEvent) => {
  // Keep the button from clicking on the Space keyup (the keydown already acted)
  if (e.key === ' ') e.preventDefault()
}

const dropdownStyle = ref<DropdownStyle>({})
/** Position of the button when the menu was placed */
let openedAt: { left: number, top: number } | undefined

const updateDropdownStyle = () => {
  if (selectMenuContainer.value && dropdownRef.value) {
    dropdownStyle.value = {}
    const containerRect = selectMenuContainer.value.getBoundingClientRect()
    openedAt = { left: containerRect.left, top: containerRect.top }
    const dropdownRect = dropdownRef.value.getBoundingClientRect()
    const normal = props.menuPosition === 'normal'
    const margin = 10
    const spaceBelow = window.innerHeight - (normal ? containerRect.bottom + props.gap : containerRect.top) - margin
    const spaceAbove = (normal ? containerRect.top - props.gap : containerRect.bottom) - margin
    // Below when it fits, else above when it fits, else the larger side with a scrolling list
    const above = spaceBelow < dropdownRect.height && (spaceAbove >= dropdownRect.height || spaceAbove > spaceBelow)
    if (above) {
      dropdownStyle.value.bottom = `${normal ? window.innerHeight - containerRect.top + props.gap : window.innerHeight - containerRect.bottom}px`
    } else {
      dropdownStyle.value.top = `${normal ? containerRect.bottom + props.gap : containerRect.top}px`
    }
    const space = above ? spaceAbove : spaceBelow
    if (space < dropdownRect.height) dropdownStyle.value.maxHeight = `${Math.max(space, 0)}px`
    if (props.menuPosition === 'right') {
      dropdownStyle.value.left = `${containerRect.right + props.gap}px`
      if (props.menuWidth) dropdownStyle.value.width = `${props.menuWidth}px`
    }
    if (props.menuPosition === 'left') {
      dropdownStyle.value.right = `${window.innerWidth - containerRect.left + props.gap}px`
      if (props.menuWidth) dropdownStyle.value.width = `${props.menuWidth}px`
    }
    if (props.menuPosition === 'normal') {
      dropdownStyle.value.left = `${containerRect.left}px`
      dropdownStyle.value.width = props.menuWidth ? `${props.menuWidth}px` : `${Math.max(containerRect.width, dropdownRect.width)}px`
    }
  }
}

const resetSelect = () => {
  if (slots.icon && props.alwaysReset) {
    model.value = ''
  }
}

const startIconRotation = () => {
  iconBoxRef.value?.classList.add('rotate')
}

const stopIconRotation = () => {
  iconBoxRef.value?.classList.remove('rotate')
}

const onInputChange = (e: Event) => {
  const value = (e.target as HTMLSelectElement).value
  emit('change', value)
}

const onWheelOutside = (e: WheelEvent) => {
  const menu = dropdownRef.value
  if (menu && !menu.contains(e.target as Node)) {
    toggleDropdown(false)
    return
  }
  // Over the menu: scroll a long list, but never pass the wheel on to the page behind it
  const atTop = !menu || menu.scrollTop <= 0
  const atBottom = !menu || menu.scrollTop + menu.clientHeight >= menu.scrollHeight - 1
  if ((e.deltaY < 0 && atTop) || (e.deltaY > 0 && atBottom) || e.deltaY === 0) e.preventDefault()
}

const onScroll = (e: Event) => {
  // Scrolling the long list itself keeps it open
  if (dropdownRef.value?.contains(e.target as Node)) return
  // Close only when the button really moved: a scroll event also arrives late from focusing the button
  // (first click), which must not close the menu that click opened
  const rect = selectMenuContainer.value?.getBoundingClientRect()
  if (rect && openedAt && Math.abs(rect.left - openedAt.left) < 1 && Math.abs(rect.top - openedAt.top) < 1) return
  toggleDropdown(false)
}

const onResize = () => {
  toggleDropdown(false)
}

const onFocusout = (e: FocusEvent) => {
  if (!dropdownRef.value?.contains(e.relatedTarget as Node)) {
    toggleDropdown(false)
  }
}

const onItemClick = (index: number | undefined) => {
  if (index !== undefined && !dataList.value[index]?.disabled) {
    setIndex(index)
    toggleDropdown(false)
  }
}

onMounted(() => {
  if (isMobile) {
    isPlaceholder.value = model.value === ''
  } else {
    update(model.value)
  }
})

onUnmounted(() => {
  removeListeners()
})

defineExpose({
  startIconRotation,
  stopIconRotation,
})
</script>

<template>
  <div ref="selectMenuContainer" class="select-menu">
    <!-- for Mobile -->
    <template v-if="isMobile">
      <div :class="['select-menu-box', { 'caret': !$slots.icon, 'has-icon': $slots.icon }]">
        <span v-if="$slots.icon" ref='iconBoxRef' class="select-menu-icon native-icon">
          <slot name="icon"></slot>
        </span>
        <select
          :id="id"
          ref="inputRef"
          v-model="model"
          :class="['select-menu-input', { hidden: $slots.icon }]"
          @change="onInputChange"
          @focusin="resetSelect"
          @focusout="resetSelect"
          @blur="resetSelect"
        >
          <template v-for="(option, index) in displayedOptions" :key="index">
            <option v-if="option.type && option.type === 'header'" class="native-item-header" disabled>{{ option.label }}</option>
            <hr v-else-if="option.type && option.type === 'divide'">
            <option v-else :value="option.value" :disabled="option.disabled">{{ option.label }}{{ unit ? ` ${unit}` : '' }}</option>
          </template>
        </select>
        <div v-if="isPlaceholder" class="placeholder placeholder-box">{{ placeholder }}</div>
      </div>
    </template>

    <!-- for Desktop -->
    <template v-else>
      <button
        :id="id"
        :class="['select-menu-box', { 'caret': !$slots.icon, 'has-icon': $slots.icon }]"
        type="button"
        :aria-expanded="isOpen"
        :aria-controls="isOpen ? listboxId : undefined"
        :aria-activedescendant="isOpen && activeIndex > -1 ? optionId(activeIndex) : undefined"
        aria-haspopup="listbox"
        @click="toggleDropdown()"
        @keydown="onKeydown"
        @keyup="onKeyup"
        @focusout="onFocusout"
      >
        <span v-if="$slots.icon" ref='iconBoxRef' class="select-menu-icon">
          <slot name="icon"></slot>
        </span>
        <span v-else :class="{'selected-item': true, 'placeholder': showPlaceholder }" :aria-label="unit && !showPlaceholder ? `${selectedLabel} ${unit}` : selectedLabel">
          {{ selectedLabel }}<span v-if="unit && !showPlaceholder" class="unit">{{ unit }}</span>
        </span>
      </button>
      <!-- dropdown -->
      <Teleport to="body">
        <transition name="fade">
          <div v-if="isOpen" :id="listboxId" ref="dropdownRef" class="dropdown-menu" role="listbox" :style="dropdownStyle" @contextmenu="e => e.preventDefault()">
            <template v-for="(option, index) in displayedOptions" :key="index">
              <h6 v-if="option.type && option.type === 'header'" class="item-header">{{ option.label }}</h6>
              <hr v-else-if="option.type && option.type === 'divide'" class="divide">
              <div v-else
                :id="optionId(option.index)"
                role="option"
                :aria-selected="option.index === selectedIndex"
                :aria-disabled="option.disabled || undefined"
                tabindex="-1"
                :class="{ 'dropdown-item': true, 'active': option.index === activeIndex && !option.disabled, 'disabled': option.disabled }"
                @click="onItemClick(option.index)"
                @mouseenter="setActiveIndex(option.index)"
              >
                <span v-if="unit">{{ option.label }}<span class="unit">{{ unit }}</span></span>
                <template v-else>{{ option.label }}</template>
              </div>
            </template>
          </div>
        </transition>
      </Teleport>
    </template>

  </div>
</template>

<style lang="scss" scoped>
.select-menu {
  position: relative;
}

.select-menu-box {
  -webkit-appearance: none;
  -moz-appearance: none;
  appearance: none;
  border: none;
  outline: none;
  overflow: hidden;
  display: block;
  border-radius: .25rem;
  color: $textColor;
  background-color: $inputBg;
  width: 100%;
  height: 100%;
  text-align: left;
  cursor: pointer;

  &:active, &:focus, &:focus-within {
    background-color: $inputBgF;
  }

  &:focus {
    .select-menu-icon {
      color: aquamarine;
    }
  }
}

.caret::after {
  position: absolute;
  top: .75rem;
  right: .5rem;
  width: .625rem;
  height: .4375rem;
  background-color: $textAlt;
  clip-path: polygon(0 0, 100% 0, 50% 100%);
  content: '';
  pointer-events: none;
}

.native-item-header:disabled {
  color: $textAlt;
}

.has-icon {
  background-color: transparent !important;
}

.selected-item {
  display: block;
  height: 100%;
  width: 100%;
  padding-left: .25rem;
  background-color: transparent;
}

.placeholder {
  color: $textAlt;
}

.placeholder-box {
  position: absolute;
  top: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  padding-left: .25rem;
}

.dropdown-menu {
  position: absolute;
  background-color: $optionTagColor;
  overflow-y: auto;
  z-index: 1000;
  border-radius: .25rem;
  padding: .25rem;
  font-size: 1rem;
  line-height: 1.75;
  color: $textColor;
  user-select: none;
  @include shadow-1;
}

.dropdown-item {
  padding: 0 .25rem;

  // M3 disabled: on-surface 38% (same as the panel buttons)
  &.disabled {
    color: color-mix(in srgb, var(--md-sys-color-on-surface) 38%, transparent);
    cursor: default;
  }
}

.item-header {
  padding: 0 .25rem;
  color: $textAlt;
  font-size: 1rem;
  font-weight: 400;
}

.native-item-header {
  color: $textAlt;
}

.divide {
  background-color: #5E5E5E;
  height: 1px;
  border: none;
  margin: .25rem 0;
}

.active {
  background-color: #99C8FF;
  color: #3B3B3B;
}

.select-menu-input {
  -webkit-appearance: none;
  -moz-appearance: none;
  appearance: none;
  border: none;
  outline: none;
  display: block;
  background-color: transparent;
  padding-left: .25rem;
  width: 100%;
  height: 100%;

  &:hover + .native-icon, &:focus + .native-icon {
    color: aquamarine;
  }

  option {
    background-color: $optionTagColor;
    color: $textColor;
  }
}

.select-menu-icon {
  display: block;
  width: 100%;
  height: 100%;
  perspective: 100px;
  background-color: transparent;

  &:hover {
    color: aquamarine;
  }

  :deep(svg) {
    fill: currentColor;
  }
}

.native-icon {
  position: absolute;
  top: 0;
  left: 0;
  display: block;
  pointer-events: none;
}

.hidden {
  opacity: 0;
}

.rotate {
  :deep(svg) {
    animation: rotateY 2s linear infinite;
  }
}

@keyframes rotateY {
  to {
    transform: rotateY(-1turn);
  }
}

.fade-enter-active, .fade-leave-active {
  transition: opacity .1s;
}
.fade-enter-from, .fade-leave-to {
  opacity: 0;
}
</style>
