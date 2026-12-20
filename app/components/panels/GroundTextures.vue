<script setup lang="ts">
// Settings > Ground textures (ADR 0025): the user's images for the ground of the realistic colors, one row per material:
// its picture and file name in a button that picks an image, and the delete button (back to the default)
import { GROUND_IMAGE_TYPES } from '~/composables/useGroundTextures'
import type { GroundMaterial } from '~/types/preview'

const ground = useGroundTextures()

/** color: about how the material looks without an image (shaders.ts REAL_GRASS, REAL_ROCK, REAL_SAND, REAL_DESERT) */
const MATERIALS: readonly { id: GroundMaterial, label: string, color: string }[] = [
  { id: 'grass', label: 'Grass', color: '#596b36' },
  { id: 'rock', label: 'Rock', color: '#6e6659' },
  { id: 'sand', label: 'Sand', color: '#ccbd91' },
  { id: 'desert', label: 'Desert', color: '#c7ac82' },
]

// Pictures: object URLs of the images in use
const urls = shallowRef<Partial<Record<GroundMaterial, string>>>({})
const revoke = () => Object.values(urls.value).forEach(u => URL.revokeObjectURL(u))
watch(ground.textures, (textures) => {
  revoke()
  urls.value = Object.fromEntries(Object.entries(textures).map(([m, t]) => [m, URL.createObjectURL(t.blob)]))
}, { immediate: true })
onBeforeUnmount(revoke)

// One file input for all rows
const fileInput = ref<HTMLInputElement>()
let picking: GroundMaterial = 'grass'
const pick = (material: GroundMaterial) => {
  picking = material
  fileInput.value?.click()
}
const onFile = (e: Event) => {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  // The same file can be picked again
  input.value = ''
  if (file) void ground.choose(picking, file)
}

const pickButtons = ref<HTMLButtonElement[]>([])
const remove = (material: GroundMaterial, index: number) => {
  // The delete button is disabled from now on: keep the keyboard in the row
  pickButtons.value[index]?.focus()
  void ground.reset(material)
}

const TRASH = 'M5 7h14M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3'
</script>

<template>
  <div class="ground-textures">
    <div class="rows">
      <div v-for="(m, i) in MATERIALS" :key="m.id" class="row">
        <span class="label">{{ m.label }}</span>
        <div class="control with-action">
          <button ref="pickButtons" type="button" class="field pick" :title="ground.textures.value[m.id]?.name ?? 'Choose an image'" :aria-label="`${m.label}: ${ground.textures.value[m.id]?.name ?? 'default'}. Choose an image`" @click="pick(m.id)">
            <img v-if="urls[m.id]" class="picture" :src="urls[m.id]" alt="">
            <span v-else class="picture" :style="{ backgroundColor: m.color }" aria-hidden="true"></span>
            <span class="name" :class="{ none: !urls[m.id] }">{{ ground.textures.value[m.id]?.name ?? 'Default' }}</span>
          </button>
          <button type="button" class="icon-button" title="Delete the image" :aria-label="`Delete the ${m.label.toLowerCase()} image`" :disabled="!ground.textures.value[m.id]" @click="remove(m.id, i)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="TRASH" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
        </div>
      </div>
    </div>
    <div role="status">
      <template v-for="m in MATERIALS" :key="m.id">
        <p v-if="ground.messages[m.id]" class="hint notice-card message">{{ m.label }}: {{ ground.messages[m.id] }}</p>
      </template>
    </div>
    <input ref="fileInput" type="file" :accept="GROUND_IMAGE_TYPES.join()" hidden @change="onFile">
  </div>
</template>

<style lang="scss" scoped>
@use "@/assets/scss/panel" as panel;

@include panel.controls;
@include panel.sections;

// Same label width as the other Settings rows
.rows {
  grid-template-columns: 6.5rem minmax(0, 1fr);
}

// Like the color fields: a round picture and the text in the pill
.pick {
  min-width: 0;
  gap: .5rem;
  padding-left: .375rem;
  cursor: pointer;

  &:hover {
    background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  }

  &:focus-visible {
    outline: none;
    border-color: var(--md-sys-color-primary);
  }
}

.picture {
  flex: none;
  box-sizing: border-box;
  width: 1.5rem;
  height: 1.5rem;
  border: 1px solid rgb(255 255 255 / 20%);
  border-radius: 50%;
  object-fit: cover;
}

.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  &.none {
    color: var(--md-sys-color-on-surface-variant);
  }
}

.message {
  margin-top: .5rem;
  color: var(--md-sys-color-error);
}
</style>
