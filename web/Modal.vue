<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { X } from '@lucide/vue'
defineProps<{ title: string; required?: boolean }>()
const emit = defineEmits(['close'])
const el = ref<HTMLDialogElement>()
onMounted(() => el.value?.showModal())
onBeforeUnmount(() => el.value?.close())
</script>
<template>
  <dialog ref="el" :aria-label="title" @cancel.prevent="!required && emit('close')">
    <div class="row between modalhead">
      <h2>{{ title }}</h2>
      <button v-if="!required" type="button" class="icon" aria-label="关闭" @click="emit('close')">
        <X />
      </button>
    </div>
    <slot />
  </dialog>
</template>
